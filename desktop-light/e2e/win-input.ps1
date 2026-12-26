# Real input and screen pictures on the Windows runner (nobody uses that machine).
#   win-input.ps1 move <x> <y>          cursor to physical pixel x, y, ending with a real mouse move
#   win-input.ps1 click <x> <y>         left click there
#   win-input.ps1 keys ctrl+alt+shift+t  press a key combination
#   win-input.ps1 drag <x> <y> <x2> <y2>  press there, move in small steps to the second point, let go
#                                       (never a negative number: powershell -File takes "-200" for a parameter's name)
#   win-input.ps1 front                 the foreground window's handle
#   win-input.ps1 shot <file>           the whole virtual screen as PNG
param([string]$cmd, [string]$a, [string]$b, [string]$c, [string]$d)
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class LpInput {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@
[LpInput]::SetProcessDPIAware() | Out-Null
switch ($cmd) {
  "move" {
    # SetCursorPos alone sends no input event (low-level hooks never see it); finish with a real 1 px move
    [LpInput]::SetCursorPos([int]$a - 1, [int]$b) | Out-Null
    Start-Sleep -Milliseconds 30
    [LpInput]::mouse_event(0x0001, 1, 0, 0, [UIntPtr]::Zero)
  }
  "click" {
    [LpInput]::SetCursorPos([int]$a, [int]$b) | Out-Null
    Start-Sleep -Milliseconds 120
    [LpInput]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 60
    [LpInput]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
  }
  "drag" {
    [LpInput]::SetCursorPos([int]$a, [int]$b) | Out-Null
    Start-Sleep -Milliseconds 120
    [LpInput]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
    # the press has to reach the page and come back as the start of a drag
    Start-Sleep -Milliseconds 400
    $n = 20
    $c = [int]$c - [int]$a
    $d = [int]$d - [int]$b
    for ($i = 1; $i -le $n; $i++) {
      [LpInput]::SetCursorPos([int]$a + [int]([int]$c * $i / $n), [int]$b + [int]([int]$d * $i / $n)) | Out-Null
      [LpInput]::mouse_event(0x0001, 1, 0, 0, [UIntPtr]::Zero)
      [LpInput]::mouse_event(0x0001, [uint32]::MaxValue, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 25
    }
    [LpInput]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
    Write-Output ([System.Windows.Forms.Cursor]::Position.ToString())
  }
  "front" { Write-Output ([LpInput]::GetForegroundWindow().ToInt64()) }
  "keys" {
    $map = @{ ctrl = 0x11; alt = 0x12; shift = 0x10; space = 0x20 }
    $parts = $a.ToLower().Split("+")
    $vks = @()
    foreach ($p in $parts) { if ($map.ContainsKey($p)) { $vks += $map[$p] } else { $vks += [int][char]$p.ToUpper() } }
    foreach ($vk in $vks) { [LpInput]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30 }
    [array]::Reverse($vks)
    foreach ($vk in $vks) { [LpInput]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 30 }
  }
  "shot" {
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bmp = New-Object System.Drawing.Bitmap $vs.Width, $vs.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($vs.Left, $vs.Top, 0, 0, $bmp.Size)
    $bmp.Save($a, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose()
    Write-Output "$($vs.Left) $($vs.Top) $($vs.Width) $($vs.Height)"
  }
}
