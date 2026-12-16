# 原生冒烟测试用的全局按键辅助脚本（模拟真实 Alt+Q / Ctrl+Alt+Space，不涉及业务逻辑）
# 用法：powershell -NoProfile -File scripts/dev/pd-hotkey.ps1 -Action altq -HoldMs 80
param(
  [string]$Action = "altq",
  [int]$HoldMs = 80,
  [string]$ReleaseOrder = "q-first"
)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class PDKeys {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
$VK_MENU = 0x12
$VK_CONTROL = 0x11
$VK_Q = 0x51
$VK_SPACE = 0x20
$DOWN = 0
$UP = 2
function Down([byte]$vk) { [PDKeys]::keybd_event($vk, 0, $DOWN, [UIntPtr]::Zero) }
function Up([byte]$vk) { [PDKeys]::keybd_event($vk, 0, $UP, [UIntPtr]::Zero) }

switch ($Action) {
  "altq" {
    Down $VK_MENU; Start-Sleep -Milliseconds 30
    Down $VK_Q; Start-Sleep -Milliseconds $HoldMs
    if ($ReleaseOrder -eq "alt-first") { Up $VK_MENU; Start-Sleep -Milliseconds 30; Up $VK_Q }
    else { Up $VK_Q; Start-Sleep -Milliseconds 30; Up $VK_MENU }
  }
  "altq-down" { Down $VK_MENU; Start-Sleep -Milliseconds 25; Down $VK_Q }
  "altq-up" {
    if ($ReleaseOrder -eq "alt-first") { Up $VK_MENU; Start-Sleep -Milliseconds 25; Up $VK_Q }
    else { Up $VK_Q; Start-Sleep -Milliseconds 25; Up $VK_MENU }
  }
  "space" {
    Down $VK_CONTROL; Down $VK_MENU; Start-Sleep -Milliseconds 30
    Down $VK_SPACE; Start-Sleep -Milliseconds 50
    Up $VK_SPACE; Start-Sleep -Milliseconds 20; Up $VK_MENU; Up $VK_CONTROL
  }
  default { Write-Error "unknown action $Action" }
}
