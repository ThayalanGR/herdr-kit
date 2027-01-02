# Developing Herdr Kit across Macs

Either Mac can be the development machine. Share code and review notes through Git. Keep each Mac's Herdr sessions, Notes, CLI sign-ins, permission choices and signing material local.

## Pick up work

1. In Herdr, find the space by the checkout's absolute folder. Check `pwd -P` and `git status -sb`. A tab title alone can point to a different project.
2. Fetch with `git fetch origin --tags`. On a clean `main`, run `git merge --ff-only origin/main`. Stop on divergence. Continue the relevant feature branch or create one from current main. Preserve local changes.
3. Use separate tabs for development, testing and the optional [website preview](../CONTRIBUTING.md#preview-the-site). Reuse existing tabs.

## Live reload

Start from an installed release on macOS. Save open notes first. Use a trusted checkout since local changes run with your account's permissions.

```sh
./herdr-kit dev start
herdr-kit dev status
```

Edit enabled mods, their helpers, the managed Hybrid skill or `layout.json` in the checkout. The macOS watcher runs at login and on changes. Herdr reloads changed files. Reopen an existing popup if it still shows the old view. Use `herdr-kit dev sync` to retry a missed save or see validation errors. Watcher errors go to `~/.local/share/herdr-kit/local.herdr-kit.dev.log`.

Kit Settings stays read-only and scheduled updates defer while developing. Run `herdr-kit dev stop` to restore the installed files before switching checkouts, changing features or updating. Your checkout, notes and previous rollback remain in place. Restart from the checkout after changing the watcher itself. Test installer, bridge, template and service changes in isolation.

## Check the three launch paths

| Entry point | Where to look | What to verify |
| --- | --- | --- |
| Interactive zsh | `whence -w codex claude` and `~/.zshrc` | Open a fresh tab after changing aliases or functions. |
| Herdr agent menu | `~/.config/herdr-app/programs.json` | The menu uses each agent's `run` array and does not expand aliases. Check for `programs.error` after edits. |
| Hybrid worker | `hc templates` and `~/.config/herdr-core/templates/` | A template can invoke the CLI binary directly. Verify its permissions independently. |

Keep Codex in the launching terminal with `codex --no-daemon`. For a menu override the corresponding array is `["codex", "--no-daemon"]`. Back up existing settings privately and merge only the intended fields. Check the effective policy with `/permissions` after resuming Codex. A new process can resume a conversation with different permissions than expected. Keep workstation-specific overrides out of shared templates.

## Verify connectivity before delegating

Run these read-only checks in the parent Herdr shell and again inside an agent tool shell. Inspect output locally since it can contain project names and paths.

```sh
hc templates
herdr-app status
herdr-app ls
if [ -n "${HC_TERMINAL_ID:-}" ]; then
  hc get "$HC_TERMINAL_ID"
else
  echo "Missing Herdr terminal identity"
fi
```

Check the live address, space, tab, focus and layout errors. If only the tool shell reports a socket or start-lock permission error, review its effective permissions. A permission error alone is no reason to delete locks or restart Core.

### If the tool shell lost the terminal ID

Some shell environment policies filter `HC_TERMINAL_ID`. Never copy an ID from the focused tab or another session. For a direct Codex launch on macOS, the following zsh check matches both the foreground Codex PID and its terminal leader against live Core records. It requires working Core access and jq. Run it in the same tool call as the dependent command. Stop if the process tree differs or no unique match exists.

```zsh
kit_terminal_id() {
  local pid=$PPID leader ids id match=""
  [[ "$(ps -p "$pid" -o comm= | sed 's|.*/||')" == codex ]] || return 1
  leader=$(ps -p "$pid" -o ppid= | tr -d ' ') || return 1
  [[ "$leader" == <-> ]] || return 1
  ids=$(hc ls | jq -er '.terminals[] | select(.state == "live") |
    .address | select(test("^t[0-9a-z]+$"))') || return 1
  for id in ${(f)ids}; do
    if hc get "$id" | jq -e --arg id "$id" --argjson p "$pid" --argjson l "$leader" '
      .state == "live" and .address == $id and
      .foreground.pid == $p and .pid == $l' >/dev/null; then
      [[ -z "$match" ]] || return 1
      match=$id
    fi
  done
  [[ -n "$match" && "${HC_TERMINAL_ID:-$match}" == "$match" ]] || return 1
  export HC_TERMINAL_ID="$match"
}
kit_terminal_id && hc get "$HC_TERMINAL_ID"
```

## Verify a handoff

For independent tabs use the [interactive sibling launcher](../skills/hybrid/SKILL.md#interactive-sibling-handoffs). It checks `programs.json` for the selected provider. The supported interactive arguments are `claude --dangerously-skip-permissions` and `codex --no-daemon --dangerously-bypass-approvals-and-sandbox`. Missing overrides use these defaults. Other menu commands stop the launch for review. `hc-visible --handoff --resume` uses the same command and startup checks, and keeps the current terminal as parent. Both refuse a conversation that any Claude or Codex process still has open. The launcher leaves shell startup files untouched. Local overrides to managed skills are preserved.

Check fresh included usage for both providers and all applicable session and weekly windows. Skip live tests if headroom is unknown, stale or low. Use one small synthetic task and follow the [Hybrid workflow](../skills/hybrid/SKILL.md).

- Record the original focus and child address. Verify parentage, then check the launcher's delivery result. A visible tab can still be waiting for folder trust.
- Leave startup decisions to the operator. After approval, check the same child's turn and screen. Only if the task was never delivered and the child is idle, send it once with `hc send --if idle`. Avoid a second launch.
- Verify the report, result file, timestamped note and restored focus. Collect only an owned, finished worker with `hc-sweep --collect`. If the pane closed before Core marked the terminal finished, inspect the same record, ownership and pane absence before retrying guarded collection. Preserve handoffs.

### When a worker cannot reach Core

The parent can read a child's completed turn even if the child's sandbox blocks
`hc send`. The launcher includes a fallback instruction for workers and prints
the child's address after delivery. This is a pull by the parent, so a fallback
does not trigger a message notification.

1. Use `hc wait tNN` for the recorded child. Check `hc get tNN` for ownership,
   delivery and a completed turn. A wait can also return early on a message.
2. Inspect the assigned report and notes. If necessary, read `hc read tNN --lines 20`
   locally for the final HC-REPORT summary. A marker in an echoed prompt or
   an older turn is insufficient. Keep private terminal text out of reports.
3. Verify the work and save the evidence before normal guarded collection.
   If a required artifact is missing or the turn is unclear, retain the child.

This fallback assumes the parent has Core access. It grants the child no new
socket or directory access. Direct `hc run` calls outside `hc-visible` need
their own reporting instructions.

## Preview, test and ship

Use live reload for local testing. Keep VERSION unchanged until an explicit release request. Approval of a fix alone does not authorize a release.

Run [macOS validation](validation.md) on the candidate revision. Record the commit, test results and outstanding manual checks for the next Mac. Merge a tested PR to share source. Only an explicitly approved [signed release](operations.md#maintainer-release-checklist) should reach update subscribers. The designated Mac signs the v0.5.0 bridge once. Dispatch the verified workflow on main for this and later releases and verify the matching publication marker. Opted-in installations check at login and daily.
