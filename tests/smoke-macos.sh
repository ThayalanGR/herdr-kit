#!/bin/bash
set -euo pipefail

fail() { echo "smoke-macos: $*" >&2; exit 1; }

[[ $(uname -s) == Darwin ]] || fail "Run this on macOS."
[[ $# -le 1 ]] || fail "Usage: $0 [stock Herdr config directory]"
stock_source=${1:-"${HERDR_APP_HOME:-$HOME/.config/herdr-app}"}
stock=$(cd "$stock_source" && pwd -P) || fail "Cannot read stock Herdr configuration at $stock_source."
herdr_app=$(command -v herdr-app) || fail "Add herdr-app to PATH."
python=$(command -v python3) || fail "Install Python 3.9 or later."
herdr_app=$(cd "$(dirname "$herdr_app")" && pwd -P)/$(basename "$herdr_app")
python=$(cd "$(dirname "$python")" && pwd -P)/$(basename "$python")
"$python" -c 'import sys; sys.exit(sys.version_info < (3, 9))' || fail "Use Python 3.9 or later."
cd "$(dirname "$0")/.."

scratch=$(mktemp -d "${TMPDIR:-/tmp}/herdr-kit-smoke.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
test_home="$scratch/home"
app="$test_home/.config/herdr-app"
config="$test_home/.config/herdr-kit/config.json"
data="$test_home/.local/share/herdr-kit"
kit="$test_home/.local/bin/herdr-kit"
mkdir -p "$app/mods/menu" "$app/layouts" "$app/mods/sheet-tabs" "$(dirname "$config")" "$(dirname "$kit")" "$scratch/tmp"
ln -s "$herdr_app" "$(dirname "$kit")/herdr-app"

# Enable both renderers without access to provider accounts.
for tool in claude codex jq; do
  ln -s /usr/bin/false "$(dirname "$kit")/$tool"
done
stock_assets=(layouts/main.json mods/menu/main.js mods/sheet-tabs/{sidebar.js,foot-left.svg,foot-right.svg})
for asset in "${stock_assets[@]}"; do
  [[ -f "$stock/$asset" ]] || fail "Missing stock asset $asset in $stock."
  mkdir -p "$scratch/stock/$(dirname "$asset")"
  cp "$stock/$asset" "$scratch/stock/$asset"
  cp "$scratch/stock/$asset" "$app/$asset"
done
printf '%s\n' '{"global":{"cmd-t":"tab.new"}}' > "$app/keys.json"
printf '%s\n' '{"zoom":1}' > "$app/settings.json"
printf '%s\n' '{"apple_suggestions":false,"claude_usage":true,"codex_usage":true,"hybrid":false,"bridge":false,"tab_titles":false,"relight":false,"updates":false}' > "$config"
cp "$config" "$scratch/config.json"

isolated() {
  env -i HOME="$test_home" HERDR_APP_HOME="$app" TMPDIR="$scratch/tmp" \
    PATH="$test_home/.local/bin:$(dirname "$python"):/usr/bin:/bin:/usr/sbin:/sbin" "$@"
}

echo "Checking the isolated install plan"
isolated "$python" ./herdr-kit plan
[[ ! -e "$kit" && ! -e "$data/state.json" && ! -e "$app/layouts/herdr-kit.json" ]] ||
  fail "Plan wrote managed files."

echo "Installing and checking idempotence"
isolated ./install.command
[[ -x "$kit" && -s "$app/mods/notes/main.js" ]] || fail "Install did not deploy Notes and the CLI."
[[ -s "$app/mods/kit-settings/mod.json" ]] || fail "Install did not deploy Kit Settings."
[[ -s "$app/mods/usage-bar/popup.js" ]] || fail "Missing shared popup helper."
cp "$data/state.json" "$scratch/installed.json"
isolated "$kit" doctor | grep 'Compatibility OK'
printf '%s\n' '// simulate an upstream tab change' > "$app/mods/sheet-tabs/main.js"
isolated "$kit" doctor 2>&1 | grep 'sheet-tabs/main.js'
rm "$app/mods/sheet-tabs/main.js"
reinstall=$(isolated "$kit" install)
[[ "$reinstall" == *"Already current."* ]] || fail "$reinstall"
cmp "$data/state.json" "$scratch/installed.json"

note="$test_home/.local/share/herdr-notes/notes/kitsmoke.md"
isolated "$test_home/.local/bin/herdr-notes" save \
  '{"id":"kitsmoke","title":"Smoke fixture","body":"Keep this note","tags":"","folder":"","archived":false,"trashed":0,"pinned":false,"revision":null}' > /dev/null
cp "$note" "$scratch/note.md"

echo "Changing Notes and rolling back"
isolated "$kit" panel apply '{"notes":false}' > "$scratch/applied.json"
[[ ! -e "$app/mods/notes/main.js" ]] || fail "Disabling Notes left its mod installed."
isolated "$kit" rollback
[[ -s "$app/mods/notes/main.js" && -f "$data/paused" ]] || fail "Rollback did not restore Notes and pause updates."
cmp "$data/state.json" "$scratch/installed.json"
isolated "$kit" panel status > "$scratch/rolled-back.json"

echo "Uninstalling and verifying cleanup"
isolated "$kit" uninstall
cmp "$note" "$scratch/note.md"
for asset in "${stock_assets[@]}"; do
  cmp "$app/$asset" "$scratch/stock/$asset"
done
isolated "$python" - "$scratch" <<'PY'
import json
from pathlib import Path
import sys

home = Path.home()
app = home / ".config/herdr-app"
data = home / ".local/share/herdr-kit"
scratch = Path(sys.argv[1])
installed = json.loads((scratch / "installed.json").read_text())
applied = json.loads((scratch / "applied.json").read_text())
rolled_back = json.loads((scratch / "rolled-back.json").read_text())

if applied["config"]["notes"] or applied["enabled"]["notes"]:
    sys.exit("Panel apply did not disable Notes.")
if not (rolled_back["config"]["notes"] and rolled_back["enabled"]["notes"] and rolled_back["paused"]):
    sys.exit("Panel status did not report the restored Notes settings and paused updates.")

for filename in installed["files"]:
    if Path(filename).exists():
        sys.exit(f"Uninstall left a managed file: {Path(filename).relative_to(home)}")
for filename in ("state.json", "previous.json"):
    if (data / filename).exists():
        sys.exit(f"Uninstall left {filename}.")
for filename, expected in {
    "keys.json": {"global": {"cmd-t": "tab.new"}},
    "settings.json": {"zoom": 1},
}.items():
    if json.loads((app / filename).read_text()) != expected:
        sys.exit(f"Uninstall changed existing {filename} entries.")
if json.loads((home / ".config/herdr-kit/config.json").read_text()) != json.loads((scratch / "config.json").read_text()):
    sys.exit("Rollback did not restore Kit configuration or uninstall did not preserve it.")
if (home / "Library/LaunchAgents").exists():
    sys.exit("The smoke test created a LaunchAgent.")
PY
echo "macOS smoke test passed."
