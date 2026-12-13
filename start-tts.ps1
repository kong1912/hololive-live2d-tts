# Starts the local GPT-SoVITS API server on http://127.0.0.1:9880
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"
Set-Location "$PSScriptRoot\vendor\GPT-SoVITS"
& ".\.venv\Scripts\python.exe" api_v2.py -a 127.0.0.1 -p 9880 -c "..\..\config\tts_infer.yaml"
