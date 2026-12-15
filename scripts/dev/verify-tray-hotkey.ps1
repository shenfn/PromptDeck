# Verify: start hidden -> hotkey shows -> WM_CLOSE hides (process stays) -> hotkey shows again
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class W {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
}
"@
function Get-FgTitle {
  $h = [W]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 256
  [W]::GetWindowTextW($h, $sb, 256) | Out-Null
  return $sb.ToString()
}
function Send-Hotkey {
  [W]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
  [W]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [W]::keybd_event(0x20, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 80
  [W]::keybd_event(0x20, 0, 2, [UIntPtr]::Zero)
  [W]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  [W]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
}
$p = Get-Process promptdeck -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $p) { Write-Output "FAIL: promptdeck not running"; exit 1 }
Write-Output ("alive pid=" + $p.Id + " title=" + $p.MainWindowTitle)
Write-Output ("visible before hotkey: " + [W]::IsWindowVisible($p.MainWindowHandle))
Write-Output ("foreground before: " + (Get-FgTitle))
Send-Hotkey
Start-Sleep -Milliseconds 700
$p.Refresh()
Write-Output ("foreground after hotkey: " + (Get-FgTitle))
Write-Output ("visible after hotkey: " + [W]::IsWindowVisible($p.MainWindowHandle))
[W]::PostMessageW($p.MainWindowHandle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
Start-Sleep -Milliseconds 900
$alive = Get-Process promptdeck -ErrorAction SilentlyContinue
if ($alive) { Write-Output ("alive after WM_CLOSE: True; visible=" + [W]::IsWindowVisible($p.MainWindowHandle)) } else { Write-Output "FAIL: process exited on close" }
Send-Hotkey
Start-Sleep -Milliseconds 800
Write-Output ("foreground after 2nd hotkey: " + (Get-FgTitle))
