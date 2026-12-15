# M1 auto test: open notepad -> hotkey -> screenshot -> press "1" to execute first prompt
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class T1 {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowTextW(IntPtr h, StringBuilder sb, int max);
}
"@
function SendKey([byte]$vk) {
  [T1]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 40
  [T1]::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
}
function Hotkey {
  [T1]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
  [T1]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
  [T1]::keybd_event(0x20, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 80
  [T1]::keybd_event(0x20, 0, 2, [UIntPtr]::Zero)
  [T1]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
  [T1]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
}
function FgTitle {
  $h = [T1]::GetForegroundWindow()
  $sb = New-Object System.Text.StringBuilder 256
  [T1]::GetWindowTextW($h, $sb, 256) | Out-Null
  $sb.ToString()
}
$np = Start-Process -FilePath 'C:\Windows\System32\notepad.exe' -PassThru
Start-Sleep -Milliseconds 1500
Write-Output ("np pid=" + $np.Id + " fg=" + (FgTitle))
Hotkey
Start-Sleep -Milliseconds 1200
Write-Output ("after hotkey fg=" + (FgTitle))
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$bmp.Save('D:\Temp\promptdeck-screen2.png', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
SendKey 0x31
Start-Sleep -Milliseconds 1800
Write-Output ("after digit1 fg=" + (FgTitle))
