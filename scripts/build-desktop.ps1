# Build a NEURAL WEB desktop installer on Windows.
#
#   powershell -ExecutionPolicy Bypass -File scripts\build-desktop.ps1
#
# Output: desktop\release\  (.exe NSIS installer + portable .exe)
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$Python = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $Python)) {
    throw "Python venv not found at $Python. Run: python -m venv .venv; .venv\Scripts\pip install -r requirements.txt"
}

Write-Host "> building web UI"
Push-Location (Join-Path $Root "frontend")
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
npm run build
if ($LASTEXITCODE -ne 0) { throw "frontend build failed" }
Pop-Location

Write-Host "> bundling the Python backend"
Push-Location $Root
& $Python -c "import PyInstaller" 2>$null
if ($LASTEXITCODE -ne 0) { & $Python -m pip install pyinstaller }
& $Python "desktop\scripts\build_backend.py"
if ($LASTEXITCODE -ne 0) { throw "backend build failed" }
Pop-Location

Write-Host "> packaging the desktop app (win)"
Push-Location (Join-Path $Root "desktop")
npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
npx electron-builder --win
if ($LASTEXITCODE -ne 0) { throw "electron-builder failed" }
Pop-Location

Write-Host ""
Write-Host "Installers are in: $Root\desktop\release"
Get-ChildItem (Join-Path $Root "desktop\release") -ErrorAction SilentlyContinue |
    Select-Object Name, Length
