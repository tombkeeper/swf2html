# Prepare offline browser fixtures using this checkout's compiler and the
# SWF library's own example files, copied to scratch space before conversion.
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
try {
    $roots = @($env:CARGO_HOME, "$HOME\.cargo", '.build\cargo')
    $samples = $roots | Where-Object { $_ } | ForEach-Object {
        Get-Item -Path "$_\registry\src\*\swf-0.2.2\tests\swfs" -ErrorAction SilentlyContinue
    } | Select-Object -First 1
    if (!$samples) { throw 'Run build.ps1 to populate the Cargo cache first.' }
    $python = & .\scripts\resolve-tool.ps1 PYTHON
    & $python -B 'tests\fixtures\fixture.py'
    if ($LASTEXITCODE -ne 0) {throw 'Fixture generator failed'}
    & $python -B 'tests\fixtures\tolerance.py'
    if ($LASTEXITCODE -ne 0) {throw 'Tolerance fixture generator failed'}
    & $python -B 'tests\fixtures\as3_fixture.py'
    if ($LASTEXITCODE -ne 0) {throw 'AS3 fixture generator failed'}
    $files = Get-ChildItem -LiteralPath $samples.FullName -File -Filter '*.swf' |
        Where-Object { $_.Name -match '^(Avm2|SymbolClass|BitmapLineStyle|DefineBits|DefineFont|DefineText|DefineEditText|DefineSprite)' }
    $dest = Join-Path $PWD '.build\fixtures'
    $files | Copy-Item -Destination $dest
    $names = @($files | ForEach-Object { Join-Path $dest $_.Name })
    foreach ($case in 'reference','isolated','damaged') {
        $names += Join-Path $dest "tolerance-$case.swf"
    }
    $names += Join-Path $dest 'lifetime.swf'
    $names += Join-Path $dest 'missing-bitmap.swf'
    $names += Join-Path $dest 'graphics.swf'
    $names += Join-Path $dest 'limits.swf'
    $names += (Get-ChildItem -LiteralPath 'examples' -File -Filter '*.swf').FullName
    & .\bin\swf2html.exe @names
    if ($LASTEXITCODE -ne 0) {throw 'Fixture conversion failed'}
} finally {
    Pop-Location
}
