param([string]$Action = 'list', [int]$W = 0, [int]$H = 0, [int]$X = 30, [int]$Y = 30)
if ($Action -eq 'list') {
  Get-Process electron -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowTitle -ne '' } |
    ForEach-Object { Write-Output "$($_.Id)|$($_.StartTime.ToString('HH:mm:ss'))|$($_.MainWindowTitle)" }
  exit
}
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W32 {
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int h2, bool r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
}
"@
$p = Get-Process electron -ErrorAction SilentlyContinue |
  Where-Object { $_.MainWindowTitle -like '*KoeNote*' } |
  Sort-Object StartTime -Descending | Select-Object -First 1
if (-not $p) { Write-Output 'notfound'; exit }
if ($Action -eq 'resize') {
  [W32]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
  [W32]::MoveWindow($p.MainWindowHandle, $X, $Y, $W, $H, $true) | Out-Null
  Write-Output "resized:$($p.Id)"
} elseif ($Action -eq 'kill') {
  Stop-Process -Id $p.Id -Force
  Write-Output "killed:$($p.Id)"
}
