# Fork: one command for a Windows installer that can also run projects in WSL.
# Builds the WSL runtime inside the distro from this checkout's HEAD, then the installer around it.
# Usage: .\scripts\fork-build-win.ps1 [-Distro Ubuntu]
param([string]$Distro = "Ubuntu")
# Not "Stop": Windows PowerShell turns redirected native stderr into errors. Exit codes are checked instead.

$repo = Split-Path -Parent $PSScriptRoot
Push-Location $repo
try {
  $commit = (git rev-parse HEAD).Trim()
  if (git status --porcelain) {
    Write-Warning "Uncommitted changes go into the Windows app only. The WSL runtime is built from commit $commit."
  }

  $out = Join-Path $repo "release\wsl-runtime"
  function ConvertTo-WslPath([string]$path) {
    (wsl.exe -d $Distro -- wslpath -a ($path -replace '\\', '/')).Trim()
  }
  $repoWsl = ConvertTo-WslPath $repo
  $outWsl = ConvertTo-WslPath $out

  Write-Host "== Building the WSL runtime in $Distro"
  wsl.exe -d $Distro -- bash "$repoWsl/scripts/fork-build-wsl-runtime.sh" $repoWsl $commit $outWsl
  if ($LASTEXITCODE -ne 0) { throw "WSL runtime build failed (exit $LASTEXITCODE)." }

  $archive = Get-ChildItem $out -Filter "t3-*-linux-x64.tar.gz" | Select-Object -First 1
  if (-not $archive) { throw "No WSL runtime archive in $out." }

  Write-Host "== Building the Windows installer"
  node scripts/build-desktop-artifact.ts --platform win --target nsis --wsl-runtime $archive.FullName
  if ($LASTEXITCODE -ne 0) { throw "Windows installer build failed (exit $LASTEXITCODE)." }
} finally {
  Pop-Location
}
