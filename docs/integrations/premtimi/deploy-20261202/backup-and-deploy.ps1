# Step 1 of the Premtimi production procedure. Premtimi stays api_enabled=false / draft.
# Run from the root of a ride24 checkout:  powershell -ExecutionPolicy Bypass -File .\docs\integrations\premtimi\deploy-20261202\backup-and-deploy.ps1
# Requires: git, Supabase CLI 2.x logged in (supabase login) with access to the project.
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\functions.ps1"
$repo = (git rev-parse --show-toplevel)
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$backup = Join-Path (Split-Path $repo) "ride24-edge-backup-$stamp"
New-Item -ItemType Directory $backup | Out-Null

# 1. Record current production state.
supabase functions list --project-ref $Ref -o json | Out-File -Encoding utf8 "$backup\versions-before.json"
if ($LASTEXITCODE -ne 0) { throw 'Cannot list functions (supabase login?)' }

# 2. Download the exact deployed source of every function that will change.
foreach ($fn in $Functions.Keys) {
  $dir = Join-Path $backup $fn
  New-Item -ItemType Directory $dir | Out-Null
  & supabase functions download $fn --project-ref $Ref --workdir $dir --use-api
  if ($LASTEXITCODE -ne 0) { & supabase functions download $fn --project-ref $Ref --workdir $dir }
  if ($LASTEXITCODE -ne 0) { throw "Backup of $fn failed - nothing was deployed" }
}
Compress-Archive -Path "$backup\*" -DestinationPath "$backup.zip"
Write-Host "Backup: $backup.zip"

# 3. Deploy the merged main revision from a clean worktree (your checkout is not touched).
$tree = Join-Path (Split-Path $repo) 'ride24-deploy-36c5e87'
New-Tree $repo $Target $tree
$ok = $false
try { Deploy-From $tree @($Functions.Keys); $ok = $true }
finally {
  supabase functions list --project-ref $Ref -o json | Out-File -Encoding utf8 "$backup\versions-after.json"
  if (-not $ok) { Write-Host "DEPLOY STOPPED. Roll back with: .\docs\integrations\premtimi\deploy-20261202\rollback.ps1" -ForegroundColor Red }
}
Write-Host 'Deployed. Tell Claude to run the post-deploy checks (no bookings, no payments).' -ForegroundColor Green
