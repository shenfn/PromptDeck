# Open manager window via hotkey + Ctrl+M, screenshot it, then close (WM_CLOSE -> should hide, not exit)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class MG {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max);
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
}
"@
function Press([byte]$vk) { [MG]::keybd_event($vk,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [MG]::keybd_event($vk,0,2,[UIntPtr]::Zero) }
$pd = Get-Process promptdeck -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $pd) { Write-Output "FAIL: promptdeck not running"; exit 1 }
$pdPid = $pd.Id
# hotkey
[MG]::keybd_event(0x11,0,0,[UIntPtr]::Zero); [MG]::keybd_event(0x12,0,0,[UIntPtr]::Zero); [MG]::keybd_event(0x20,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 70
[MG]::keybd_event(0x20,0,2,[UIntPtr]::Zero); [MG]::keybd_event(0x12,0,2,[UIntPtr]::Zero); [MG]::keybd_event(0x11,0,2,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 700
# Ctrl+M
[MG]::keybd_event(0x11,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 40
Press 0x4D
[MG]::keybd_event(0x11,0,2,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 1600
# list windows of promptdeck
$wins = New-Object System.Collections.ArrayList
$cb = [MG+EnumProc]{
  param($h, $l)
  $wpid = 0
  [MG]::GetWindowThreadProcessId($h, [ref]$wpid) | Out-Null
  if ($wpid -eq $pdPid -and [MG]::IsWindowVisible($h)) {
    $sb = New-Object System.Text.StringBuilder 256
    [MG]::GetWindowTextW($h, $sb, 256) | Out-Null
    if ($sb.Length -gt 0) { [void]$wins.Add(@{ h = $h; t = $sb.ToString() }) }
  }
  return $true
}
[MG]::EnumWindows($cb, [IntPtr]::Zero) | Out-Null
foreach ($w in $wins) { Write-Output ("window: " + $w.t + " hwnd=" + $w.h) }
# screenshot
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$bmp.Save('D:\Temp\pd-manager.png', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output "screenshot saved"
# close manager via WM_CLOSE, expect hide not exit
$mgr = $wins | Where-Object { $_.t -like ("*" + [string][char]0x7BA1 + [char]0x7406 + [char]0x4E2D + [char]0x5FC3 + "*") } | Select-Object -First 1
if ($mgr) {
  [MG]::PostMessageW($mgr.h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  Start-Sleep -Milliseconds 800
  $still = Get-Process promptdeck -ErrorAction SilentlyContinue
  Write-Output ("after WM_CLOSE alive=" + [bool]$still + " manager_hidden=" + (-not [MG]::IsWindowVisible($mgr.h)))
} else {
  Write-Output "manager window not found"
}
