# Test helper: answers the Windows "Save As" dialog of one process, by control ids (any display language).
# Prints the file name the app suggested, as shown, then saves under that name in -Folder.
# Windows shows it without its extension when Explorer hides extensions (its default setting).
param([int]$ProcessId, [string]$Folder)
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
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr a, IntPtr b);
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
  // Typed key by key: when Explorer hides extensions, the dialog ignores a name that was only set
  // (WM_SETTEXT) and saves under its own suggestion in its own folder.
  public static void TypeName(IntPtr dialog, string target) {
    IntPtr edit = Child(dialog, "Edit", 1001);
    SendMessage(edit, 0x00B1, IntPtr.Zero, (IntPtr)(-1)); // EM_SETSEL: everything
    foreach (char c in target) SendMessage(edit, 0x0102, (IntPtr)c, (IntPtr)1); // WM_CHAR
  }
  public static void Save(IntPtr dialog) {
    PostMessage(Child(dialog, "Button", 1), 0x00F5, IntPtr.Zero, IntPtr.Zero);
  }
}
'@
$deadline = (Get-Date).AddSeconds(20)
do { $dialog = [SaveDialog]::Find($ProcessId); if ($dialog -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 250 } } while ($dialog -eq [IntPtr]::Zero -and (Get-Date) -lt $deadline)
if ($dialog -eq [IntPtr]::Zero) { throw 'The Save dialog did not open.' }
# The dialog keeps filling itself in after it appears (slowly on a busy machine), and would put the
# suggested name back over ours: wait for its name to settle, then make sure ours stays.
$suggested = ''; $same = 0
while ($same -lt 4 -and (Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 250
  $name = [SaveDialog]::Name($dialog)
  if ($name -and $name -eq $suggested) { $same++ } else { $same = 0; $suggested = $name }
}
$Target = Join-Path $Folder $suggested
for ($i = 0; $i -lt 10; $i++) {
  [SaveDialog]::TypeName($dialog, $Target)
  Start-Sleep -Milliseconds 400
  if ([SaveDialog]::Name($dialog) -eq $Target) { break }
}
if ([SaveDialog]::Name($dialog) -ne $Target) { throw "The dialog did not take the file name: $([SaveDialog]::Name($dialog))" }
Write-Output $suggested
[SaveDialog]::Save($dialog)
