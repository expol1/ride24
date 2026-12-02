# Ride24 reusable local partner E2E (Windows). Free: local Docker + Supabase CLI only.
# Usage:  powershell -ExecutionPolicy Bypass -File .\tests\partner-e2e\run.ps1 [-StripeTest]
#   -StripeTest  prompts for a Stripe TEST key (sk_test_/rk_test_) without echo; it is kept
#                only in this process's environment and never written to disk.
param([switch]$StripeTest)
$ErrorActionPreference = 'Stop'

function Require($cmd, $hint) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "$cmd not found on PATH. $hint" }
}
Require node 'Install Node.js 24 (https://nodejs.org).'
Require docker 'Install Docker Desktop and select Linux containers.'
Require supabase 'Install Supabase CLI 2.122.1 or newer 2.x, e.g. scoop install supabase.'
docker info *> $null
if ($LASTEXITCODE -ne 0) { throw 'Docker engine is not running. Start Docker Desktop.' }
$v = (supabase --version).Trim()
$p = $v.Split('.')
if ([int]$p[0] -ne 2 -or [int]$p[1] -lt 122) { throw "Supabase CLI $v found; 2.122.1 or a newer 2.x release is required." }

if ($StripeTest) {
  $secure = Read-Host 'Stripe TEST secret key (input hidden)' -AsSecureString
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  if ($plain -notmatch '^(sk|rk)_test_') { throw 'Only a Stripe TEST key (sk_test_ / rk_test_) is accepted.' }
  $env:RIDE24_E2E_STRIPE_TEST_KEY = $plain
  Remove-Variable plain
}
try {
  node "$PSScriptRoot/run.mjs"
  $code = $LASTEXITCODE
} finally {
  Remove-Item Env:RIDE24_E2E_STRIPE_TEST_KEY -ErrorAction SilentlyContinue
}
exit $code
