# Send Ctrl+Alt+Space hotkey, then take a screenshot of the primary screen
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class K2 {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
[K2]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
[K2]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
[K2]::keybd_event(0x20, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 80
[K2]::keybd_event(0x20, 0, 2, [UIntPtr]::Zero)
[K2]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[K2]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 1200
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
$out = 'D:\Temp\promptdeck-screen.png'
$bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output ("saved " + $out + " " + $b.Width + "x" + $b.Height)
