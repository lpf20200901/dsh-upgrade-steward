# 把本仓库装进本机 profile（开发态手装）。默认只打印计划，加 -Apply 才落盘。
# 用法：
#   pwsh -File scripts\install-local.ps1 -Profile "$env:USERPROFILE\.dsh\profiles\desktop"
#   pwsh -File scripts\install-local.ps1 -Profile ... -Apply
# ⚠️ 必须在 DSH 完全退出后跑：cordis.patch.yml 是 boot 期配置，运行时改会触发全量重建。
param(
  [Parameter(Mandatory = $true)][string]$Profile,
  [switch]$Apply
)

$ErrorActionPreference = 'Stop'
$pkgName = 'dsh-upgrade-steward'
$repo = Split-Path -Parent $PSScriptRoot
$manifestPath = Join-Path $Profile 'package.json'
$patchPath = Join-Path $Profile 'cordis.patch.yml'
$target = Join-Path $Profile "node_modules\$pkgName"

foreach ($required in @($manifestPath, $patchPath)) {
  if (-not (Test-Path $required)) { throw "找不到 $required（profile 路径对不对？）" }
}

$version = (Get-Content (Join-Path $repo 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$manifest = Get-Content $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$patch = Get-Content $patchPath -Raw -Encoding UTF8
$hasRow = $patch -match "id:\s*$([regex]::Escape($pkgName))"
$hasDep = $manifest.dependencies.PSObject.Properties.Name -contains $pkgName

Write-Host "profile : $Profile"
Write-Host "版本    : $version"
Write-Host "已装目录: $(if (Test-Path $target) { '有（会被覆盖）' } else { '无（新增）' })"
Write-Host "manifest: $(if ($hasDep) { '已有依赖' } else { '待加依赖' })"
Write-Host "patch 行: $(if ($hasRow) { '已有 insert 行' } else { '待加 insert 行' })"

if (-not $Apply) {
  Write-Host "`n这是计划（dry-run）。确认无误后加 -Apply 重跑。" -ForegroundColor Yellow
  return
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item $patchPath "$patchPath.bak-$stamp"
Copy-Item $manifestPath "$manifestPath.bak-$stamp"

# 1) 复制包本体（排除 node_modules/.git）
if (Test-Path $target) { Remove-Item -Recurse -Force $target }
New-Item -ItemType Directory -Force -Path $target | Out-Null
foreach ($item in @('package.json', 'cordis.patch.yml', 'README.md', 'README.zh.md', 'LICENSE', 'src', 'client')) {
  Copy-Item -Recurse -Force (Join-Path $repo $item) $target
}

# 2) 依赖（用精确版本；不跑 pnpm，避免它把未登记的插件当 extraneous 清掉）
if (-not $hasDep) {
  $manifest.dependencies | Add-Member -NotePropertyName $pkgName -NotePropertyValue $version -Force
  ($manifest | ConvertTo-Json -Depth 20) | Set-Content -Encoding UTF8 $manifestPath
  Write-Host "已加依赖 $pkgName@$version"
}

# 3) insert 行（新行必须包在 insert 下，裸条目会被当成改已有 id 而静默忽略）
if (-not $hasRow) {
  $block = @"

# 2026-12-11 手装：升级管家（本地开发态，不要跑 pnpm 免得被当 extraneous 清掉）
- insert:
    - id: $pkgName
      name: $pkgName
      config:
        enabled: true
        autoCheckOnOpen: true
"@
  Add-Content -Path $patchPath -Value $block -Encoding UTF8
  Write-Host "已加 insert 行"
}

Write-Host "`n完成。备份后缀 .bak-$stamp。现在启动 DSH 才会生效。" -ForegroundColor Green
