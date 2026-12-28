#!/bin/bash
# Lose real terminals in a disposable Herdr Core and reopen stand-in agents. No provider is contacted.
set -euo pipefail
fail() { echo "relight-macos: $*" >&2; exit 1; }
[[ $(uname -s) == Darwin ]] || fail "Run this on macOS."
hc=$(command -v hc) || fail "Add hc to PATH."
jq=$(command -v jq) || fail "Install jq."
python=$(python3 -c 'import sys; print(sys.executable)')
relight=$(cd "$(dirname "$0")/.." && pwd -P)/bin/hc-relight
home=$(cd "$(mktemp -d /tmp/kr.XXXXXX)" && pwd -P) # Socket paths must stay short.
isolated() {
  env -i HOME="$home" SHELL=/bin/zsh TERM=xterm-256color LANG=en_US.UTF-8 HERDR_KIT_RELIGHT_WAIT=15 \
    PATH="$home/.local/bin:$(dirname "$python"):/usr/bin:/bin:/usr/sbin:/sbin" "$@"
}
trap 'isolated hc server stop >/dev/null 2>&1 || true; sleep 0.3; rm -rf -- "$home"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir -p "$home"/{.local/bin,.local/share/herdr-kit,.claude/{sessions,projects/p},.codex/{thread-writer-locks,sessions/2026/12/17},work}
ln -s "$hc" "$home/.local/bin/hc"
: > "$home/.zshrc"
claude_id=ab123456-1234-5678-abcd-123456789abc
codex_id=01a28257-3dda-7670-a618-408b86fabbc1
touch "$home/.claude/projects/p/$claude_id.jsonl" "$home/.codex/sessions/2026/12/17/rollout-x-$codex_id.jsonl"
cat > "$home/.local/bin/claude" <<PY
#!$python
import json, os, subprocess, sys, time
from pathlib import Path
home, name = Path.home(), Path(sys.argv[0]).name
if name == "claude":
    when = subprocess.run(["ps", "-o", "lstart=", "-p", str(os.getpid())], capture_output=True, text=True,
                          env={"TZ": "UTC", "LC_ALL": "C", "PATH": "/bin"}).stdout.strip()
    (home / f".claude/sessions/{os.getpid()}.json").write_text(
        json.dumps(dict(sessionId="$claude_id", cwd=os.getcwd(), procStart=when)))
else:
    lock = (home / ".codex/thread-writer-locks/$codex_id.lock").open("a")
app = "claude-code" if name == "claude" else "codex"
print(f"\033]7501;state=idle:app={app}\033\\\\", end="", flush=True)
time.sleep(300)
PY
cp "$home/.local/bin/claude" "$home/.local/bin/codex"
chmod 700 "$home/.local/bin/"{claude,codex}

store="$home/.local/share/herdr-kit/relight.json"
until_ok() { # Description, then a command to retry for ten seconds.
  local what=$1 i; shift
  for i in {1..50}; do if "$@" >/dev/null 2>&1; then return; fi; sleep 0.2; done
  fail "Timed out: $what"
}
running() { isolated hc get "$1" | "$jq" -e --arg app "$2" '.status.app==$app'; }
lost() { isolated hc get "$1" | "$jq" -e --argjson pid "$2" '.pid!=$pid'; }
restored() { isolated hc get "$1" | "$jq" -e --argjson pid "$2" '.state=="live" and .pid!=null and .pid!=$pid and .status==null and .foreground.pid==.pid'; }

echo "Recording without a running Core"
isolated "$relight" record
[[ ! -e "$home/.local/state/herdr-core" && ! -e "$store" ]] || fail "Recording started a stopped Core."

echo "Recording a direct agent and one started from a shell"
isolated hc run --bg --keep --cwd "$home/work" "$home/.local/bin/claude" --dangerously-skip-permissions >/dev/null
isolated hc run --bg --keep --cwd "$home/work" >/dev/null
until_ok "shell start" bash -c "sleep 1"
isolated hc send t2 'codex --no-daemon' >/dev/null
until_ok "agents start" running t1 claude-code
until_ok "agents start" running t2 codex
isolated "$relight" record
[[ $("$jq" -r '[.t1.session,.t1.full,.t2.session,.t2.full]|@csv' "$store") == "\"$claude_id\",true,\"$codex_id\",false" ]] ||
  fail "Unexpected recording: $(cat "$store")"
one=$(isolated hc get t1 | "$jq" .pid)
two=$(isolated hc get t2 | "$jq" .pid)

echo "Losing the terminals"
holder=$(isolated hc server status | "$jq" -er '.holder.pid // .holders[0].pid')
[[ $(ps -o command= -p "$holder") == *"$home"* ]] || fail "Refusing to stop an unrelated process."
kill -KILL "$holder"
until_ok "Core notices the loss of t1" lost t1 "$one"
until_ok "Core notices the loss of t2" lost t2 "$two"
isolated "$relight" record # Core may still be restoring them.
isolated "$relight" status | grep -c Ready | grep -qx 2 || fail "Did not wait for Core to restore the tabs."
until_ok "Core restores t1" restored t1 "$one"
until_ok "Core restores t2" restored t2 "$two"
isolated "$relight" record

echo "Reopening over a half-typed command"
isolated hc send t2 'echo "unfinished' >/dev/null
isolated "$relight" status
isolated "$relight" open
running t1 claude-code >/dev/null && running t2 codex >/dev/null || fail "Agents did not return."
[[ $(isolated hc get t1 | "$jq" -r '.foreground.argv[-3:]|join(" ")') == "--dangerously-skip-permissions --resume $claude_id" ]] ||
  fail "Claude lost its access or conversation."
isolated hc get t2 | "$jq" -e '.foreground.argv|any(startswith("--dangerously"))|not' >/dev/null || fail "Raised Codex access."
[[ $(isolated "$relight" open) == "Nothing to reopen."* ]] || fail "A second run reopened a tab."
echo "Relight macOS test passed."
