param(
  [switch]$Init,
  [switch]$DebugBuild
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")

if (-not $env:NDK_HOME -and $env:ANDROID_HOME) {
  $ndkRoot = Join-Path $env:ANDROID_HOME "ndk"
  if (Test-Path $ndkRoot) {
    $latestNdk = Get-ChildItem $ndkRoot -Directory | Sort-Object Name -Descending | Select-Object -First 1
    if ($latestNdk) { $env:NDK_HOME = $latestNdk.FullName }
  }
}

$tmpDir = Join-Path $RepoRoot "mobile-tauri\src-tauri\target\tmp"
New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
$env:TMP = $tmpDir
$env:TEMP = $tmpDir
$env:TMPDIR = $tmpDir

Push-Location $RepoRoot
try {
  Write-Host "==> Building mobile-web bundle for Tauri ..." -ForegroundColor Cyan
  pnpm run mobile:build:tauri
  if ($LASTEXITCODE -ne 0) { throw "mobile-web Tauri build failed" }

  Push-Location (Join-Path $RepoRoot "mobile-tauri")
  try {
    if (-not (Test-Path "node_modules")) {
      pnpm install
      if ($LASTEXITCODE -ne 0) { throw "mobile-tauri pnpm install failed" }
    }

    if ($Init) {
      Write-Host "==> Initializing Tauri Android project ..." -ForegroundColor Cyan
      pnpm run android:init
      if ($LASTEXITCODE -ne 0) { throw "tauri android init failed" }
    }

    # Ensure cleartext HTTP (LAN / Tailscale) and network state permission in AndroidManifest.xml
    $manifestPath = Join-Path $RepoRoot "mobile-tauri\src-tauri\gen\android\app\src\main\AndroidManifest.xml"
    if (Test-Path $manifestPath) {
      $manifest = Get-Content $manifestPath -Raw
      if ($manifest -notmatch 'ACCESS_NETWORK_STATE') {
        $manifest = $manifest -replace '<uses-permission android:name="android\.permission\.INTERNET" />', "<uses-permission android:name=`"android.permission.INTERNET`" />`r`n    <uses-permission android:name=`"android.permission.ACCESS_NETWORK_STATE`" />"
      }
      $manifest = $manifest -replace 'android:usesCleartextTraffic="\$\{usesCleartextTraffic\}"', 'android:usesCleartextTraffic="true"'
      Set-Content -Path $manifestPath -Value $manifest -Encoding utf8
    }

    Write-Host "==> Running Rust unit tests ..." -ForegroundColor Cyan
    pnpm run rust:test
    if ($LASTEXITCODE -ne 0) { throw "Rust tests failed" }

    Write-Host "==> Building Android APK ..." -ForegroundColor Cyan
    if ($DebugBuild) {
      pnpm exec tauri android build --apk --debug
    } else {
      pnpm exec tauri android build --apk
    }
    if ($LASTEXITCODE -ne 0) { throw "tauri android build failed" }
  } finally {
    Pop-Location
  }
} finally {
  Pop-Location
}
