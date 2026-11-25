$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$source = Join-Path $PSScriptRoot 'guard-launcher.cs'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
foreach ($name in @('git', 'gh')) {
  $output = Join-Path $root "bin\$name.exe"
  if (!(Test-Path -LiteralPath $output) -or (Get-Item -LiteralPath $source).LastWriteTimeUtc -gt (Get-Item -LiteralPath $output).LastWriteTimeUtc) {
    & $compiler /nologo /target:exe "/out:$output" $source
    if ($LASTEXITCODE -ne 0) { throw "Could not build $name guard launcher" }
  }
}
