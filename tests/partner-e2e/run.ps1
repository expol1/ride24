$ErrorActionPreference = 'Stop'
node "$PSScriptRoot/run.mjs"
exit $LASTEXITCODE
