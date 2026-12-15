# End-to-end paste test with parameters.
# usage: test-paste-target2.ps1 <digitKey> [typeText]
# Opens a WinForms TextBox, hotkey -> panel -> presses digitKey -> optionally types ascii -> Enter -> dumps TextBox text.
param([string]$Key = "1", [string]$TypeText = "")
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class PT2 {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
function Press([byte]$vk) {
  [PT2]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 50
  [PT2]::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
}
$form = New-Object System.Windows.Forms.Form
$form.Text = "PasteTarget"
$form.Width = 800
$form.Height = 420
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$tb = New-Object System.Windows.Forms.TextBox
$tb.Multiline = $true
$tb.Dock = 'Fill'
$form.Controls.Add($tb)
$form.Add_Shown({ $form.Activate(); $tb.Focus() })
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1000
$global:step = 0
$timer.Add_Tick({
  $global:step = $global:step + 1
  $s = $global:step
  if ($s -eq 1) {
    $form.Activate(); $tb.Focus()
    [PT2]::SetForegroundWindow($form.Handle) | Out-Null
  } elseif ($s -eq 3) {
    if ([PT2]::GetForegroundWindow() -ne $form.Handle) { [PT2]::SetForegroundWindow($form.Handle) | Out-Null }
    [PT2]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
    [PT2]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    [PT2]::keybd_event(0x20, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 80
    [PT2]::keybd_event(0x20, 0, 2, [UIntPtr]::Zero)
    [PT2]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [PT2]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  } elseif ($s -eq 5) {
    $vk = [byte][char]$Key
    Press $vk
  } elseif ($s -eq 6 -and $TypeText.Length -gt 0) {
    foreach ($ch in $TypeText.ToCharArray()) {
      $vk = [byte][char]([string]$ch).ToUpper()[0]
      [PT2]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 40
      [PT2]::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 40
    }
  } elseif ($s -eq 7 -and $TypeText.Length -gt 0) {
    Press 0x0D
  } elseif ($s -eq 10) {
    Set-Content -Path 'D:\Temp\paste-target-result.txt' -Value $tb.Text -Encoding UTF8
    $timer.Stop()
    $form.Close()
  }
})
$timer.Start()
$form.ShowDialog() | Out-Null
Write-Output "target form closed"
