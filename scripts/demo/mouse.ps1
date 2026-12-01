# Mouse helper for the demo drivers: reads lines from stdin and acts on the screen (physical pixels; the recorder
# places the VS Code window at 0,0, so window frame coordinates are screen coordinates).
#   move X Y     put the pointer at X,Y           click X Y    left click        rclick X Y   right click
# Answers "ok X Y" (the pointer position afterwards) after each line.
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Mouse {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, IntPtr e);
}
'@
[Mouse]::SetProcessDPIAware() | Out-Null
$pt = New-Object Mouse+POINT
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $p = $line.Trim() -split '\s+'
  if ($p.Length -ge 3) {
    $x = [int]$p[1]; $y = [int]$p[2]
    [Mouse]::SetCursorPos($x, $y) | Out-Null
    Start-Sleep -Milliseconds 120
    switch ($p[0]) {
      'click'  { [Mouse]::mouse_event(0x2, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 40; [Mouse]::mouse_event(0x4, 0, 0, 0, [IntPtr]::Zero) }
      'rclick' { [Mouse]::mouse_event(0x8, 0, 0, 0, [IntPtr]::Zero); Start-Sleep -Milliseconds 40; [Mouse]::mouse_event(0x10, 0, 0, 0, [IntPtr]::Zero) }
    }
  }
  [Mouse]::GetCursorPos([ref]$pt) | Out-Null
  [Console]::Out.WriteLine("ok $($pt.X) $($pt.Y)"); [Console]::Out.Flush()
}
