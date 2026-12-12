# Build a self-contained CloudBox Server portable ZIP.
# Prerequisites: run installer/build-server.ps1 once, or ensure $env:TEMP\CloudBoxStage exists.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$stage = Join-Path $env:TEMP 'CloudBoxStage'
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$zip = Join-Path $root "release\CloudBox-Server-Portable-$version-x64.zip"

if (-not (Test-Path (Join-Path $stage 'node.exe'))) {
  throw "Server stage missing: $stage. Run installer/build-server.ps1 first."
}

$start = @'
@echo off
setlocal
cd /d "%~dp0"
set "CLOUDBOX_DATA_DIR=%~dp0data"
start "" "%~dp0node.exe" "%~dp0dist\headless\index.mjs"
'@
Set-Content (Join-Path $stage 'start-server.cmd') $start -Encoding ASCII

$readme = @"
CloudBox Server Portable $version
===============================
1. Double-click start-server.cmd.
2. Open http://localhost:1250/ (IPv4/IPv6).
3. Data is stored in the data directory next to this file.
4. No Windows service is installed; closing the console stops the server.
"@
Set-Content (Join-Path $stage 'README-Server-Portable.txt') $readme -Encoding UTF8

Remove-Item $zip -Force -ErrorAction SilentlyContinue
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force
Get-Item $zip | Select-Object FullName, Length

