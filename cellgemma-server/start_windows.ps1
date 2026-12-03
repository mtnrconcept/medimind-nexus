param(
  [switch]$Activate,
  [switch]$PublishSupabase,
  [switch]$UseWSL
)
# No secrets are stored in this repository. The local token is read in memory.
$ErrorActionPreference = 'Stop'
$base = Join-Path $env:LOCALAPPDATA 'MedimindNexus\CellGemma'
$serverDir = Join-Path $base 'server'
$python = Join-Path $base '.venv\Scripts\python.exe'
$tokenPath = Join-Path $base 'inference.token'
$markerPath = Join-Path $base 'verified-model.sha'
$hfRevision = '6212145e0131d3744171739ea5232afc6aaa7c76'
$localApi = 'http://127.0.0.1:8317'
if (!(Test-Path (Join-Path $serverDir 'main.py')) -or
    ($UseWSL -and !(Test-Path (Join-Path $serverDir 'start_wsl.sh'))) -or
    (!$UseWSL -and !(Test-Path $python))) {
  throw 'Persistent CellGemma runtime is not installed.'
}
if (!(Test-Path $tokenPath)) { throw 'Missing local service credential.' }
if ($Activate) {
  if (!(Test-Path $markerPath) -or ([IO.File]::ReadAllText($markerPath)).Trim() -ne $hfRevision) {
    throw 'Real CUDA inference has not been verified for the pinned CellGemma revision.'
  }
}
$serverMode = if ($Activate) { 'true' } else { 'false' }
$env:CELLGEMMA_ALLOW_INFERENCE = $serverMode
$env:CELLGEMMA_PRELOAD = $serverMode
$env:CELLGEMMA_INFERENCE_TOKEN = [IO.File]::ReadAllText($tokenPath).Trim()
$env:HF_HOME = Join-Path $base 'hf-cache'
$health = $null
try { $health = Invoke-RestMethod "$localApi/health" -TimeoutSec 4 } catch { }
if ($health -and ([string]$health.enabled).ToLowerInvariant() -ne $serverMode) {
  throw 'Existing CellGemma service runs in a different mode; stop only the previous CellGemma process before restarting.'
}
if (!$health) {
  $out = Join-Path $base 'server-out.log'
  $err = Join-Path $base 'server-error.log'
  if ($UseWSL) {
    $wslScript = '/mnt/c/Users/Pc/AppData/Local/MedimindNexus/CellGemma/server/start_wsl.sh'
    $args = @('-d','Ubuntu-24.04','--','/usr/bin/env',('CELLGEMMA_ALLOW_INFERENCE=' + $serverMode),
      ('CELLGEMMA_PRELOAD=' + $serverMode),'/bin/bash',$wslScript)
    $child = Start-Process -FilePath 'wsl.exe' -ArgumentList $args -WorkingDirectory $serverDir -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
  } else {
    $child = Start-Process -FilePath $python -ArgumentList @('-m','uvicorn','main:app','--host','127.0.0.1','--port','8317') -WorkingDirectory $serverDir -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
  }
  [IO.File]::WriteAllText((Join-Path $base 'server.pid'), [string]$child.Id)
  for ($i = 0; $i -lt 80; $i++) {
    Start-Sleep -Milliseconds 1000
    try { $health = Invoke-RestMethod "$localApi/health" -TimeoutSec 4; break } catch { }
  }
  if (!$health) { throw 'Loopback CellGemma service failed to start.' }
}

$tunnel = $null
try { $tunnel = Invoke-RestMethod 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 4 } catch { }
if (!$tunnel -or !$tunnel.tunnels -or !$tunnel.tunnels.Count) {
  $ngrok = (Get-Command ngrok.exe -ErrorAction Stop).Source
  $child = Start-Process -FilePath $ngrok -ArgumentList @('http','http://127.0.0.1:8317','--inspect=false','--log','stdout') -WindowStyle Hidden -RedirectStandardOutput (Join-Path $base 'ngrok-out.log') -RedirectStandardError (Join-Path $base 'ngrok-error.log') -PassThru
  [IO.File]::WriteAllText((Join-Path $base 'ngrok.pid'), [string]$child.Id)
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Milliseconds 1000
    try { $tunnel = Invoke-RestMethod 'http://127.0.0.1:4040/api/tunnels' -TimeoutSec 3
      if ($tunnel.tunnels.Count) { break } } catch { }
  }
}
if (!$tunnel -or !$tunnel.tunnels -or !$tunnel.tunnels.Count) {
  throw 'Authenticated HTTPS tunnel is unavailable.'
}
$baseUrl = ($tunnel.tunnels | Where-Object { $_.public_url -match '^https://' } | Select-Object -First 1).public_url
$uri = [Uri]$baseUrl
if ($uri.Scheme -ne 'https' -or !$uri.Host.EndsWith('.ngrok-free.app')) {
  throw 'HTTPS inference domain is not a recognized ngrok tunnel.'
}

function PublishRemoteFlag([string]$enabled) {
  $file = Join-Path $base 'supabase-inference.env'
  # This file is outside Git. Never put this token on a command line or in logs.
  [IO.File]::WriteAllLines($file, @(
    ('CELLGEMMA_INFERENCE_URL=' + $baseUrl + '/predict'),
    ('CELLGEMMA_INFERENCE_TOKEN=' + $env:CELLGEMMA_INFERENCE_TOKEN),
    ('CELLGEMMA_RESEARCH_ENABLED=' + $enabled)
  ))
  $cli = Join-Path $base 'bin\supabase.exe'
  if (!(Test-Path $cli)) { throw 'Local Supabase CLI is not installed.' }
  & $cli secrets set --env-file $file --project-ref kparxcfspgoonqttduyk
  if ($LASTEXITCODE -ne 0) { throw 'Supabase secret update failed.' }
}

# Fail closed before trying to reserve expensive GPU resources.
if ($PublishSupabase) { PublishRemoteFlag 'false' }
$canActivate = $false
if ($Activate) {
  for ($i = 0; $i -lt 360; $i++) {
    Start-Sleep -Milliseconds 1500
    try {
      $health = Invoke-RestMethod "$localApi/health" -TimeoutSec 3
      if ($health.loaded -and $health.enabled -and $health.gpu_available) {
        $canActivate = $true
        break
      }
    } catch { }
  }
  if (!$canActivate) { throw 'GPU weights could not be preloaded; remote feature remains disabled.' }
}
if ($PublishSupabase -and $canActivate) { PublishRemoteFlag 'true' }
Write-Output ('CellGemma service online; GPU loaded=' + $canActivate + '; HTTPS tunnel=' + $uri.Host)