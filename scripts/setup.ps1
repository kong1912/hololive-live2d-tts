<#
.SYNOPSIS
  One-time setup for hololive-live2d-tts on Windows (NVIDIA GPU). Re-running skips finished steps.

.DESCRIPTION
  1. GPT-SoVITS (pinned) + Python 3.12 venv with PyTorch CUDA 12.8 + pretrained models
  2. holopet (pinned) for its Live2D importer, and the Live2D Cubism Core for the player
  3. Voice datasets for every voice in config/voices.json (Kit Lemonfoot, Hugging Face)
  4. Player npm packages
  5. Imports each voice's Live2D model from your local hololive Dreams install (Steam)

  Needs: git, uv, node (npm), ffmpeg on PATH. Downloads about 7 GB.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
#>
param(
  [switch]$SkipDatasets,
  [switch]$SkipModelImport
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
$Vendor = Join-Path $Root 'vendor'
$Gsv = Join-Path $Vendor 'GPT-SoVITS'
$Holopet = Join-Path $Vendor 'holopet'
$Downloads = Join-Path $Root 'data\downloads'
$env:UV_PYTHON_INSTALL_DIR = Join-Path $Vendor '.python'   # keep Python inside the project

$GsvRepo = 'https://github.com/RVC-Boss/GPT-SoVITS.git'
$GsvCommit = '6d51ffceafbf240145619af4c92408a6e54b7924'
$HolopetRepo = 'https://github.com/asamimei48/holopet.git'
$HolopetCommit = '00047f3f5d730a0c351eaa6cd128af10c9e5a90ab7ed250f11e8a05d85b77a28'
$PretrainedBase = 'https://huggingface.co/XXXXRT/GPT-SoVITS-Pretrained/resolve/main'
$DatasetBase = 'https://huggingface.co/datasets/Kit-Lemonfoot/LemonfootVoiceDatasets/resolve/main/Whisper%20Transcribed'

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Skip($msg) { Write-Host "    $msg (already done)" -ForegroundColor DarkGray }
function Invoke-Native([string]$exe, [string[]]$argv) {
  & $exe @argv
  if ($LASTEXITCODE -ne 0) { throw "$exe failed with exit code $LASTEXITCODE" }
}
function Get-File($url, $out) {
  if (Test-Path $out) { return }
  New-Item -ItemType Directory -Force (Split-Path $out) | Out-Null
  Write-Host "    downloading $(Split-Path $out -Leaf)"
  Invoke-Native curl.exe @('-fL', '--retry', '3', '-o', "$out.part", $url)
  Move-Item "$out.part" $out
}
function Expand-Zip($zip, $dest) {
  New-Item -ItemType Directory -Force $dest | Out-Null
  Invoke-Native tar.exe @('-xf', $zip, '-C', $dest)   # bsdtar handles zip and is much faster than Expand-Archive
}
function Get-Repo($url, $commit, $dir) {
  if (Test-Path (Join-Path $dir '.git')) { Skip "$(Split-Path $dir -Leaf) clone"; return }
  Invoke-Native git @('clone', '--filter=blob:none', '--no-checkout', $url, $dir)
  Invoke-Native git @('-C', $dir, 'checkout', '--quiet', $commit)
}

foreach ($tool in 'git', 'uv', 'npm', 'ffmpeg') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "$tool is not on PATH" }
}
$voices = Get-Content (Join-Path $Root 'config\voices.json') -Raw -Encoding UTF8 | ConvertFrom-Json

Step 'GPT-SoVITS'
Get-Repo $GsvRepo $GsvCommit $Gsv
$py = Join-Path $Gsv '.venv\Scripts\python.exe'
if (-not (Test-Path $py)) {
  Invoke-Native uv @('venv', '--python', '3.12', '--managed-python', (Join-Path $Gsv '.venv'))
  Invoke-Native uv @('pip', 'install', '--python', $py, 'torch==2.7.1+cu128', 'torchaudio==2.7.1+cu128',
    '--index-url', 'https://download.pytorch.org/whl/cu128')
  # The project's Windows list ships prebuilt wheels (pyopenjtalk, jieba_fast, flash-attn): no C++ compiler needed.
  Invoke-Native uv @('pip', 'install', '--python', $py, '-r',
    (Join-Path $Gsv 'requirements-py312-win-flash_attention\requirements_py312_win_cu128_overseas.txt'))
} else { Skip 'Python environment' }

$pre = Join-Path $Gsv 'GPT_SoVITS\pretrained_models'
if (-not (Test-Path (Join-Path $pre 'sv'))) {
  Get-File "$PretrainedBase/pretrained_models.zip" (Join-Path $Downloads 'pretrained_models.zip')
  Expand-Zip (Join-Path $Downloads 'pretrained_models.zip') (Join-Path $Gsv 'GPT_SoVITS')
} else { Skip 'pretrained models' }
if (-not (Test-Path (Join-Path $Gsv 'GPT_SoVITS\text\G2PWModel'))) {
  Get-File "$PretrainedBase/G2PWModel.zip" (Join-Path $Downloads 'G2PWModel.zip')
  Expand-Zip (Join-Path $Downloads 'G2PWModel.zip') (Join-Path $Gsv 'GPT_SoVITS\text')
} else { Skip 'G2PW model' }
if (-not (Test-Path (Join-Path $Gsv '.venv\nltk_data'))) {
  Get-File "$PretrainedBase/nltk_data.zip" (Join-Path $Downloads 'nltk_data.zip')
  Expand-Zip (Join-Path $Downloads 'nltk_data.zip') (Join-Path $Gsv '.venv')
} else { Skip 'NLTK data' }
# First use downloads the Open JTalk dictionary (Japanese) by itself.
Invoke-Native $py @('-c', 'import pyopenjtalk; pyopenjtalk.g2p(chr(0x30c6))')

Step 'holopet (Live2D importer) and Cubism Core'
Get-Repo $HolopetRepo $HolopetCommit $Holopet
$ipy = Join-Path $Holopet 'importer\.venv\Scripts\python.exe'
if (-not (Test-Path $ipy)) {
  Invoke-Native uv @('venv', '--python', '3.12', '--managed-python', (Join-Path $Holopet 'importer\.venv'))
  $req = Get-Content (Join-Path $Holopet 'importer\requirements.txt') | Where-Object { $_ -notmatch 'pyinstaller' }
  Invoke-Native uv @(@('pip', 'install', '--python', $ipy) + $req)
} else { Skip 'importer environment' }
$core = Join-Path $Root 'player\public\live2d\live2dcubismcore.min.js'
if (-not (Test-Path $core)) {
  New-Item -ItemType Directory -Force (Split-Path $core) | Out-Null
  Copy-Item (Join-Path $Holopet 'public\live2d\live2dcubismcore.min.js') $core
} else { Skip 'Cubism Core' }

if (-not $SkipDatasets) {
  Step 'Voice datasets'
  foreach ($p in $voices.PSObject.Properties) {
    $dir = Join-Path $Root "data\voices\$($p.Name)"
    if (Test-Path (Join-Path $dir 'audios')) { Skip "$($p.Name) dataset"; continue }
    $zip = Join-Path $Downloads "$($p.Name).zip"
    Get-File "$DatasetBase/$([uri]::EscapeDataString($p.Value.dataset))" $zip
    Expand-Zip $zip $dir
    # Some datasets use wavs/ and <Name>_transcriptions.txt: normalize to audios/ and <voice>.txt.
    if (Test-Path (Join-Path $dir 'wavs')) { Rename-Item (Join-Path $dir 'wavs') 'audios' }
    $listing = Get-ChildItem $dir -Filter '*.txt' | Select-Object -First 1
    if ($listing -and $listing.Name -ne "$($p.Name).txt") { Rename-Item $listing.FullName "$($p.Name).txt" }
  }
}

Step 'Player packages'
if (-not (Test-Path (Join-Path $Root 'player\node_modules'))) {
  Push-Location (Join-Path $Root 'player'); try { Invoke-Native npm @('install') } finally { Pop-Location }
} else { Skip 'npm install' }

if (-not $SkipModelImport) {
  Step 'Live2D models from hololive Dreams'
  $ids = @($voices.PSObject.Properties | ForEach-Object { $_.Value.model } |
    Where-Object { -not (Test-Path (Join-Path $Holopet "model\$_")) })
  if ($ids.Count -eq 0) { Skip 'model import' }
  else {
    Push-Location (Join-Path $Holopet 'importer')
    $env:PYTHONUTF8 = '1'
    try { Invoke-Native $ipy (@('main.py', '--cli', '--import-ids') + $ids) }
    catch { Write-Warning "Model import failed: $_. Is hololive Dreams installed (Steam) and launched once?" }
    finally { Pop-Location }
  }
}

Write-Host "`nSetup complete. Start the TTS server with .\start-tts.ps1 and the player with: npm run dev --prefix player" -ForegroundColor Green
