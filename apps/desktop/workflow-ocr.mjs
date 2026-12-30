import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';

const execute = promisify(execFile);
const command = Buffer.from(String.raw`$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name.StartsWith('IAsyncOperation')
} | Select-Object -First 1
function Wait-Result($operation, [type]$resultType) {
  $task = $asTask.MakeGenericMethod($resultType).Invoke($null, @($operation))
  return $task.GetAwaiter().GetResult()
}
$structured = $env:FORGE_OCR_STRUCTURED -eq '1'
$faceOnly = $env:FORGE_OCR_FACE_ONLY -eq '1'
$engine = $null
if (-not $faceOnly) {
  try {
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $engine) {
      $language = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Select-Object -First 1
      if ($null -ne $language) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language) }
    }
  } catch { if (-not $structured) { throw } }
}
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
      if ($null -ne $engine) {
        try { $result = Wait-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult]) }
        catch { if (-not $structured) { throw } }
      }
      if (-not $structured) { [Console]::Write(($result.Lines | ForEach-Object { $_.Text }) -join [char]10) }
      else {
        $lines = @($result.Lines | Where-Object { $_ } | Select-Object -First 256 | ForEach-Object {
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
                $found = @(Wait-Result ($detector.DetectFacesAsync($gray)) $faceList | Select-Object -First 33)
                $faces = @($found | Select-Object -First 32 | ForEach-Object {
                  $box = $_.FaceBox
                  @{ box = @($box.X, $box.Y, $box.Width, $box.Height) }
                })
                $faceStatus = if ($found.Count -gt 32) { 'incomplete' } else { 'complete' }
              } finally { $gray.Dispose() }
            }
          } catch { $faceStatus = 'unavailable' }
        }
        [Console]::Write((@{ language = $engine.RecognizerLanguage.LanguageTag; ocrStatus = $(if ($null -eq $result) { 'unavailable' } else { 'complete' });
          lines = $lines; faces = $faces; faceStatus = $faceStatus } | ConvertTo-Json -Depth 8 -Compress))
      }
    } finally { $bitmap.Dispose() }
  } finally { $stream.Dispose() }
} finally { $file.Dispose() }
`, 'utf16le').toString('base64');

async function bundledOcr(runtime, image, signal, strict = false) {
  const worker = new Worker(new URL('./workflow-ocr-worker.mjs', import.meta.url), {
    workerData: { runtime, image, strict },
    ...(strict ? { env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 } } : {}),
  });
  try {
    const deadline = AbortSignal.timeout(strict ? 12_000 : 8_000);
    const [lines] = await once(worker, 'message', { signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
    return { language: 'en+ru', method: 'portableOcr', ocrStatus: 'complete', lines, faces: [], faceStatus: 'unsupported' };
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    await worker.terminate();
  }
}

function requireVisibleRuntime(runtime) {
  const completeRuntime = runtime && ['tesseract.cjs', 'eng.traineddata', 'rus.traineddata']
    .every(file => existsSync(path.join(runtime, file)));
  if (!completeRuntime) {
    throw Object.assign(new Error('The local English and Russian OCR component is unavailable'), { code: 'REDACTION_OCR_UNAVAILABLE' });
  }
}

function incompleteVisibleOcr() {
  return Object.assign(new Error('The visible page could not be inventoried completely by local OCR'), { code: 'REDACTION_OCR_INCOMPLETE' });
}

export async function recognizeVisiblePage(png, runtime, signal) {
  requireVisibleRuntime(runtime);
  if (png.length <= 16 * 1024 * 1024) {
    const result = await bundledOcr(runtime, png, signal, true);
    if (result) return result.lines;
  }
  throw incompleteVisibleOcr();
}

export function visibleOcrSession(runtime, signal, pageTimeout = 12_000) {
  let worker;
  async function close() {
    const current = worker;
    worker = undefined;
    await current?.terminate();
  }
  return {
    close,
    async recognize(png) {
      signal.throwIfAborted();
      if (png.length > 16 * 1024 * 1024) throw incompleteVisibleOcr();
      if (!worker) {
        requireVisibleRuntime(runtime);
        worker = new Worker(new URL('./workflow-ocr-worker.mjs', import.meta.url), {
          workerData: { runtime, strict: true, reuse: true },
          env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 },
        });
      }
      try {
        const timeout = AbortSignal.timeout(pageTimeout);
        const deadline = AbortSignal.any([signal, timeout]);
        const result = once(worker, 'message', { signal: deadline });
        worker.postMessage(png);
        const [lines] = await result;
        if (!lines) throw incompleteVisibleOcr();
        return lines;
      } catch (error) {
        await close();
        signal.throwIfAborted();
        if (error.cause?.name === 'TimeoutError') {
          throw Object.assign(new Error('The OCR page reached its time limit.'), { code: 'REDACTION_SCAN_TIMEOUT' });
        }
        throw incompleteVisibleOcr();
      }
    },
  };
}

export async function recognizePdfPage(rasterize, directory, { structured = false, faces = false, signal, runtime } = {}) {
  const pixels = Buffer.from(await rasterize());
  const portable = structured && runtime && pixels.length <= 16 * 1024 * 1024 &&
    existsSync(path.join(runtime, 'tesseract.cjs'))
    ? await bundledOcr(runtime, pixels, signal) : null;
  if (portable && !faces) return portable;
  const native = await windowsOcr(pixels, directory, { structured, faces, signal });
  if (!portable) return native;
  if (native?.lines?.length && !/^(?:en|ru)(?:-|$)/i.test(native.language ?? '')) return native;
  return { ...portable, faces: native?.faces ?? [], faceStatus: native?.faceStatus ?? 'unavailable' };
}

export async function detectVisibleFaces(png, directory, signal) {
  if (process.platform !== 'win32') return { status: 'unsupported', boxes: [] };
  if (png.length > 16 * 1024 * 1024) return { status: 'incomplete', boxes: [] };
  const result = await windowsOcr(png, directory, { structured: true, faces: true, faceOnly: true, signal });
  signal?.throwIfAborted();
  return { status: result?.faceStatus ?? 'unavailable', boxes: result?.faces ?? [] };
}

async function windowsOcr(pixels, directory, { structured, faces, faceOnly, signal }) {
  const { SystemRoot, WINDIR } = process.env;
  if (process.platform !== 'win32' || !SystemRoot || !path.isAbsolute(SystemRoot)) return null;
  const executable = path.join(SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const image = path.join(directory, 'ocr-page.png');
  await writeFile(image, pixels, { flag: 'wx' });
  try {
    const { stdout } = await execute(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
      cwd: directory, env: { SystemRoot, WINDIR, TEMP: directory, TMP: directory, FORGE_OCR_IMAGE: image,
        FORGE_OCR_STRUCTURED: structured ? '1' : '0', FORGE_OCR_FACE: faces ? '1' : '0', FORGE_OCR_FACE_ONLY: faceOnly ? '1' : '0' },
      encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024, signal,
    });
    return structured ? { ...JSON.parse(stdout), method: 'windowsOcr' } : stdout.trim();
  } catch {
    return null;
  } finally {
    await unlink(image);
  }
}
