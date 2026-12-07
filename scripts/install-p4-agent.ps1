param([string]$ProjectDir = (Split-Path -Parent $PSScriptRoot))
$ErrorActionPreference = 'Stop'
$ProjectDir = (Resolve-Path -LiteralPath $ProjectDir).Path
$configPath = Join-Path $ProjectDir 'data\p4-agent\config.json'
if (-not (Test-Path -LiteralPath $configPath)) { throw 'Provision data/p4-agent/config.json first' }
$nodePath = (Get-Command node).Source
$scriptPath = Join-Path $ProjectDir 'scripts\p4-sync-agent.js'
$startupDir = [Environment]::GetFolderPath('Startup')
$launcherPath = Join-Path $startupDir 'GngCalendarP4Sync.vbs'
$commandLine = '"' + $nodePath + '" "' + $scriptPath + '"'
$vbs = 'CreateObject("WScript.Shell").Run "' + $commandLine.Replace('"', '""') + '", 0, False'
Set-Content -LiteralPath $launcherPath -Value $vbs -Encoding Unicode
Start-Process -FilePath $nodePath -ArgumentList @(('"' + $scriptPath + '"')) -WorkingDirectory $ProjectDir -WindowStyle Hidden
Write-Output 'P4 sync agent started; automatic startup enabled for the current Windows user.'
