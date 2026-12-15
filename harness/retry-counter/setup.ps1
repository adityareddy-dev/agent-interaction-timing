$ErrorActionPreference='Stop'
$env:TEMP=$PWD.Path
$env:TMP=$PWD.Path
$env:PIP_CONFIG_FILE='nul'
$env:PYTHONDONTWRITEBYTECODE='1'
$env:npm_config_cache="$PWD/cache"
curl.exe -q -fsSL https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_k_m.gguf -o model.gguf
if ((Get-FileHash model.gguf).Hash -ne '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db') {throw 'model checksum'}
python -B -m pip install --no-input --no-cache-dir --disable-pip-version-check --only-binary=:all: --target deps 'https://github.com/abetlen/llama-cpp-python/releases/download/v0.3.19/llama_cpp_python-0.3.19-cp312-cp312-win_amd64.whl#sha256=1843b30d90e35296dbd9bd0b2b753b42f0fafa6aec6d2b1c0fff352f801bc89b'
if ($LASTEXITCODE) {throw 'wheel'}
npm ci --ignore-scripts --no-audit --no-fund --userconfig=nul
if ($LASTEXITCODE) {throw 'npm'}
curl.exe -q -fsSL https://raw.githubusercontent.com/adityareddy-dev/agent-interaction-timing/5276e2b3d9afc2791db4a7e4df521ff553232d73/harness/results/lost-reply.json -o chrome.json
