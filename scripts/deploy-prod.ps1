param(
  [string]$TargetHost = "192.168.1.100",
  [string]$TailscaleHost = "100.72.50.18",
  [string]$DockerHost = "tcp://192.168.1.100:2375",
  [string]$ComposeFile = "docker-compose.remote.yml",
  [string]$ProjectName = "lemon-media-hub",
  [switch]$NoCache
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")

$env:HTTP_PROXY = $null
$env:HTTPS_PROXY = $null
$env:http_proxy = $null
$env:https_proxy = $null

$noProxyItems = @($env:NO_PROXY -split ',' | Where-Object { $_ -and $_.Trim() -ne '' })
foreach ($item in @("localhost", "127.0.0.1", $TargetHost, $TailscaleHost)) {
  if ($noProxyItems -notcontains $item) { $noProxyItems += $item }
}
$env:NO_PROXY = ($noProxyItems -join ',')
$env:no_proxy = $env:NO_PROXY

Push-Location $RepoRoot
try {
  Write-Host "==> Typechecking backend & building Admin + Mobile PWA ..." -ForegroundColor Cyan
  pnpm run lint
  if ($LASTEXITCODE -ne 0) { throw "Backend lint failed (exit $LASTEXITCODE)" }

  $env:DOCKER_HOST = $DockerHost
  Write-Host "==> Deploying via remote Docker ($DockerHost) ..." -ForegroundColor Cyan
  $buildArgs = @("compose", "-p", $ProjectName, "-f", $ComposeFile, "build")
  if ($NoCache) { $buildArgs += "--no-cache" }
  $buildArgs += @("api")
  & docker @buildArgs
  if ($LASTEXITCODE -ne 0) { throw "Remote docker compose build failed" }

  & docker compose -p $ProjectName -f $ComposeFile up -d --no-deps api
  if ($LASTEXITCODE -ne 0) { throw "Remote docker compose up failed" }

  Write-Host "==> Verifying production endpoints ..." -ForegroundColor Cyan
  Start-Sleep -Seconds 4
  $health = Invoke-RestMethod -Uri "http://$($TargetHost):3005/api/health" -TimeoutSec 15
  Write-Host "    LAN /api/health: $($health | ConvertTo-Json -Compress)" -ForegroundColor Green

  $appResp = Invoke-WebRequest -Uri "http://$($TargetHost):3005/app/" -UseBasicParsing -TimeoutSec 15
  Write-Host "    LAN Mobile PWA /app/ status: $($appResp.StatusCode)" -ForegroundColor Green

  $adminResp = Invoke-WebRequest -Uri "http://$($TargetHost):3005/admin/" -UseBasicParsing -TimeoutSec 15
  Write-Host "    LAN Admin Studio /admin/ status: $($adminResp.StatusCode)" -ForegroundColor Green

  try {
    $tsHealth = Invoke-RestMethod -Uri "http://$($TailscaleHost):3005/api/health" -TimeoutSec 8
    Write-Host "    Tailscale /api/health: $($tsHealth | ConvertTo-Json -Compress)" -ForegroundColor Green
  } catch {
    Write-Host "    Tailscale probe skipped/unreachable from this host: $_" -ForegroundColor Yellow
  }
} finally {
  Pop-Location
}
