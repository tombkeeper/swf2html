# Replay a measured Adobe reference against fresh standalone HTML pages.
param([switch]$Full, [switch]$LiveCapture, [switch]$ReportOnly)
$ErrorActionPreference = 'Stop'
$previous = @{}
foreach ($key in 'BASELINE','MOVIES','NODE_PATH','PYTHON','PYTHONUTF8') {
    $previous[$key] = [Environment]::GetEnvironmentVariable($key,'Process')
}
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    # Check private inputs before starting browser tests or writing any reports.
    $cases = Get-Content -LiteralPath 'tests/fixtures/cases.json' -Raw -Encoding UTF8 | ConvertFrom-Json
    $required = foreach ($case in $cases) {
        "examples/real/$($case.file)"
        [IO.Path]::ChangeExtension("examples/real/$($case.file)", 'html')
    }
    if (!$LiveCapture) { $required += 'tests/baselines/adobe/adobe32.zip' }
    $required += 'tests/baselines/adobe/adobe32-sync.json'
    if ($Full) { $required += $(if ($env:BASELINE) { $env:BASELINE } else { 'tests/baselines/html' }) }
    $missing = @($required | Where-Object { !(Test-Path -LiteralPath $_) })
    if ($missing.Count) { throw "Optional local comparison requires $($missing -join ', '). Use build.ps1 for the default tests." }
    $python = & .\scripts\resolve-tool.ps1 PYTHON
    $node = & .\scripts\resolve-tool.ps1 NODE
    $env:NODE_PATH = & .\scripts\resolve-tool.ps1 NODE_PATH
    $env:PYTHON=$python
    $env:PYTHONUTF8='1'
    $env:MOVIES='.build/adobe/offline'
    if (!$env:BASELINE) { $env:BASELINE='tests/baselines/html' }
    $sourceArgs = @()
    & $node --no-warnings tests/browser/avm1.cjs
    if ($LASTEXITCODE) {throw 'WaitForFrame regression'}
    & $python -B tests/adobe/test_checks.py
    if ($LASTEXITCODE) {throw 'Measurement self-tests failed'}
    if ($LiveCapture) {
        & .\tests\adobe\verify-player.ps1
        $sourceArgs += '--live'
    }
    if (!$ReportOnly) {
        & $python -B tests/adobe/prepare.py
        if ($LASTEXITCODE) {throw 'Failed to compile isolated exports'}
        & $node tests/adobe/opening.cjs
        if ($LASTEXITCODE) {throw 'Opening audio regression'}
        & $node tests/adobe/browser.cjs
        if ($LASTEXITCODE) {throw 'Browser run failed'}
    }
    & $python -B tests/adobe/compare.py @sourceArgs
    $failed = $LASTEXITCODE
    if ($failed -ne 0 -and $failed -ne 3) {throw 'Missing or invalid measurements'}
    & $python -B tests/adobe/report.py @sourceArgs
    if ($LASTEXITCODE) {throw 'Report failed'}
    if ($Full) {
        & $node tests/browser/playback.cjs
        if ($LASTEXITCODE) {throw 'Replay regression'}
        & $node tests/browser/rendering.cjs --formats --baseline
        if ($LASTEXITCODE) {throw 'Rendering regression'}
        & $node tests/browser/avm2.cjs --baseline
        if ($LASTEXITCODE) {throw 'AVM2 regression'}
    }
    if ($failed) {throw 'Comparison exceeded limits. See the generated report.'}
} finally {
    Pop-Location
    foreach ($key in $previous.Keys) {
        Set-Item -LiteralPath "Env:$key" -Value $previous[$key]
    }
}
