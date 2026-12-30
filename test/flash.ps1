# Watches the real screen for a flash. Prints "ready", then after some seconds how strongly the screen
# took the colour (red minus blue for amber, the opposite for blue) and how many shades were visible at that moment.
param([string]$color = 'amber')
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$full = New-Object System.Drawing.Bitmap $b.Width, $b.Height
$small = New-Object System.Drawing.Bitmap 64, 36
$from = [System.Drawing.Graphics]::FromImage($full)
$to = [System.Drawing.Graphics]::FromImage($small)
$best = -255; $shades = 0
$sign = if ($color -eq 'blue') { -1 } else { 1 }
[Console]::WriteLine("ready")
$until = (Get-Date).AddSeconds(6)
while ((Get-Date) -lt $until) {
  $from.CopyFromScreen($b.X, $b.Y, 0, 0, $full.Size)
  $to.DrawImage($full, 0, 0, 64, 36)
  $sum = 0; $seen = @{}
  for ($x = 0; $x -lt 64; $x += 2) { for ($y = 0; $y -lt 36; $y += 2) {
    $c = $small.GetPixel($x, $y); $sum += ($c.R - $c.B) * $sign
    $seen["$($c.R -shr 4),$($c.G -shr 4),$($c.B -shr 4)"] = 1
  } }
  $tint = $sum / 576
  if ($tint -gt $best) { $best = $tint; $shades = $seen.Count }
}
[Console]::WriteLine((@{ tint = [int]$best; shades = $shades } | ConvertTo-Json -Compress))
