# Use installed tools first. The optional local Rust cache is not distributed.
$ErrorActionPreference = 'Stop'
$previous = @{}
foreach ($key in 'PATH','CARGO_HOME','RUSTUP_HOME','CARGO_TARGET_DIR','NODE') {
    $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
}
Push-Location -LiteralPath $PSScriptRoot
try {
    if (!(Get-Command cargo -CommandType Application -ErrorAction SilentlyContinue) -and
        (Test-Path -LiteralPath '.build\cargo\bin\cargo.exe')) {
        $env:CARGO_HOME = Join-Path $PSScriptRoot '.build\cargo'
        $env:RUSTUP_HOME = Join-Path $PSScriptRoot '.build\rustup'
        $env:PATH = "$env:CARGO_HOME\bin;$env:PATH"
    }
    $env:CARGO_TARGET_DIR = Join-Path $PSScriptRoot '.build\target'
    $env:NODE = & .\scripts\resolve-tool.ps1 NODE
    if (!(Test-Path -LiteralPath 'scripts\node_modules\terser\package.json') -or
        (Get-Content -Raw 'scripts\node_modules\terser\package.json' | ConvertFrom-Json).version -ne
        (Get-Content -Raw 'scripts\package.json' | ConvertFrom-Json).devDependencies.terser) {
        npm.cmd ci --prefix scripts --include=dev --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) {throw 'Could not install build dependencies'}
    }
    cargo test --locked
    if ($LASTEXITCODE -ne 0) {throw 'Tests failed'}
    cargo build --locked --release --bins
    if ($LASTEXITCODE -ne 0) {throw 'Build failed'}
    $bin = Join-Path $PSScriptRoot 'bin'
    [void][System.IO.Directory]::CreateDirectory($bin)
    foreach ($binary in 'swf2html.exe','exe2swf.exe') {
        Copy-Item -LiteralPath (Join-Path '.build\target\release' $binary) -Destination (Join-Path $bin $binary)
    }
} finally {
    Pop-Location
    foreach ($key in $previous.Keys) {
        # Preserve unset variables. Cargo rejects an empty CARGO_TARGET_DIR.
        Set-Item -LiteralPath "Env:$key" -Value $previous[$key]
    }
}
