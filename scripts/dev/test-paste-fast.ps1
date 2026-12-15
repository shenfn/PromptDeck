# Fast end-to-end paste test (short window to avoid human interference).
# usage: test-paste-fast.ps1 <digitKey> [typeText]
param([string]$Key = "1", [string]$TypeText = "")
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class PF {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
$global:PT_Digit = $Key
$global:PT_Type = $TypeText
function Press([byte]$vk) {
  [PF]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 40
  [PF]::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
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
$timer.Interval = 420
$global:step = 0
$timer.Add_Tick({
  $global:step = $global:step + 1
  $s = $global:step
  if ($s -eq 1) {
    $form.Activate(); $tb.Focus()
    [PF]::SetForegroundWindow($form.Handle) | Out-Null
  } elseif ($s -eq 2) {
    if ([PF]::GetForegroundWindow() -ne $form.Handle) { [PF]::SetForegroundWindow($form.Handle) | Out-Null }
    [PF]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
    [PF]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
    [PF]::keybd_event(0x20, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    [PF]::keybd_event(0x20, 0, 2, [UIntPtr]::Zero)
    [PF]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
    [PF]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
  } elseif ($s -eq 3) {
    $vk = [byte][char]$global:PT_Digit
    Press $vk
  } elseif ($s -eq 4 -and $global:PT_Type.Length -gt 0) {
    foreach ($ch in $global:PT_Type.ToCharArray()) {
      $vk = [byte][char]([string]$ch).ToUpper()[0]
      [PF]::keybd_event($vk, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 40
      [PF]::keybd_event($vk, 0, 2, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 40
    }
  } elseif ($s -eq 5 -and $global:PT_Type.Length -gt 0) {
    Press 0x0D
  } elseif ($s -eq 9) {
    Set-Content -Path 'D:\Temp\paste-target-result.txt' -Value $tb.Text -Encoding UTF8
    $timer.Stop()
    $form.Close()
  }
})
$timer.Start()
$form.ShowDialog() | Out-Null
