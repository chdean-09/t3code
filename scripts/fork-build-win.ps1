# Fork: one command for a Windows installer that can also run projects in WSL.
# Builds the WSL runtime inside the distro from this checkout's HEAD, then the installer around it.
# The installed app updates itself from this checkout (apps/desktop/src/electron/ForkSourceUpdater.ts).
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

  # Upstream takes the version from a tag on HEAD; the fork's commits sit on top of that tag.
  $tag = git describe --tags --abbrev=0 --match "v[0-9]*" --exclude "*-*" HEAD 2>$null
  $version = if ($LASTEXITCODE -eq 0) { $tag.Trim().Substring(1) } else { "" }
  $branch = git symbolic-ref --quiet --short HEAD 2>$null
  $updateArgs = @()
  if ($version -and $branch) {
    $updateYml = Join-Path $repo "release\fork-app-update.yml"
    New-Item -ItemType Directory -Force (Split-Path $updateYml) | Out-Null
    # No BOM and LF only: DesktopUpdates.ts splits on "\n", so a BOM or CRLF hides keys and the app reports no update feed.
    $lines = @("provider: fork-git", "repo: $repo", "branch: $($branch.Trim())", "distro: $Distro")
    [IO.File]::WriteAllText($updateYml, ($lines -join "`n") + "`n")
    $env:T3CODE_FORK_APP_UPDATE_YML = $updateYml
    $updateArgs = @("--build-version", $version)
  } else {
    Write-Warning "HEAD is not a branch on a stable tag, so this build can't update itself."
    Remove-Item Env:T3CODE_FORK_APP_UPDATE_YML -ErrorAction SilentlyContinue
  }

  $out = Join-Path $repo "release\wsl-runtime"
  function ConvertTo-WslPath([string]$path) {
    (wsl.exe -d $Distro -- wslpath -a ($path -replace '\\', '/')).Trim()
  }
  $repoWsl = ConvertTo-WslPath $repo
  $outWsl = ConvertTo-WslPath $out

  Write-Host "== Building the WSL runtime in $Distro"
  wsl.exe -d $Distro -- bash "$repoWsl/scripts/fork-build-wsl-runtime.sh" $repoWsl $commit $outWsl $version
  if ($LASTEXITCODE -ne 0) { throw "WSL runtime build failed (exit $LASTEXITCODE)." }

  $archive = Get-ChildItem $out -Filter "t3-*-linux-x64.tar.gz" | Select-Object -First 1
  if (-not $archive) { throw "No WSL runtime archive in $out." }

  Write-Host "== Building the Windows installer"
  node scripts/build-desktop-artifact.ts --platform win --target nsis --wsl-runtime $archive.FullName @updateArgs
  if ($LASTEXITCODE -ne 0) { throw "Windows installer build failed (exit $LASTEXITCODE)." }
} finally {
  Pop-Location
}
