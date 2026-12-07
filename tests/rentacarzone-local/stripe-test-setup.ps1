# LOCAL ONLY. Stores the owner's Stripe TEST secret key for the local Ride24 test host.
# - The key is typed/pasted into a hidden prompt (Read-Host -AsSecureString): not echoed, not in
#   PowerShell history, not in a transcript.
# - Only a TEST secret key (sk_test_...) is accepted; sk_live_ / rk_ / anything else is refused.
# - The key is never put on a command line (process list / process-creation audit logs): the Stripe
#   CLI receives it through the STRIPE_API_KEY variable of this process only, removed afterwards.
# - It is written only outside any Git repository, to a folder readable by the current Windows user only.
# - Nothing in the Stripe account is changed (the CLI only issues a local webhook signing secret).
param([string]$EnvFile = (Join-Path $env:LOCALAPPDATA 'Ride24-local\stripe-test.env'))
$ErrorActionPreference = 'Stop'

$stripe = Get-Command stripe -ErrorAction SilentlyContinue
if (-not $stripe) {
  # winget does not always add a PATH link: use the installed package directly.
  $found = Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages\Stripe.StripeCli_*\stripe.exe') -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { $stripe = Get-Command $found.FullName }
}
if (-not $stripe) { throw 'Brak Stripe CLI (winget install Stripe.StripeCli). Nic nie zapisano.' }
$dir = Split-Path -Parent ([IO.Path]::GetFullPath($EnvFile))
# Never inside a Git working tree (e.g. the Ride24 repository).
$probe = $dir
while ($probe) {
  if (Test-Path (Join-Path $probe '.git')) { throw "Folder $dir jest w repozytorium Git. Nic nie zapisano." }
  $probe = Split-Path -Parent $probe
}

$secure = Read-Host 'Wklej Secret key z trybu TESTOWEGO Stripe (sk_test_...)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
$key = $key.Trim()
if ($key -notmatch '^sk_test_[A-Za-z0-9]{24,}$') { $key = $null; throw 'To nie jest klucz TESTOWY Stripe (sk_test_...). Nic nie zapisano.' }

try {
  # Webhook signing secret of the Stripe CLI for the SAME account (local forwarding only).
  $env:STRIPE_API_KEY = $key
  $whsec = (& $stripe.Source listen --print-secret 2>$null | Select-Object -Last 1)
} finally { Remove-Item Env:STRIPE_API_KEY -ErrorAction SilentlyContinue }
if ($null -eq $whsec -or $whsec.Trim() -notmatch '^whsec_[A-Za-z0-9]{16,}$') {
  $key = $null; throw 'Stripe CLI nie zwrocil sekretu (sprawdz klucz TEST i polaczenie). Nic nie zapisano.'
}

# Folder first, restricted to the current user (no inherited access), then the file inside it.
New-Item -ItemType Directory -Force -Path $dir | Out-Null
icacls $dir /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null
Set-Content -Path $EnvFile -Encoding ascii -Value @('RIDE24_LOCAL_STRIPE=real', "STRIPE_SECRET_KEY=$key", "STRIPE_WEBHOOK_SECRET=$($whsec.Trim())")
icacls $EnvFile /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
$key = $null; $whsec = $null; $secure.Dispose()
# A pasted key stays in the clipboard: clear it (Windows clipboard history, Win+V, must be cleared by hand if enabled).
try { Set-Clipboard -Value ' ' } catch {}
Write-Host "Zapisano lokalnie (klucz nie zostal wyswietlony): $EnvFile"
Write-Host 'Schowek wyczyszczony. Jesli masz wlaczona historie schowka (Win+V), usun z niej wpis z kluczem.'
