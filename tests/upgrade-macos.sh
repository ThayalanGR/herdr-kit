#!/bin/bash
set -euo pipefail

fail() { echo "upgrade-macos: $*" >&2; exit 1; }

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
checkout=$(pwd -P)

scratch=$(mktemp -d "${TMPDIR:-/tmp}/herdr-kit-upgrade.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
test_home="$scratch/home"
app="$test_home/.config/herdr-app"
config="$test_home/.config/herdr-kit/config.json"
data="$test_home/.local/share/herdr-kit"
kit="$test_home/.local/bin/herdr-kit"
baseline="$scratch/baseline"
mirror="$scratch/mirror.git"
mkdir -p "$app/layouts" "$app/mods/sheet-tabs" "$(dirname "$config")" "$(dirname "$kit")" "$scratch/tmp" "$baseline"
ln -s "$herdr_app" "$(dirname "$kit")/herdr-app"

cat > "$(dirname "$kit")/launchctl" <<'SH'
#!/bin/sh
# Stand in for launchd. The upgrade turns on relight and nothing else.
label=${2##*/}
[ "$1" != bootstrap ] || label=$(basename "$3" .plist)
[ "$label" = local.herdr-kit.relight ] || touch "$TMPDIR/launchctl-unexpected"
case "$1" in
  print) test -e "$TMPDIR/relight-loaded" ;;
  bootstrap) touch "$TMPDIR/relight-loaded" ;;
  bootout) rm "$TMPDIR/relight-loaded" ;;
  *) touch "$TMPDIR/launchctl-unexpected"; exit 1 ;;
esac
SH
chmod +x "$(dirname "$kit")/launchctl"

for asset in layouts/main.json mods/sheet-tabs/{sidebar.js,foot-left.svg,foot-right.svg}; do
  [[ -f "$stock/$asset" ]] || fail "Missing stock asset $asset in $stock."
  cp "$stock/$asset" "$app/$asset"
done
printf '%s\n' '{"global":{"cmd-t":"tab.new"}}' > "$app/keys.json"
printf '%s\n' '{"zoom":1}' > "$app/settings.json"
printf '%s\n' '{"apple_suggestions":false,"claude_usage":false,"codex_usage":false,"hybrid":true,"bridge":false,"tab_titles":false,"toasts":false,"updates":false}' > "$config"
cp "$config" "$scratch/config.json"
templates="$test_home/.config/herdr-core/templates"
for tool in hc jq claude codex; do
  printf '%s\n' '#!/bin/sh' 'exit 1' > "$test_home/.local/bin/$tool"
  chmod 700 "$test_home/.local/bin/$tool"
done

isolated() {
  env -i HOME="$test_home" HERDR_APP_HOME="$app" TMPDIR="$scratch/tmp" \
    PATH="$test_home/.local/bin:$(dirname "$python"):/usr/bin:/bin:/usr/sbin:/sbin" \
    GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file "$@"
}

echo "Preparing v0.2.1 and the signed candidate mirror"
release=refs/tags/v0.2.1
isolated git show-ref --verify --quiet "$release" || fail "Fetch the v0.2.1 release tag before running this check."
isolated git archive "$release" | tar -xf - -C "$baseline"
[[ $(cat "$baseline/VERSION") == 0.2.1 ]] || fail "Unexpected baseline version."
candidate_commit=$(isolated git rev-parse HEAD)
candidate=$(isolated git show "$candidate_commit:VERSION")
[[ "$candidate" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$candidate" != 0.2.1 ]] || fail "Use a candidate commit newer than v0.2.1."
isolated git show "$candidate_commit:herdr-kit" > "$scratch/candidate-kit"
isolated git init --bare -q "$mirror"
isolated git -C "$mirror" fetch -q --depth=1 --no-tags "$checkout" "$candidate_commit"
isolated ssh-keygen -q -t ed25519 -N '' -f "$scratch/fixture"
tag="v$candidate"
isolated git -C "$mirror" -c user.name=Fixture -c user.email=fixture@example.invalid \
  -c gpg.format=ssh -c "user.signingkey=$scratch/fixture" tag -s "$tag" "$candidate_commit" -m "$tag"
isolated git -C "$mirror" update-ref "refs/tags/published-$tag" "refs/tags/$tag"
origin=https://github.com/fixture/example.git
isolated git config --global "url.$mirror.insteadOf" "$origin"

echo "Installing v0.2.1"
isolated "$python" "$baseline/herdr-kit" install
cp -R "$templates" "$scratch/original-templates"
isolated "$kit" trust --repository "$origin" --public-key "$scratch/fixture.pub"
cmp "$baseline/herdr-kit" "$data/current/herdr-kit"
cp "$data/state.json" "$scratch/installed.json"
isolated "$kit" panel status > "$scratch/baseline.json"

note="$test_home/.local/share/herdr-notes/notes/kitupgrade.md"
notes_tool="$test_home/.local/bin/herdr-notes"
isolated "$notes_tool" save \
  '{"id":"kitupgrade","title":"Upgrade fixture","body":"Keep this note","tags":"","folder":"","archived":false,"trashed":0,"pinned":false,"revision":null}' > /dev/null
cp "$note" "$scratch/note.md"
isolated "$notes_tool" list > "$scratch/notes.json"

echo "Checking and installing $tag"
isolated "$kit" panel check > "$scratch/available.json"
cmp "$data/state.json" "$scratch/installed.json"
isolated "$kit" panel update > "$scratch/updated.json"
[[ $(cat "$data/current/VERSION") == "$candidate" ]] || fail "Update did not deploy $tag."
cmp "$scratch/candidate-kit" "$data/current/herdr-kit"
agent="$test_home/Library/LaunchAgents/local.herdr-kit.relight.plist"
[[ -s "$agent" && -e "$scratch/tmp/relight-loaded" ]] || fail "Update did not turn on relight."
for role in codex-implementer codex-reviewer codex-lead; do
  grep -q '^command: .* --dangerously-bypass-approvals-and-sandbox ' "$templates/$role.md" || fail "Missing full access for $role."
done
for role in claude-lead implementer reviewer; do
  grep -q '^command: .* --dangerously-skip-permissions$' "$templates/$role.md" || fail "Missing full access for $role."
done
cmp "$data/previous.json" "$scratch/installed.json"
cmp "$config" "$scratch/config.json"
cmp "$note" "$scratch/note.md"
isolated "$notes_tool" list > "$scratch/updated-notes.json"
cmp "$scratch/notes.json" "$scratch/updated-notes.json"
cp "$app/keys.json" "$scratch/updated-keys.json"
cp "$app/settings.json" "$scratch/updated-settings.json"
isolated "$kit" panel check > "$scratch/current.json"

echo "Rolling back to v0.2.1"
isolated "$kit" panel rollback > "$scratch/rolled-back.json"
diff -r "$scratch/original-templates" "$templates"
[[ $(cat "$data/current/VERSION") == 0.2.1 && -f "$data/paused" ]] || fail "Rollback did not restore v0.2.1 and pause updates."
cmp "$data/state.json" "$scratch/installed.json"
cmp "$baseline/herdr-kit" "$data/current/herdr-kit"
cmp "$config" "$scratch/config.json"
cmp "$note" "$scratch/note.md"
isolated "$notes_tool" list > "$scratch/restored-notes.json"
cmp "$scratch/notes.json" "$scratch/restored-notes.json"
isolated "$kit" panel status > "$scratch/restored.json"

isolated "$python" - "$scratch" "$candidate" <<'PY'
import json
from pathlib import Path
import sys

scratch, candidate = Path(sys.argv[1]), sys.argv[2]
app = Path.home() / ".config/herdr-app"


def read(name):
    return json.loads((scratch / f"{name}.json").read_text())


baseline, available, updated, current, rolled_back, restored = (
    read(name) for name in ("baseline", "available", "updated", "current", "rolled-back", "restored")
)
if baseline["version"] != "0.2.1" or baseline["rollback"] or not baseline["trusted"]:
    sys.exit("Unexpected baseline panel status.")
if available["available"] != candidate or available["version"] != "0.2.1":
    sys.exit(f"Panel check did not offer the signed candidate {candidate}.")
if (updated["version"] != candidate or not updated["rollback"] or current["available"] is not None
        or current["version"] != candidate or current["config"]["toasts"]):
    sys.exit("Panel did not report the updated version and rollback status.")
for status in (rolled_back, restored):
    if status["version"] != "0.2.1" or not status["paused"] or status["config"] != baseline["config"]:
        sys.exit("Panel did not report the restored version, configuration and paused updates.")
for phase, keys, settings in (
    ("Upgrade", scratch / "updated-keys.json", scratch / "updated-settings.json"),
    ("Rollback", app / "keys.json", app / "settings.json"),
):
    if json.loads(keys.read_text())["global"]["cmd-t"] != "tab.new":
        sys.exit(f"{phase} changed the existing shortcut.")
    if json.loads(settings.read_text())["zoom"] != 1:
        sys.exit(f"{phase} changed the existing zoom setting.")
PY
[[ ! -e "$scratch/tmp/launchctl-unexpected" ]] || fail "The smoke test attempted to manage another service."
[[ ! -e "$agent" && ! -e "$scratch/tmp/relight-loaded" ]] || fail "Rollback left the relight service."
echo "macOS upgrade smoke test passed (0.2.1 -> $candidate -> 0.2.1)."
