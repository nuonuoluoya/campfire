# Re-encode the unmodified three-scene panorama once for the whole project.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot
$source = Get-ChildItem -LiteralPath (Join-Path (Split-Path -Parent $root) '行旅手记') -Filter '01-*.html' | Select-Object -First 1
$html = [IO.File]::ReadAllText($source.FullName)
$raw = [regex]::Match($html, 'data:image/png;base64,([A-Za-z0-9+/=]+)').Groups[1].Value
$stream = [IO.MemoryStream]::new([Convert]::FromBase64String($raw))
$img = [Drawing.Image]::FromStream($stream)
$codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$settings = [Drawing.Imaging.EncoderParameters]::new(1)
$settings.Param[0] = [Drawing.Imaging.EncoderParameter]::new([Drawing.Imaging.Encoder]::Quality,[long]90)
$img.Save((Join-Path $root 'miniprogram/assets/journey.jpg'), $codec, $settings)
$img.Dispose()
$stream.Dispose()
$settings.Dispose()
