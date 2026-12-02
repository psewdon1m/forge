import { execFile } from 'node:child_process';
import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const command = Buffer.from(String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name.StartsWith('IAsyncOperation')
} | Select-Object -First 1
function Wait-Result($operation, [type]$resultType) {
  $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
  return $task.GetAwaiter().GetResult()
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) {
  $language = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Select-Object -First 1
  if ($null -ne $language) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language) }
}
$structured = $env:FORGE_OCR_STRUCTURED -eq '1'
if ($null -eq $engine -and -not $structured) { throw 'OCR has no available language.' }
$file = [System.IO.File]::OpenRead($env:FORGE_OCR_IMAGE)
try {
  $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($file)
  try {
    $decoder = Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Wait-Result ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore)) ([Windows.Graphics.Imaging.SoftwareBitmap])
    try {
      [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
      $result = $null
      if ($null -ne $engine) { $result = Wait-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult]) }
      if (-not $structured) { [Console]::Write(($result.Lines | ForEach-Object { $_.Text }) -join [char]10) }
      else {
        $lines = @($result.Lines | Select-Object -First 256 | ForEach-Object {
          $words = @($_.Words | ForEach-Object { $_.BoundingRect })
          $rectangle = $null
          if ($words.Count -gt 0) {
            $left = ($words | Measure-Object X -Minimum).Minimum
            $top = ($words | Measure-Object Y -Minimum).Minimum
            $right = ($words | ForEach-Object { $_.X + $_.Width } | Measure-Object -Maximum).Maximum
            $bottom = ($words | ForEach-Object { $_.Y + $_.Height } | Measure-Object -Maximum).Maximum
            $rectangle = @($left, $top, ($right - $left), ($bottom - $top))
          }
          @{ text = $_.Text; box = $rectangle }
        })
        $faces = @()
        $faceStatus = 'unsupported'
        if ($env:FORGE_OCR_FACE -eq '1') {
          try {
            $detectorType = [Windows.Media.FaceAnalysis.FaceDetector, Windows.Media.FaceAnalysis, ContentType=WindowsRuntime]
            if ($detectorType::IsSupported) {
              $detector = Wait-Result ($detectorType::CreateAsync()) $detectorType
              $faceType = [Windows.Media.FaceAnalysis.DetectedFace, Windows.Media.FaceAnalysis, ContentType=WindowsRuntime]
              $faceList = [System.Collections.Generic.IList[object]].GetGenericTypeDefinition().MakeGenericType($faceType)
              $gray = [Windows.Graphics.Imaging.SoftwareBitmap]::Convert($bitmap, [Windows.Graphics.Imaging.BitmapPixelFormat]::Gray8)
              try {
                $faces = @(Wait-Result ($detector.DetectFacesAsync($gray)) $faceList | Select-Object -First 32 | ForEach-Object {
                  $box = $_.FaceBox
                  @{ box = @($box.X, $box.Y, $box.Width, $box.Height) }
                })
                $faceStatus = 'complete'
              } finally { $gray.Dispose() }
            }
          } catch { $faceStatus = 'unavailable' }
        }
        [Console]::Write((@{ language = $engine.RecognizerLanguage.LanguageTag; ocrStatus = $(if ($null -eq $engine) { 'unavailable' } else { 'complete' });
          lines = $lines; faces = $faces; faceStatus = $faceStatus } | ConvertTo-Json -Depth 8 -Compress))
      }
    } finally { $bitmap.Dispose() }
  } finally { $stream.Dispose() }
} finally { $file.Dispose() }
`, 'utf16le').toString('base64');

export async function recognizePdfPage(rasterize, directory, { structured = false, faces = false, signal } = {}) {
  const { SystemRoot, WINDIR } = process.env;
  if (process.platform !== 'win32' || !SystemRoot || !path.isAbsolute(SystemRoot)) return null;
  const executable = path.join(SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const image = path.join(directory, 'ocr-page.png');
  await writeFile(image, await rasterize(), { flag: 'wx' });
  try {
    const { stdout } = await execute(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
      cwd: directory, env: { SystemRoot, WINDIR, TEMP: directory, TMP: directory, FORGE_OCR_IMAGE: image,
        FORGE_OCR_STRUCTURED: structured ? '1' : '0', FORGE_OCR_FACE: faces ? '1' : '0' },
      encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024, signal,
    });
    return structured ? JSON.parse(stdout) : stdout.trim();
  } catch {
    return null;
  } finally {
    await unlink(image);
  }
}
