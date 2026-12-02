# Shared definition: functions on the Premtimi path and their CURRENT production verify_jwt.
# NoVerify = $true  -> deployed with --no-verify-jwt (matches production on 2 Dec 2026).
$Ref = 'zwyerdeuvyzgkgwglowr'
$Target = '36c5e87729066bc033b3a5e3feb671527cd26040'    # main after merge of PR 200
$Previous = 'a177baf587f6e39ec6d3cd48dab3fcb2198da3ec'  # main before merge (source of current deploy)
$Functions = [ordered]@{
  'generate-voucher'        = $true
  'api-partner-admin'       = $false
  'booking-options'         = $false
  'client-cancel-booking'   = $false
  'api-booking-status-sync' = $true
  'api-booking-dispatch'    = $true
  'stripe-webhook'          = $true
  'create-booking-request'  = $false
  'create_checkout_session' = $true
  'search-api'              = $true
}
function Invoke-Sb { param([string[]]$SbArgs) & supabase @SbArgs; if ($LASTEXITCODE -ne 0) { throw "supabase $($SbArgs -join ' ') failed ($LASTEXITCODE)" } }
function New-Tree($repo, $sha, $path) {
  if (Test-Path $path) { git -C $repo worktree remove --force $path 2>$null; Remove-Item -Recurse -Force $path -ErrorAction SilentlyContinue }
  git -C $repo fetch origin $sha 2>$null; git -C $repo worktree add --detach $path $sha | Out-Null
  if ((git -C $path rev-parse HEAD) -ne $sha) { throw "Worktree $path is not at $sha" }
}
function Deploy-From($tree, $names) {
  Push-Location $tree
  try {
    foreach ($fn in $names) {
      $cmd = @('functions','deploy',$fn,'--project-ref',$Ref,'--use-api')
      if ($Functions[$fn]) { $cmd += '--no-verify-jwt' }
      Write-Host "== deploy $fn (verify_jwt=$(-not $Functions[$fn]))"
      Invoke-Sb $cmd
    }
  } finally { Pop-Location }
}
