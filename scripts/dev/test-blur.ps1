Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class BL {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max);
}
"@
function FgTitle {
  $h = [BL]::GetForegroundWindow(); $sb = New-Object System.Text.StringBuilder 256
  [BL]::GetWindowTextW($h, $sb, 256) | Out-Null; $sb.ToString()
}
$prev = [BL]::GetForegroundWindow()
Write-Output ("before: " + (FgTitle))
[BL]::keybd_event(0x11,0,0,[UIntPtr]::Zero); [BL]::keybd_event(0x12,0,0,[UIntPtr]::Zero); [BL]::keybd_event(0x20,0,0,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 80
[BL]::keybd_event(0x20,0,2,[UIntPtr]::Zero); [BL]::keybd_event(0x12,0,2,[UIntPtr]::Zero); [BL]::keybd_event(0x11,0,2,[UIntPtr]::Zero)
Start-Sleep -Milliseconds 900
Write-Output ("after hotkey: " + (FgTitle))
[BL]::SetForegroundWindow($prev) | Out-Null
Start-Sleep -Milliseconds 700
Write-Output ("after switching away: " + (FgTitle))
