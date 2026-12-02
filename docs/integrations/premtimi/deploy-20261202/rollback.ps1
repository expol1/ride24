# Restore the functions to the revision that was live before PR 200 (main a177baf),
# with the same verify_jwt as before. Optional -Only to restore selected functions.
# Exact byte-level fallback: the ride24-edge-backup-*.zip made by backup-and-deploy.ps1.
param([string[]]$Only)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\functions.ps1"
$repo = (git rev-parse --show-toplevel)
$names = if ($Only) { $Only } else { @($Functions.Keys) }
foreach ($n in $names) { if (-not $Functions.Contains($n)) { throw "Unknown function $n" } }
$tree = Join-Path (Split-Path $repo) 'ride24-rollback-a177baf'
New-Tree $repo $Previous $tree
Deploy-From $tree $names
supabase functions list --project-ref $Ref -o json | Out-File -Encoding utf8 (Join-Path (Split-Path $repo) "ride24-edge-after-rollback-$(Get-Date -Format yyyyMMdd-HHmmss).json")
Write-Host 'Rolled back. Premtimi sales remain closed (database unchanged).' -ForegroundColor Yellow
