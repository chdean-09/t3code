#!/usr/bin/env bash
# Fork: builds the Linux x64 CLI archive that the Windows installer embeds as its WSL runtime,
# as upstream's release CI does on a Linux runner. Run inside WSL by fork-build-win.ps1.
# Usage: fork-build-wsl-runtime.sh <checkout as a WSL path> <commit> <output dir as a WSL path> [version]
set -euo pipefail
SRC="$1"
COMMIT="$2"
OUT="$3"
# The release version, which must match the Windows app's; defaults to the manifest's.
VERSION_OVERRIDE="${4:-}"
# The build runs from a clone on the distro's own filesystem: /mnt/c is slow and holds Windows natives.
REPO="${T3CODE_WSL_BUILD_DIR:-$HOME/t3code-build}"
TOOLS="$HOME/.local/t3-build-tools"

NODE_VERSION="$(sed -nE 's/^ *"node": "([0-9.]+)".*/\1/p' "$SRC/package.json" | head -n 1)"
PNPM_VERSION="$(sed -nE 's/^ *"packageManager": "pnpm@([0-9.]+)".*/\1/p' "$SRC/package.json")"
[[ -n "$NODE_VERSION" && -n "$PNPM_VERSION" ]] || { echo "Could not read Node/pnpm versions from package.json" >&2; exit 1; }

if ! command -v patchelf >/dev/null; then
  echo "patchelf is missing. Install it once in this distro: sudo apt-get install -y patchelf" >&2
  exit 2
fi

NODE_DIR="$TOOLS/node-v$NODE_VERSION-linux-x64"
if [[ ! -x "$NODE_DIR/bin/node" ]]; then
  echo "== Installing Node $NODE_VERSION into $TOOLS"
  mkdir -p "$TOOLS"
  tarball="node-v$NODE_VERSION-linux-x64.tar.xz"
  (
    cd "$TOOLS"
    curl -fsSLO "https://nodejs.org/dist/v$NODE_VERSION/$tarball"
    curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" | grep " $tarball\$" | sha256sum -c -
    tar -xJf "$tarball"
    rm "$tarball"
  )
fi
export PATH="$REPO/node_modules/.bin:$NODE_DIR/bin:$HOME/.cargo/bin:/usr/local/bin:/usr/bin:/bin"

if [[ "$(pnpm -v 2>/dev/null)" != "$PNPM_VERSION" ]]; then
  echo "== Installing pnpm $PNPM_VERSION"
  npm install -g "pnpm@$PNPM_VERSION" >/dev/null
fi

if ! command -v cargo >/dev/null; then
  echo "== Installing Rust"
  curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable --no-modify-path
fi

if [[ ! -d "$REPO/.git" ]]; then
  echo "== Cloning into $REPO"
  git clone --no-checkout "$SRC" "$REPO"
  git -C "$REPO" sparse-checkout set --no-cone '/*' '!/.repos/'
fi
cd "$REPO"
git fetch --quiet --no-tags "$SRC" '+refs/heads/*:refs/remotes/windows/*'
git checkout --quiet --force --detach "$COMMIT"
echo "== Building $(git log --oneline -1)"

export T3CODE_TELEMETRY_CHANNEL=dev

pnpm install --frozen-lockfile
if [[ -n "$VERSION_OVERRIDE" ]]; then
  node scripts/update-release-package-versions.ts "$VERSION_OVERRIDE"
fi
VERSION="$(node -p "require('./apps/desktop/package.json').version")"
vp run build:desktop:bundle
node scripts/apply-web-brand-assets.ts production apps/server/dist/client
node apps/server/scripts/cli.ts build-exe
cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml --target x86_64-unknown-linux-gnu

monitor_dir="$(mktemp -d)"
trap 'rm -rf "$monitor_dir"' EXIT
mkdir -p "$monitor_dir/linux-x64"
cp native/resource-monitor/target/x86_64-unknown-linux-gnu/release/t3-resource-monitor "$monitor_dir/linux-x64/"

rm -rf release-cli
node scripts/build-cli-archive.ts --platform linux --arch x64 --version "$VERSION" \
  --resource-monitor-dir "$monitor_dir" --output-dir release-cli
node scripts/smoke-cli-archive.ts --archive release-cli/t3-*-linux-x64.tar.gz --expect-version "$VERSION"

mkdir -p "$OUT"
rm -f "$OUT"/t3-*-linux-x64.tar.gz
cp release-cli/t3-*-linux-x64.tar.gz "$OUT/"
echo "== WSL runtime ready in $OUT"
