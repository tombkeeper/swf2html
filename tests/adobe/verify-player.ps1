# Read-only check of the project-local standalone reference player.
# The reference must match both the known build and Windows trust validation.
$ErrorActionPreference = 'Stop'
$player = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'tools\flashplayer32_0r0_465_win_sa.exe'
$expected = 'A4B333AC1DA12026989549015303D82231982838BCCFB544BA5FD188746066F0'
$expectedSigner = '9F664D9A5BCA4D3B2FB7FBAC7827F96DC565CC4C'
$hash = (Get-FileHash -LiteralPath $player -Algorithm SHA256).Hash
if ($hash -ne $expected) { throw "Reference player differs from the verified build. SHA-256 $hash" }
$signature = Get-AuthenticodeSignature -LiteralPath $player
if ($signature.Status -ne 'Valid') { throw "Authenticode validation failed. $($signature.StatusMessage)" }
if ($signature.SignerCertificate.Thumbprint -ne $expectedSigner -or !$signature.TimeStamperCertificate) {
    throw 'Unexpected signer or missing time stamp'
}
$file = Get-Item -LiteralPath $player
[pscustomobject]@{
    File = $file.Name
    Version = $file.VersionInfo.FileVersionRaw.ToString()
    Status = $signature.Status
    Signer = $signature.SignerCertificate.GetNameInfo('SimpleName', $false)
    TimestampAuthority = $signature.TimeStamperCertificate.Issuer
    SHA256 = $hash
}
