# The "other app" under the overlay on the Windows runner: a bold test pattern
# on top of ordinary windows (the overlay goes above it). Prints "READY x y w h"
# and "CLICK x y" for every click it receives.
#   win-backdrop.ps1 <x> <y> <width> <height>      physical pixels
param([int]$x, [int]$y, [int]$w, [int]$h)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing @"
using System;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
public class LpBackdrop : Form {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override void OnPaint(PaintEventArgs e) {
    using (var green = new SolidBrush(Color.FromArgb(0, 200, 83))) using (var blue = new SolidBrush(Color.FromArgb(41, 98, 255))) using (var yellow = new SolidBrush(Color.FromArgb(255, 214, 0))) {
      for (int j = 0; j * 40 < Height; j++) for (int i = 0; i * 40 < Width; i++) e.Graphics.FillRectangle((i + j) % 2 == 1 ? green : blue, i * 40, j * 40, 40, 40);
      e.Graphics.FillRectangle(yellow, Width / 2 - 6, 0, 12, Height);
    }
  }
  protected override void OnMouseDown(MouseEventArgs e) { var p = PointToScreen(e.Location); Console.WriteLine("CLICK " + p.X + " " + p.Y); Console.Out.Flush(); }
}
"@
[LpBackdrop]::SetProcessDPIAware() | Out-Null
$f = New-Object LpBackdrop
$f.FormBorderStyle = "None"
$f.StartPosition = "Manual"
$f.ShowInTaskbar = $false
$f.TopMost = $true
$f.Bounds = New-Object System.Drawing.Rectangle $x, $y, $w, $h
$f.Add_Shown({ [Console]::WriteLine("READY $($f.Left) $($f.Top) $($f.Width) $($f.Height)"); [Console]::Out.Flush() })
[System.Windows.Forms.Application]::Run($f)
