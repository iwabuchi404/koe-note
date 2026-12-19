Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W32b {
  [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int h2, bool r);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
"@
$procs = Get-Process electron -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*KoeNote*' } | Sort-Object StartTime -Descending
foreach ($p in $procs) {
  $r = New-Object W32b+RECT
  [W32b]::GetWindowRect($p.MainWindowHandle, [ref]$r) | Out-Null
  Write-Output "$($p.Id): pos=($($r.Left),$($r.Top)) size=$(( $r.Right - $r.Left ))x$(( $r.Bottom - $r.Top )) zoomed=$([W32b]::IsZoomed($p.MainWindowHandle))"
}
# 最新に対してリサイズ試行
$t = $procs | Select-Object -First 1
[W32b]::MoveWindow($t.MainWindowHandle, 30, 30, 850, 620, $true) | Out-Null
Start-Sleep -Milliseconds 600
$r2 = New-Object W32b+RECT
[W32b]::GetWindowRect($t.MainWindowHandle, [ref]$r2) | Out-Null
Write-Output "after: $($t.Id) size=$(( $r2.Right - $r2.Left ))x$(( $r2.Bottom - $r2.Top ))"
