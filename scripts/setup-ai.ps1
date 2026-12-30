[CmdletBinding()]
param(
    [string]$Runtime,
    [string]$Python = 'python.exe',
    [string]$Model,
    [string]$Engine,
    [int]$Context = 32768,
    [switch]$Atomic,
    [switch]$Mind,
    [switch]$Google,
    [switch]$SkipModels
)
$ErrorActionPreference = 'Stop'
if (!$Runtime) { $Runtime = Join-Path $PSScriptRoot '..\.local\ai-runtime' }
$Runtime = [IO.Path]::GetFullPath($Runtime)
$venv = Join-Path $Runtime 'Scripts\python.exe'
function Invoke-CheckedNative {
    param([string]$Executable, [string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable returned $LASTEXITCODE" }
}
if (!(Test-Path -LiteralPath $venv)) {
    Invoke-CheckedNative $Python @('-m','venv',$Runtime)
}
$packages = @('omni-agent-harness[perception,mcp]==0.3.0','imageio-ffmpeg==0.8.2','opencv-python-headless==5.1.0.95',
    'python-pptx==1.0.2','python-docx==1.2.0','openpyxl==3.1.5','pypdfium2==5.16.1','tokenizers==0.23.3',
    'rapidocr-onnxruntime==1.4.4','faster-whisper==1.2.1','fastembed==0.10.0','Jinja2==3.1.6','regex==2026.12.31',
    'psutil==7.2.2','defusedxml==0.7.1','rawpy==0.28.0','OpenEXR==3.5.5','usd-core==26.11','ufbx==0.0.13')
Invoke-CheckedNative $venv (@('-m','pip','install','--only-binary=:all:') + $packages)
if (!$SkipModels) {
    $bootstrap = @"
import sys
from pathlib import Path
from fastembed import TextEmbedding, ImageEmbedding
from faster_whisper import WhisperModel
root=Path(sys.prefix)
for cls, name in [(TextEmbedding,'sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2'),(TextEmbedding,'Qdrant/clip-ViT-B-32-text'),(ImageEmbedding,'Qdrant/clip-ViT-B-32-vision')]:
    cls(name,cache_dir=str(root/'vectors'),threads=2)
WhisperModel('tiny',device='cpu',compute_type='int8',download_root=str(root/'speech'))
"@
    Invoke-CheckedNative $venv @('-I','-c',$bootstrap)
}
if ($Google) {
    $url = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.5-6320729260687360/windows-x64/cli_windows_x64.exe'
    $expected = '4d119ea447aa8a49693c73126df61e3b33bd99b55c0535f745818f50e9e956ea3e2d9e2f730e9194c25a78892401715ba82d3c52bf13b13f9a0a341fc67e7eb3'
    $cli = Join-Path $Runtime 'agy.exe'
    if (!(Test-Path -LiteralPath $cli) -or (Get-FileHash -LiteralPath $cli -Algorithm SHA512).Hash -ne $expected) {
        $temporary = Join-Path $Runtime ('agy-' + [guid]::NewGuid() + '.tmp')
        Invoke-WebRequest -Uri $url -OutFile $temporary
        if ((Get-FileHash -LiteralPath $temporary -Algorithm SHA512).Hash -ne $expected) { throw 'Antigravity hash mismatch.' }
        Move-Item -LiteralPath $temporary -Destination $cli -Force
    }
}
if ($Mind) {
    Invoke-CheckedNative 'docker' @('build','-t','forge-ai-mind:0.3.0',(Join-Path $PSScriptRoot 'ai-mind'))
}
if ($Atomic) {
    $pin = 'b563bd21fbc8c1541e64163bb1429558175708d7'
    $repo = Join-Path $Runtime 'atomic-engine'
    if (!(Test-Path -LiteralPath $repo)) {
        Invoke-CheckedNative 'git' @('init',$repo)
        Invoke-CheckedNative 'git' @('-C',$repo,'fetch','--depth=1','https://github.com/AtomicBot-ai/atomic-engine.git',$pin)
        Invoke-CheckedNative 'git' @('-C',$repo,'checkout','--detach',$pin)
    }
    if ((& git -C $repo rev-parse HEAD) -ne $pin) { throw 'Atomic checkout has a different version. Choose a new runtime folder.' }
    $data = Join-Path $env:APPDATA 'Atomic Chat\data'
    if (!$Model) {
        $Model = (Get-Item "$data\llamacpp\models\AtomicChat\Qwen4-35B-A3B-*\model.gguf" | Select-Object -First 1).FullName
    }
    if (!$Engine) {
        $Engine = (Get-Item "$data\atomic-engine\backends\*\windows-x86_64-cuda13\strata-poly.exe" |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
    }
    if (!$Model -or !$Engine) { throw 'Specify -Model and -Engine for the installed Atomic model and native server.' }
    $pack = Join-Path $Runtime 'qwen'
    Invoke-CheckedNative $venv @((Join-Path $repo 'terminal\tools\strata_tokenizer.py'),'--gguf',$Model,'--out',$pack)
    $config = @{
        exe = $Engine
        args = @('--model',$Model,'--max-context',[string]$Context,'--vram-reserve-mib','2400','--threads','6','--conversation-cache-mib','0','--no-draft')
        cwd = $Runtime
        tokenizer = (Join-Path $pack 'tokenizer')
        model_name = 'qwen4-35b-a3b-poly-ad-q4_k_m'
        arch = 'qwen4exp'
        log = (Join-Path $pack 'engine.log')
        port = 18741
        mtp = $false
    }
    [IO.File]::WriteAllText((Join-Path $pack 'forge.json'), ($config | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
}
Write-Output "AI runtime ready in $Runtime"
