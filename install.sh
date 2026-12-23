#!/usr/bin/env bash
# install.sh: build Collider from this checkout and install it for the current user. Run it again to update:
# it pulls the newest commits first (when the checkout tracks a remote branch), then builds and replaces the
# installed copy.
#
#   ./install.sh              install, or update an earlier install
#   ./install.sh --no-pull    build what is checked out now, without pulling
#   ./install.sh --help
#
# What it installs (all under your home folder, no root needed):
#   ~/.local/bin/collider                              the app
#   ~/.local/share/applications/collider.desktop       its menu entry
#   ~/.local/share/icons/hicolor/<size>/apps/collider.png
#   ~/.local/share/collider-source/                    what uninstall.sh needs (the file list, backups)
#
# Neutron keeps a collider.desktop it finds (`neutron setup` / `neutron update` then leave the menu entry
# alone), so this build stays the one the menu starts. Neutron's own "Neutron Collider" entry, and a
# collider.desktop that was there before, are moved into the backup folder and put back by uninstall.sh.
# Settings (~/.config/collider) are shared with Neutron's Collider and are never touched.
#
# Needs Rust (cargo), Node.js with npm, and Tauri's Linux build dependencies (webkit2gtk-4.1 and friends;
# see BUILD.md). Neutron itself is not installed here: Collider offers "Set up" on its first start.

set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_DIR="$HOME/.local/bin"
APPS_DIR="$DATA_HOME/applications"
ICON_ROOT="$DATA_HOME/icons/hicolor"
STATE_DIR="$DATA_HOME/collider-source"
BACKUP_DIR="$STATE_DIR/backup"
MANIFEST="$STATE_DIR/installed-files"
BIN="$BIN_DIR/collider"
DESKTOP="$APPS_DIR/collider.desktop"

PULL=1
for arg in "$@"; do
  case "$arg" in
    --no-pull) PULL=0 ;;
    -h|--help) sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "install.sh: unknown option: $arg (see --help)" >&2; exit 2 ;;
  esac
done

say()  { printf '\033[1;35m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mwarning:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31merror:\033[0m %s\n' "$*" >&2; exit 1; }

# --- what is needed to build ----------------------------------------------------------------------------
missing=()
for tool in cargo npm node; do command -v "$tool" >/dev/null 2>&1 || missing+=("$tool"); done
if ((${#missing[@]})); then
  die "missing ${missing[*]}. Install Rust (https://rustup.rs) and Node.js with npm, plus Tauri's system
       packages (Arch: sudo pacman -S --needed nodejs npm webkit2gtk-4.1 base-devel curl wget file openssl
       librsvg; other distributions: https://v2.tauri.app/start/prerequisites/), then run this again."
fi
if command -v pkg-config >/dev/null 2>&1 && ! pkg-config --exists webkit2gtk-4.1 2>/dev/null; then
  warn "webkit2gtk-4.1 development files were not found; the build will likely fail (see BUILD.md)."
fi

cd "$REPO"
[[ -f package.json && -f src-tauri/tauri.conf.json ]] || die "run this from the Collider checkout ($REPO is not one)"

# --- update: pull first ---------------------------------------------------------------------------------
before=""
if ((PULL)) && git -C "$REPO" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  if git -C "$REPO" rev-parse --abbrev-ref --symbolic-full-name '@{u}' >/dev/null 2>&1; then
    before="$(git -C "$REPO" rev-parse --short HEAD)"
    say "Pulling the newest commits"
    if ! git -C "$REPO" pull --ff-only; then
      warn "could not pull (local changes, or the branch has moved apart from its remote). Building what is checked out."
    fi
    after="$(git -C "$REPO" rev-parse --short HEAD)"
    [[ "$before" != "$after" ]] && say "Updated the source: $before -> $after"
  else
    say "This branch tracks no remote branch; building what is checked out"
  fi
fi

# --- build ------------------------------------------------------------------------------------------------
# npm ci only when the installed packages don't match package-lock.json (first run, or a pull changed it).
if [[ ! -f node_modules/.package-lock.json || package-lock.json -nt node_modules/.package-lock.json ]]; then
  say "Installing the front end's packages (npm ci)"
  npm ci --no-audit --no-fund
fi
say "Building Collider (the first build takes a few minutes)"
npx --no-install tauri build --no-bundle
BUILT="$REPO/src-tauri/target/release/collider"
[[ -x "$BUILT" ]] || die "the build finished without $BUILT"
VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' src-tauri/Cargo.toml | head -1)"

# --- install ----------------------------------------------------------------------------------------------
mkdir -p "$BIN_DIR" "$APPS_DIR" "$BACKUP_DIR"
first_install=1
[[ -f "$MANIFEST" ]] && first_install=0

# Keep what this install would replace or hide, once (an update must not back up our own files).
if ((first_install)); then
  if [[ -e "$DESKTOP" ]]; then cp -p "$DESKTOP" "$BACKUP_DIR/collider.desktop"; fi
  if [[ -e "$BIN" ]]; then cp -p "$BIN" "$BACKUP_DIR/collider.bin"; fi
fi
# Neutron's "Neutron Collider" entry: hidden while this build is installed, so the menu has one Collider.
if [[ -e "$APPS_DIR/neutron-collider.desktop" ]]; then
  mv -f "$APPS_DIR/neutron-collider.desktop" "$BACKUP_DIR/neutron-collider.desktop"
fi

# Swap the binary by rename, so a running Collider keeps its own copy and nothing reads half a file.
install -m 0755 "$BUILT" "$BIN.new"
mv -f "$BIN.new" "$BIN"

declare -A SIZES=( [32x32]=32x32.png [64x64]=64x64.png [128x128]=128x128.png [256x256]=128x128@2x.png [512x512]=icon.png )
icons=()
for size in "${!SIZES[@]}"; do
  src="src-tauri/icons/${SIZES[$size]}"
  [[ -f "$src" ]] || continue
  install -Dm 0644 "$src" "$ICON_ROOT/$size/apps/collider.png"
  icons+=("$ICON_ROOT/$size/apps/collider.png")
done

# PATH is spelled out: a menu launch may not include ~/.local/bin, and Collider runs `neutron` and `mudhut`
# from PATH (the same line Neutron writes). StartupWMClass ties the window to this entry.
cat > "$DESKTOP.new" <<EOF
[Desktop Entry]
Type=Application
Name=Collider
GenericName=Adobe apps on Linux
Comment=Install and run Adobe apps and their plugins on Linux
Exec=env PATH=$BIN_DIR:/usr/local/bin:/usr/bin:/bin $BIN
TryExec=$BIN
Icon=collider
Terminal=false
StartupWMClass=collider
Categories=Graphics;AudioVideo;Video;
Keywords=Adobe;Premiere;After Effects;Photoshop;Neutron;Wine;
X-Collider-Source=$REPO
EOF
mv -f "$DESKTOP.new" "$DESKTOP"

{ echo "$BIN"; echo "$DESKTOP"; printf '%s\n' "${icons[@]}"; } > "$MANIFEST"
cat > "$STATE_DIR/info" <<EOF
version=$VERSION
commit=$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo unknown)
source=$REPO
installed=$(date -Iseconds)
EOF
cp -f "$REPO/uninstall.sh" "$STATE_DIR/uninstall.sh" 2>/dev/null && chmod +x "$STATE_DIR/uninstall.sh" || true

# Let a running desktop see the entry and icon now (each tool is missing on some desktops).
for cmd in "update-desktop-database $APPS_DIR" "gtk-update-icon-cache -f -t $ICON_ROOT" \
           "kbuildsycoca6 --noincremental" "kbuildsycoca5 --noincremental"; do
  command -v "${cmd%% *}" >/dev/null 2>&1 && $cmd >/dev/null 2>&1 || true
done

if ((first_install)); then say "Collider $VERSION is installed."; else say "Collider is updated to $VERSION."; fi
echo "    Start it from your app menu, or run: collider"
if pgrep -x collider >/dev/null 2>&1; then
  echo "    Collider is open: close it and start it again to use the new version."
fi
case ":$PATH:" in *":$BIN_DIR:"*) ;; *) echo "    ($BIN_DIR is not on your PATH; the menu entry works anyway.)" ;; esac
command -v neutron >/dev/null 2>&1 || echo "    Neutron isn't set up yet: Collider shows Set up when it starts."
echo "    To update later: ./install.sh again. To remove it: ./uninstall.sh"
