$ErrorActionPreference = 'Stop'

$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$releaseRoot = Join-Path $projectRoot 'release'
$sourceRoot = (Resolve-Path -LiteralPath (Join-Path $releaseRoot 'win-unpacked')).Path
$package = Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$archive = Join-Path $releaseRoot ("SciLoom-$($package.version)-x64-portable-$(Get-Date -Format 'yyyyMMdd-HHmm').zip")

if (-not (Test-Path -LiteralPath $sourceRoot)) {
  throw "缺少 Windows 应用目录：$sourceRoot"
}

if (Test-Path -LiteralPath $archive) {
  throw "发行包已存在，为保留历史版本已停止打包：$archive"
}

& tar.exe -a -c -f $archive -C $sourceRoot .
if ($LASTEXITCODE -ne 0) {
  throw "便携版压缩失败，退出码：$LASTEXITCODE"
}
Get-Item -LiteralPath $archive | Select-Object FullName, Length, LastWriteTime
