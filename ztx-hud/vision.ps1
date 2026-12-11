# ZTX Vision - screen reader for the ZTX HUD overlays (Windows 10/11).
# start.bat opens this automatically. It ONLY looks at the screen and notes mouse clicks:
# it never clicks, types or touches the game.
#
# About once a second it captures the main screen, reads the text in a few small areas
# (Wheel of Fate banner, Go Go card names, "You Placed" screen) with Windows' built-in OCR,
# and sends what it read to the overlay server, which updates your overlays.
#
#   vision-test.bat   same, but also saves what it saw into the vision-debug folder (send it to Claude)
#
# Screen areas live in vision-regions.json.

param([switch]$Test)

$ErrorActionPreference = 'Stop'
trap {
  Write-Host ''
  Write-Host ('  ZTX Vision could not start: ' + $_.Exception.Message) -ForegroundColor Red
  Write-Host ('  (line ' + $_.InvocationInfo.ScriptLineNumber + ')') -ForegroundColor DarkGray
  Write-Host '  Take a photo/screenshot of this window and send it to Claude.' -ForegroundColor Yellow
  Read-Host '  Press Enter to close'
  exit 1
}
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Api  = 'http://localhost:3939/api/vision'
$host.UI.RawUI.WindowTitle = 'ZTX Vision (keep open)'

# ---------- fast image helpers (compiled once) ----------
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
public static class ZtxVision {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int k);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);

  public static void Init() { SetProcessDPIAware(); }
  // bit 0x8000 = held now, bit 1 = pressed since the last check (catches quick clicks while busy reading)
  public static int LeftState() { return GetAsyncKeyState(1) & 0x8001; }
  public static int[] Cursor() { POINT p; GetCursorPos(out p); return new int[] { p.X, p.Y }; }

  public static Bitmap Capture() {
    int w = GetSystemMetrics(0), h = GetSystemMetrics(1);
    Bitmap b = new Bitmap(w, h, PixelFormat.Format32bppArgb);
    using (Graphics g = Graphics.FromImage(b)) { g.CopyFromScreen(0, 0, 0, 0, new Size(w, h)); }
    return b;
  }

  static byte[] Read(Bitmap src, Rectangle r, out int stride) {
    BitmapData d = src.LockBits(r, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    stride = d.Stride;
    byte[] buf = new byte[stride * r.Height];
    Marshal.Copy(d.Scan0, buf, 0, buf.Length);
    src.UnlockBits(d);
    return buf;
  }

  public static Rectangle Box(Bitmap src, double x0, double y0, double x1, double y1) {
    int W = src.Width, H = src.Height;
    int px = Math.Max(0, (int)(x0 * W)), py = Math.Max(0, (int)(y0 * H));
    int pw = Math.Min(W - px, Math.Max(1, (int)(x1 * W) - px)), ph = Math.Min(H - py, Math.Max(1, (int)(y1 * H) - py));
    return new Rectangle(px, py, pw, ph);
  }

  // Crop + keep only text-coloured pixels (black text on white) + scale up (normally 2x) for better OCR.
  // Windows OCR refuses images bigger than its limit, so the scale shrinks for wide areas / big screens.
  public static Bitmap Prepare(Bitmap src, Rectangle r, string mode, int level, double scale) {
    int stride; byte[] buf = Read(src, r, out stride);
    int ow = Math.Max(1, (int)(r.Width * scale)), oh = Math.Max(1, (int)(r.Height * scale));
    Bitmap outB = new Bitmap(ow, oh, PixelFormat.Format32bppArgb);
    BitmapData od = outB.LockBits(new Rectangle(0, 0, ow, oh), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
    int os = od.Stride; byte[] ob = new byte[os * oh];
    for (int oy = 0; oy < oh; oy++) {
      int y = Math.Min(r.Height - 1, (int)(oy / scale));
      for (int ox = 0; ox < ow; ox++) {
        int x = Math.Min(r.Width - 1, (int)(ox / scale));
        int i = y * stride + x * 4; int b = buf[i], g = buf[i + 1], rr = buf[i + 2];
        bool keep;
        if (mode == "white") keep = Math.Min(rr, Math.Min(g, b)) >= level;
        else if (mode == "notblue") keep = rr - b > level && rr > 110;
        else keep = 0.299 * rr + 0.587 * g + 0.114 * b > level; // bright
        byte v = keep ? (byte)0 : (byte)255;
        int o = oy * os + ox * 4;
        ob[o] = v; ob[o + 1] = v; ob[o + 2] = v; ob[o + 3] = 255;
      }
    }
    Marshal.Copy(ob, 0, od.Scan0, ob.Length); outB.UnlockBits(od);
    return outB;
  }

  // Average colour of the non-white pixels around a piece of text (= the card frame colour).
  public static int[] AvgColor(Bitmap src, Rectangle r) {
    r.Intersect(new Rectangle(0, 0, src.Width, src.Height));
    if (r.Width < 1 || r.Height < 1) return null;
    int stride; byte[] buf = Read(src, r, out stride);
    long sr = 0, sg = 0, sb = 0, n = 0;
    for (int y = 0; y < r.Height; y += 2) for (int x = 0; x < r.Width; x += 2) {
      int i = y * stride + x * 4; int b = buf[i], g = buf[i + 1], rr = buf[i + 2];
      if (Math.Min(rr, Math.Min(g, b)) >= 200) continue;
      sr += rr; sg += g; sb += b; n++;
    }
    if (n == 0) return null;
    return new int[] { (int)(sr / n), (int)(sg / n), (int)(sb / n) };
  }

  public static double Brightness(Bitmap src) {
    double s = 0; int n = 0;
    for (int y = 10; y < src.Height; y += src.Height / 18) for (int x = 10; x < src.Width; x += src.Width / 32) {
      Color c = src.GetPixel(x, y); s += c.R + c.G + c.B; n++;
    }
    return s / (3.0 * Math.Max(1, n));
  }
}
"@
[ZtxVision]::Init()

# ---------- Windows OCR (built in, no install) ----------
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Foundation.IAsyncOperation`1, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.RandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime]
$AsTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, [Type]$type) {
  $task = $AsTask.MakeGenericMethod($type).Invoke($null, @($op))
  $null = $task.Wait(-1)
  $task.Result
}
$Ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
if (-not $Ocr) { $Ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
$OcrMax = 2600
try { $OcrMax = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension } catch { }
if (-not $Ocr) {
  Write-Host ''
  Write-Host '  Windows text recognition (OCR) for English is not installed.' -ForegroundColor Red
  Write-Host '  Settings > Time & language > Language & region > add "English (United States)", then restart.' -ForegroundColor Yellow
  Read-Host '  Press Enter to close'
  exit 1
}

function Read-Text([System.Drawing.Bitmap]$bmp) {
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
  $ms.Position = 0
  $stream  = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $sbmp    = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $result  = Await ($Ocr.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
  $sbmp.Dispose(); $ms.Dispose()
  return $result
}

# ---------- settings ----------
$Cfg = Get-Content (Join-Path $Here 'vision-regions.json') -Raw | ConvertFrom-Json
$Interval = [int]$Cfg.intervalMs
$Regions = @($Cfg.regions.PSObject.Properties | ForEach-Object { [pscustomobject]@{ name = $_.Name; spec = $_.Value } })
$Debug = Join-Path $Here 'vision-debug'
if ($Test) { New-Item -ItemType Directory -Force -Path $Debug | Out-Null }
$saved = 0

Write-Host ''
Write-Host '  ZTX Vision is watching the game screen' -ForegroundColor Cyan
Write-Host '  It only reads the screen: it never clicks or types.' -ForegroundColor Gray
$sz = [ZtxVision]::Capture(); Write-Host ("  Screen: {0} x {1}" -f $sz.Width, $sz.Height) -ForegroundColor Gray; $sz.Dispose()
if ($Test) { Write-Host "  TEST MODE: saving what it sees to $Debug" -ForegroundColor Yellow }
Write-Host '  Minimise this window, but keep it open while streaming.' -ForegroundColor Gray
Write-Host ''

$darkFrames = 0; $serverDown = 0; $frameNo = 0; $lastErr = ''
$clicks = New-Object System.Collections.ArrayList
$wasDown = $false

while ($true) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $frameNo++
  $shot = $null
  try {
    $shot = [ZtxVision]::Capture()
    $ScreenW = $shot.Width; $ScreenH = $shot.Height
    if ($lastErr) { Write-Host '  Reading the screen again.' -ForegroundColor Green; $lastErr = '' }

    # some full-screen games capture as black: tell the user once
    if ([ZtxVision]::Brightness($shot) -lt 3) { $darkFrames++ } else { $darkFrames = 0 }
    if ($darkFrames -eq 15) {
      Write-Host '  The captured screen is black. In the game settings, switch to borderless / windowed full screen.' -ForegroundColor Yellow
    }

    $regionsOut = @{}; $prepared = @{}
    foreach ($r in $Regions) {
      $b = $r.spec.box
      $rect = [ZtxVision]::Box($shot, $b[0], $b[1], $b[2], $b[3])
      $scale = [Math]::Min(2.0, ($OcrMax - 8) / [double][Math]::Max($rect.Width, $rect.Height))
      $img = [ZtxVision]::Prepare($shot, $rect, [string]$r.spec.mode, [int]$r.spec.level, $scale)
      $res = Read-Text $img
      $lines = @()
      foreach ($ln in $res.Lines) {
        $x0 = 1e9; $y0 = 1e9; $x1 = 0; $y1 = 0
        foreach ($word in $ln.Words) {
          $br = $word.BoundingRect
          $x0 = [Math]::Min($x0, $br.X); $y0 = [Math]::Min($y0, $br.Y)
          $x1 = [Math]::Max($x1, $br.X + $br.Width); $y1 = [Math]::Max($y1, $br.Y + $br.Height)
        }
        # back to screen pixels (image was scaled up), then to fractions of the screen
        $px = $rect.X + $x0 / $scale; $py = $rect.Y + $y0 / $scale; $pw = ($x1 - $x0) / $scale; $ph = ($y1 - $y0) / $scale
        $line = @{ text = $ln.Text; x = $px / $ScreenW; y = $py / $ScreenH; w = $pw / $ScreenW; h = $ph / $ScreenH }
        if ($r.spec.color) {
          $c = [ZtxVision]::AvgColor($shot, (New-Object System.Drawing.Rectangle ([int]$px - 6), ([int]$py - 6), ([int]$pw + 12), ([int]$ph + 12)))
          if ($c) { $line.color = @($c[0], $c[1], $c[2]) }
        }
        $lines += $line
      }
      $regionsOut[$r.name] = $lines
      if ($Test) { $prepared[$r.name] = $img } else { $img.Dispose() }
    }

    $sentClicks = @($clicks)
    $frame = @{ regions = $regionsOut; clicks = $sentClicks }
    $clicks.Clear()
    $json = $frame | ConvertTo-Json -Depth 6 -Compress
    $reply = $null
    try {
      $reply = Invoke-RestMethod -Uri $Api -Method Post -ContentType 'application/json; charset=utf-8' `
        -Body ([System.Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 3
      if ($serverDown -gt 0) { Write-Host '  Connected to the overlay server again.' -ForegroundColor Green }
      $serverDown = 0
    } catch {
      if ($serverDown % 15 -eq 0) { Write-Host '  Cannot reach the overlay server. Is the ZTX HUD window open?' -ForegroundColor Red }
      $serverDown++
    }

    if ($Test) {
      # the text log keeps going all session; pictures stop after about 600 files
      $texts = ($regionsOut.GetEnumerator() | Where-Object { $_.Value.Count } | ForEach-Object { "$($_.Key): " + (($_.Value | ForEach-Object { $_.text }) -join ' / ') }) -join '  |  '
      if ($sentClicks.Count) { $texts += '  |  clicks: ' + (($sentClicks | ForEach-Object { '{0:0.00},{1:0.00}' -f $_.x, $_.y }) -join ' ') }
      if ($reply -and $reply.save) { $texts += '  |  SERVER: ' + [string]$reply.save }
      if ($texts) { Add-Content -Path (Join-Path $Debug 'log.txt') -Value ("{0}  #{1}  {2}" -f (Get-Date -Format 'HH:mm:ss'), $frameNo, $texts) -Encoding UTF8 }
    }
    if ($Test -and $saved -lt 600) {
      $tag = if ($reply -and $reply.save) { [string]$reply.save } elseif ($frameNo % 30 -eq 0) { 'sample' } else { $null }
      if ($tag) {
        $stamp = '{0}-{1}-{2}' -f (Get-Date -Format 'HHmmss'), $frameNo, $tag
        $small = New-Object System.Drawing.Bitmap $shot, ([int]($ScreenW / 2)), ([int]($ScreenH / 2))
        $small.Save((Join-Path $Debug "$stamp-screen.jpg"), [System.Drawing.Imaging.ImageFormat]::Jpeg); $small.Dispose()
        foreach ($k in $prepared.Keys) { $prepared[$k].Save((Join-Path $Debug "$stamp-$k.png"), [System.Drawing.Imaging.ImageFormat]::Png) }
        $saved += 1 + $prepared.Count
        Write-Host "  saved: $stamp"
      }
    }
    foreach ($k in @($prepared.Keys)) { $prepared[$k].Dispose() }
    if ($reply -and $reply.off -and -not $Test) { Start-Sleep -Seconds 4 }  # turned off in the control panel
  } catch {
    $msg = "  Problem reading the screen: " + $_.Exception.Message + " (line " + $_.InvocationInfo.ScriptLineNumber + ")"
    if ($_.Exception.Message -match 'handle is invalid') {
      $msg = '  Cannot see the screen right now (PC locked, screen asleep, or a Windows admin prompt is open). Waiting...'
    }
    if ($msg -ne $lastErr) { Write-Host $msg -ForegroundColor Red; $lastErr = $msg }
    try { Add-Content -Path (Join-Path $Here 'vision-errors.txt') -Value ((Get-Date -Format 'HH:mm:ss') + $msg) } catch { }
    Start-Sleep -Seconds 2
  } finally {
    if ($shot) { $shot.Dispose() }
  }

  # until the next frame: watch for mouse clicks (used to tell which Go Go card you picked)
  while ($sw.ElapsedMilliseconds -lt $Interval) {
    $st = [ZtxVision]::LeftState()
    $down = ($st -band 0x8000) -ne 0
    if (($down -and -not $wasDown) -or (($st -band 1) -ne 0 -and -not $down)) {
      $p = [ZtxVision]::Cursor()
      $null = $clicks.Add(@{ x = $p[0] / [Math]::Max(1, $ScreenW); y = $p[1] / [Math]::Max(1, $ScreenH) })
    }
    $wasDown = $down
    Start-Sleep -Milliseconds 25
  }
}
