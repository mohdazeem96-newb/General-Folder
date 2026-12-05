# ZTX HUD keyboard shortcuts (Windows). start.bat opens this automatically.
# Works while the game is focused. Close this window to turn the shortcuts off.
#
#   Ctrl + Alt + 1 ... 8   Game finished: record your placement
#   Ctrl + Alt + Z         Undo the last placement
#   Ctrl + Alt + V         Open prediction voting
#   Ctrl + Alt + L         Lock prediction votes
#   Ctrl + Alt + C         Gift challenge done (clears it)
#
# A short beep confirms each shortcut. A low beep means the overlay server is not running.

$ErrorActionPreference = 'Stop'
$Api = 'http://localhost:3939/api/action'

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ZtxHotkeys {
  [StructLayout(LayoutKind.Sequential)]
  public struct MSG { public IntPtr hwnd; public uint message; public UIntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }
  [DllImport("user32.dll", SetLastError = true)] public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);
  [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr hWnd, int id);
  [DllImport("user32.dll")] public static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);
}
"@

$MOD = 0x0001 -bor 0x0002 -bor 0x4000   # Alt + Ctrl, no auto-repeat
$keys = @{}
for ($i = 1; $i -le 8; $i++) { $keys[$i] = @{ vk = 0x30 + $i; label = "Ctrl+Alt+$i  placement $i"; action = @{ type = 'addGame'; place = $i } } }
$keys[20] = @{ vk = 0x5A; label = 'Ctrl+Alt+Z  undo last placement'; action = @{ type = 'undoGame' } }
$keys[21] = @{ vk = 0x56; label = 'Ctrl+Alt+V  open voting';         action = @{ type = 'openPrediction' } }
$keys[22] = @{ vk = 0x4C; label = 'Ctrl+Alt+L  lock votes';          action = @{ type = 'closePrediction' } }
$keys[23] = @{ vk = 0x43; label = 'Ctrl+Alt+C  challenge done';      action = @{ type = 'clearChallenge' } }

$host.UI.RawUI.WindowTitle = 'ZTX HUD shortcuts (keep open)'
Write-Host ''
Write-Host '  ZTX HUD keyboard shortcuts' -ForegroundColor Cyan
foreach ($id in ($keys.Keys | Sort-Object)) {
  $k = $keys[$id]
  if ([ZtxHotkeys]::RegisterHotKey([IntPtr]::Zero, $id, $MOD, $k.vk)) { Write-Host "   OK   $($k.label)" }
  else { Write-Host "   --   $($k.label)  (already used by another program)" -ForegroundColor Yellow }
}
Write-Host ''
Write-Host '  Minimise this window, but keep it open while streaming.' -ForegroundColor Gray
Write-Host ''

try {
  $msg = New-Object ZtxHotkeys+MSG
  while ([ZtxHotkeys]::GetMessage([ref]$msg, [IntPtr]::Zero, 0, 0) -gt 0) {
    if ($msg.message -ne 0x0312) { continue }   # WM_HOTKEY
    $k = $keys[[int]$msg.wParam.ToUInt32()]
    if (-not $k) { continue }
    try {
      Invoke-RestMethod -Uri $Api -Method Post -Body ($k.action | ConvertTo-Json -Compress) -ContentType 'application/json' -TimeoutSec 3 | Out-Null
      Write-Host ("  {0}  {1}" -f (Get-Date -Format 'HH:mm:ss'), $k.label)
      [console]::Beep(1200, 90)
    } catch {
      Write-Host '  Could not reach the overlay server. Is the ZTX HUD window open?' -ForegroundColor Red
      [console]::Beep(300, 300)
    }
  }
} finally {
  foreach ($id in $keys.Keys) { [ZtxHotkeys]::UnregisterHotKey([IntPtr]::Zero, $id) | Out-Null }
}
