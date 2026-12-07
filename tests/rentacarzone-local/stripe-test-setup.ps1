# LOCAL ONLY. Stores the owner's Stripe TEST secret key for the local Ride24 test host.
# The key is typed by the owner, never shown, never written to the repository or logs.
# Anything other than a TEST secret key (sk_test_...) is refused. Nothing in Stripe is changed.
param([string]$EnvFile = (Join-Path $env:LOCALAPPDATA 'Ride24-local\stripe-test.env'))
$ErrorActionPreference = 'Stop'

$secure = Read-Host 'Wklej Secret key z trybu TESTOWEGO Stripe (sk_test_...)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
$key = $key.Trim()
if ($key -notmatch '^sk_test_[A-Za-z0-9]{24,}$') { throw 'To nie jest klucz TESTOWY Stripe (sk_test_...). Nic nie zapisano.' }

# Webhook signing secret of the Stripe CLI for the SAME account (local forwarding only).
$whsec = (& stripe listen --api-key $key --print-secret 2>$null | Select-Object -Last 1)
if ($null -eq $whsec -or $whsec.Trim() -notmatch '^whsec_[A-Za-z0-9]{16,}$') { throw 'Stripe CLI nie zwrocil sekretu (sprawdz klucz TEST i polaczenie). Nic nie zapisano.' }

New-Item -ItemType Directory -Force -Path (Split-Path $EnvFile) | Out-Null
Set-Content -Path $EnvFile -Encoding ascii -Value @('RIDE24_LOCAL_STRIPE=real', "STRIPE_SECRET_KEY=$key", "STRIPE_WEBHOOK_SECRET=$($whsec.Trim())")
# Readable by the current Windows user only.
icacls $EnvFile /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
$key = $null; $whsec = $null
Write-Host "Zapisano lokalnie (klucz nie zostal wyswietlony): $EnvFile"
