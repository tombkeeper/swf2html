# Explicit environment values take precedence over installed and portable tools.
param([Parameter(Mandatory)][ValidateSet('NODE','PYTHON','NODE_PATH')][string]$Name)
$value = [Environment]::GetEnvironmentVariable($Name, 'Process')
if ($value) { return $value }
if ($Name -ne 'NODE_PATH') {
    $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue |
        Where-Object { $_.Source -notlike '*\Microsoft\WindowsApps\*' } |
        Select-Object -First 1
    if ($command) { return $command.Source }
}
$settings = Join-Path (Split-Path -Parent $PSScriptRoot) '.build/local-tools.json'
if (Test-Path -LiteralPath $settings) {
    $value = (Get-Content -LiteralPath $settings -Raw -Encoding UTF8 | ConvertFrom-Json).$Name
    if ($value) { return $value }
}
if ($Name -ne 'NODE_PATH') { throw "Install $Name or set the $Name environment variable." }
