# Test helper: closes the main window of one process the way its X button does.
# Prints "<visible before> <visible after>".
param([int]$ProcessId)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class MainWindow {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr a, IntPtr b);
  public static IntPtr Find(uint process) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((w, d) => {
      uint owner; GetWindowThreadProcessId(w, out owner);
      if (owner != process) return true;
      var name = new StringBuilder(64); GetClassName(w, name, 64);
      var title = new StringBuilder(128); GetWindowText(w, title, 128);
      if (name.ToString() == "Tauri Window" && title.ToString() == "Emargy Mail") { found = w; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
$window = [MainWindow]::Find($ProcessId)
if ($window -eq [IntPtr]::Zero) { throw 'The app window was not found.' }
$before = [MainWindow]::IsWindowVisible($window)
[void][MainWindow]::PostMessage($window, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) # WM_CLOSE
for ($i = 0; $i -lt 30 -and [MainWindow]::IsWindowVisible($window); $i++) { Start-Sleep -Milliseconds 100 }
Write-Output "$before $([MainWindow]::IsWindowVisible($window))"
