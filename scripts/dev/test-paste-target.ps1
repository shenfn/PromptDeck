# End-to-end paste test: opens a WinForms TextBox, sends the global hotkey,
# presses "1" to execute the first prompt, then dumps the TextBox content to a result file.
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class PT {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
$form = New-Object System.Windows.Forms.Form
$form.Text = "PasteTarget"
$form.Width = 700
$form.Height = 420
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$tb = New-Object System.Windows.Forms.TextBox
$tb.Multiline = $true
$tb.Dock = 'Fill'
$form.Controls.Add($tb)
$form.Add_Shown({ $form.Activate(); $tb.Focus() })
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1100
$global:step = 0
$timer.Add_Tick({
  $global:step = $global:step + 1
  if ($global:step -eq 1) {
    $form.Activate(); $tb.Focus()
    [PT]::SetForegroundWindow($form.Handle) | Out-Null
    Write-Output ("step1 form=" + $form.Handle + " fg=" + [PT]::GetForegroundWindow())
    Add-Content -Path 'D:\Temp\pt-diag.txt' -Value ("step1 form=" + $form.Handle + " fg=" + [PT]::GetForegroundWindow())
  } elseif ($global:step -eq 3) {
    if ([PT]::GetForegroundWindow() -ne $form.Handle) { [PT]::SetForegroundWindow($form.Handle) | Out-Null }
    Write-Output ("step3 form=" + $form.Handle + " fg=" + [PT]::GetForegroundWindow())
    Add-Content -Path 'D:\Temp\pt-diag.txt' -Value ("step3 form=" + $form.Handle + " fg=" + [PT]::GetForegroundWindow())
    [PT]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
    [PT]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    [PT]::keybd_event(0x20, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 80
    [PT]::keybd_event(0x20, 0, 2, [UIntPtr]::Zero)
    [PT]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [PT]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  } elseif ($global:step -eq 5) {
    [PT]::keybd_event(0x31, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 50
    [PT]::keybd_event(0x31, 0, 2, [UIntPtr]::Zero)
  } elseif ($global:step -eq 8) {
    $diag = "FORM=" + $form.Handle + " FG=" + [PT]::GetForegroundWindow() + " TEXT_LEN=" + $tb.Text.Length + "\n----\n" + $tb.Text
    Set-Content -Path 'D:\Temp\paste-target-result.txt' -Value $diag -Encoding UTF8
    $timer.Stop()
    $form.Close()
  }
})
$timer.Start()
$form.ShowDialog() | Out-Null
Write-Output "target form closed"
