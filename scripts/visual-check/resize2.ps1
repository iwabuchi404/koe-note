param([int]$W = 1000, [int]$H = 700)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W32c {
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int h2, bool r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
"@
$procs = @(Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*KoeNote*' -and $_.MainWindowHandle -ne 0 } | Sort-Object StartTime -Descending)
if ($procs.Count -eq 0) { Write-Output 'notfound'; exit }
$t = $procs[0]
$hw = [IntPtr]$t.MainWindowHandle
Write-Output "target pid=$($t.Id) handle=$hw"
[W32c]::ShowWindow($hw, 9) | Out-Null
$ok = [W32c]::MoveWindow($hw, 30, 30, $W, $H, $true)
Start-Sleep -Milliseconds 500
$r = New-Object W32c+RECT
[W32c]::GetWindowRect($hw, [ref]$r) | Out-Null
Write-Output "move=$ok result=$(( $r.Right - $r.Left ))x$(( $r.Bottom - $r.Top ))"
