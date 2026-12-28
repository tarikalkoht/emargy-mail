# Test helper: answers the Windows "Save As" dialog of one process, by control ids (any display language).
# Prints the file name the app suggested, then saves to -Target.
param([int]$ProcessId, [string]$Target)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class SaveDialog {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr size, StringBuilder text);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr zero, string text);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr a, IntPtr b);
  static string ClassOf(IntPtr window) { var text = new StringBuilder(64); GetClassName(window, text, 64); return text.ToString(); }
  static IntPtr Child(IntPtr parent, string name, int id) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(parent, (w, d) => { if (GetDlgCtrlID(w) == id && ClassOf(w) == name) { found = w; return false; } return true; }, IntPtr.Zero);
    return found;
  }
  public static IntPtr Find(uint process) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((w, d) => {
      uint owner; GetWindowThreadProcessId(w, out owner);
      if (owner == process && IsWindowVisible(w) && ClassOf(w) == "#32770" && Child(w, "Edit", 1001) != IntPtr.Zero && Child(w, "Button", 1) != IntPtr.Zero) { found = w; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static string Name(IntPtr dialog) { var text = new StringBuilder(1024); SendMessage(Child(dialog, "Edit", 1001), 0x000D, (IntPtr)1024, text); return text.ToString(); }
  public static void Save(IntPtr dialog, string target) {
    SendMessage(Child(dialog, "Edit", 1001), 0x000C, IntPtr.Zero, target);
    PostMessage(Child(dialog, "Button", 1), 0x00F5, IntPtr.Zero, IntPtr.Zero);
  }
}
'@
$deadline = (Get-Date).AddSeconds(20)
do { $dialog = [SaveDialog]::Find($ProcessId); if ($dialog -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 250 } } while ($dialog -eq [IntPtr]::Zero -and (Get-Date) -lt $deadline)
if ($dialog -eq [IntPtr]::Zero) { throw 'The Save dialog did not open.' }
Start-Sleep -Milliseconds 500 # the dialog fills in the name after it appears
Write-Output ([SaveDialog]::Name($dialog))
[SaveDialog]::Save($dialog, $Target)
