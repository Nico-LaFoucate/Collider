#!/usr/bin/env bash
# uninstall.sh: remove the Collider that install.sh installed, and put back what it replaced (an earlier
# collider.desktop or ~/.local/bin/collider, and Neutron's own "Neutron Collider" menu entry).
#
#   ./uninstall.sh            remove it; your settings stay
#   ./uninstall.sh --purge    also delete Collider's settings (~/.config/collider)
#   ./uninstall.sh --help
#
# Only the files install.sh recorded are removed. Neutron, its runtime, your prefixes and the Adobe apps in
# them are not touched (remove Neutron with `neutron uninstall`). install.sh keeps a copy of this script in
# ~/.local/share/collider-source/, so it works after the checkout is gone too.

set -euo pipefail

DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
APPS_DIR="$DATA_HOME/applications"
ICON_ROOT="$DATA_HOME/icons/hicolor"
STATE_DIR="$DATA_HOME/collider-source"
BACKUP_DIR="$STATE_DIR/backup"
MANIFEST="$STATE_DIR/installed-files"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/collider"

PURGE=0
for arg in "$@"; do
  case "$arg" in
    --purge) PURGE=1 ;;
    -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "uninstall.sh: unknown option: $arg (see --help)" >&2; exit 2 ;;
  esac
done

say() { printf '\033[1;35m==>\033[0m %s\n' "$*"; }

if [[ ! -f "$MANIFEST" ]]; then
  echo "Collider isn't installed by install.sh here (no $MANIFEST). Nothing to remove."
  exit 0
fi

if pgrep -x collider >/dev/null 2>&1; then
  echo "Collider is open. Close it first, then run this again." >&2
  exit 1
fi

say "Removing Collider"
while IFS= read -r f; do
  # Only files in the places install.sh writes to, whatever the list says.
  case "$f" in
    "$HOME/.local/bin/collider"|"$APPS_DIR/collider.desktop"|"$ICON_ROOT/"*/apps/collider.png) rm -f -- "$f" ;;
    "") ;;
    *) echo "  skipped $f (not a file install.sh writes)" ;;
  esac
done < "$MANIFEST"

# Put back what the install replaced or hid.
[[ -f "$BACKUP_DIR/collider.desktop" ]] && mv -f "$BACKUP_DIR/collider.desktop" "$APPS_DIR/collider.desktop" \
  && echo "  restored your earlier collider.desktop"
[[ -f "$BACKUP_DIR/collider.bin" ]] && mv -f "$BACKUP_DIR/collider.bin" "$HOME/.local/bin/collider" \
  && echo "  restored your earlier ~/.local/bin/collider"
[[ -f "$BACKUP_DIR/neutron-collider.desktop" ]] && mv -f "$BACKUP_DIR/neutron-collider.desktop" "$APPS_DIR/neutron-collider.desktop" \
  && echo "  restored Neutron's Collider menu entry"

rm -rf -- "$STATE_DIR"

if ((PURGE)) && [[ -d "$CONFIG_DIR" ]]; then
  rm -rf -- "$CONFIG_DIR"
  echo "  deleted the settings in $CONFIG_DIR"
fi

for cmd in "update-desktop-database $APPS_DIR" "gtk-update-icon-cache -f -t $ICON_ROOT" \
           "kbuildsycoca6 --noincremental" "kbuildsycoca5 --noincremental"; do
  command -v "${cmd%% *}" >/dev/null 2>&1 && $cmd >/dev/null 2>&1 || true
done

say "Collider is removed."
((PURGE)) || echo "    Your settings are kept in $CONFIG_DIR (./uninstall.sh --purge deletes them)."
echo "    Neutron and your prefixes are untouched."
