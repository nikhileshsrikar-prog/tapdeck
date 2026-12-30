# Sends real Windows mouse messages to the phone's window without moving the person's own mouse.
# Reads one line of steps at a time and answers each line with END.
# Steps are separated by ";" and use window pixels:
#   click X Y [HOLD_MS]   drag X Y DX DY   move X Y   wait MS   place (prints where the window is)
#   middle X Y   right X Y (click with that button)
#   minimized (prints True or False)
#   put X Y (moves the window there, in real screen pixels)   monitors (prints each one's edges)
param([int]$ProcId)
Add-Type @'
using System; using System.Runtime.InteropServices; using System.Threading;
public struct Box { public int L, T, R, B; }
public class Mouse {
  public delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Box r);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  static IntPtr At(int x, int y) { return (IntPtr)((y << 16) | (x & 0xffff)); }
  const uint MOVE = 0x200, DOWN = 0x201, UP = 0x202;
  public static IntPtr Find(uint pid) {
    IntPtr best = IntPtr.Zero; int most = 0;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && IsWindowVisible(h)) { Box r; GetWindowRect(h, out r); int a = (r.R - r.L) * (r.B - r.T); if (a > most) { most = a; best = h; } }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  public static void Move(IntPtr h, int x, int y) { PostMessageW(h, MOVE, IntPtr.Zero, At(x, y)); Thread.Sleep(30); }
  public static void Click(IntPtr h, int x, int y, int hold) {
    PostMessageW(h, MOVE, IntPtr.Zero, At(x, y)); Thread.Sleep(50);
    PostMessageW(h, DOWN, (IntPtr)1, At(x, y)); Thread.Sleep(hold);
    PostMessageW(h, UP, IntPtr.Zero, At(x, y)); Thread.Sleep(220);
  }
  public static void Other(IntPtr h, int x, int y, uint down, int held) {
    PostMessageW(h, MOVE, IntPtr.Zero, At(x, y)); Thread.Sleep(50);
    PostMessageW(h, down, (IntPtr)held, At(x, y)); Thread.Sleep(90);
    PostMessageW(h, down + 1, IntPtr.Zero, At(x, y)); Thread.Sleep(350);
  }
  public static void Drag(IntPtr h, int x, int y, int dx, int dy) {
    Box a; GetWindowRect(h, out a);
    PostMessageW(h, MOVE, IntPtr.Zero, At(x, y)); Thread.Sleep(50);
    PostMessageW(h, DOWN, (IntPtr)1, At(x, y));
    for (int i = 1; i <= 14; i++) { Thread.Sleep(25); Box b; GetWindowRect(h, out b); PostMessageW(h, MOVE, (IntPtr)1, At(x + dx * i / 14 - (b.L - a.L), y + dy * i / 14 - (b.T - a.T))); }
    Thread.Sleep(50); PostMessageW(h, UP, IntPtr.Zero, At(x + dx, y + dy)); Thread.Sleep(250);
  }
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int t, uint flags);
  public static void Put(IntPtr h, int x, int y) { SetWindowPos(h, IntPtr.Zero, x, y, 0, 0, 0x0001 | 0x0004 | 0x0010); Thread.Sleep(120); }
  delegate bool EachMonitor(IntPtr m, IntPtr dc, ref Box r, IntPtr d);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr dc, IntPtr clip, EachMonitor e, IntPtr d);
  public static string Monitors() { string s = ""; EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr m, IntPtr dc, ref Box r, IntPtr d) => { s += r.L + " " + r.T + " " + r.R + " " + r.B + "|"; return true; }, IntPtr.Zero); return s.TrimEnd('|'); }
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  public static string Place(IntPtr h) { Box r; GetWindowRect(h, out r); return r.L + " " + r.T; }
}
'@
[void][Mouse]::SetProcessDpiAwarenessContext([IntPtr]-4)
$h = [Mouse]::Find($ProcId)
if ($h -eq [IntPtr]::Zero) { 'NO WINDOW'; exit 1 }
while ($null -ne ($line = [Console]::In.ReadLine())) {
foreach ($step in $line.Split(';')) {
  $a = $step.Trim().Split(' ')
  switch ($a[0]) {
    'click' { $hold = 120; if ($a.Length -gt 3) { $hold = [int]$a[3] }; [Mouse]::Click($h, [int]$a[1], [int]$a[2], $hold) }
    'drag'  { [Mouse]::Drag($h, [int]$a[1], [int]$a[2], [int]$a[3], [int]$a[4]) }
    'move'  { [Mouse]::Move($h, [int]$a[1], [int]$a[2]) }
    'wait'  { Start-Sleep -Milliseconds ([int]$a[1]) }
    'put'   { [Mouse]::Put($h, [int]$a[1], [int]$a[2]) }
    'middle' { [Mouse]::Other($h, [int]$a[1], [int]$a[2], 0x207, 0x10) }
    'right'  { [Mouse]::Other($h, [int]$a[1], [int]$a[2], 0x204, 2) }
    'minimized' { [Mouse]::IsIconic($h) }
    'monitors' { [Mouse]::Monitors() }
    'place' { [Mouse]::Place($h) }
  }
}
'END'
}
