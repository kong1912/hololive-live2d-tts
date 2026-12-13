# Starts the local GPT-SoVITS API server on http://127.0.0.1:9880
# The server rewrites its config whenever weights change, so it gets a runtime copy
# and config/tts_infer.yaml stays as committed (base model, relative paths).
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"
$gsv = Join-Path $PSScriptRoot 'vendor\GPT-SoVITS'
$runtimeConfig = Join-Path $gsv 'tts_infer.runtime.yaml'
Copy-Item (Join-Path $PSScriptRoot 'config\tts_infer.yaml') $runtimeConfig -Force
Set-Location $gsv
& ".\.venv\Scripts\python.exe" api_v2.py -a 127.0.0.1 -p 9880 -c $runtimeConfig
