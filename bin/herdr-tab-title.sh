#!/bin/sh
export PATH="$HOME/.local/bin:$HOME/.volta/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
umask 077
# Label the tab (and its space, while it has a single tab) with the Claude session title.
# Works in the herdr TUI ($HERDR_TAB_ID) and the official Herdr app on herdr-core ($HC_TERMINAL_ID).
[ -n "$HERDR_TAB_ID" ] || [ -n "$HC_TERMINAL_ID" ] || exit 0
H=${HERDR_BIN_PATH:-herdr}
JQ="$(command -v jq)"
t=$("$JQ" -r '.transcript_path // empty')
[ -f "$t" ] || exit 0
# /rename (custom-title) wins over the auto-generated ai-title.
title=$(grep -h '"type":"custom-title"' "$t" | tail -1 | "$JQ" -r '.customTitle // empty')
[ -n "$title" ] || title=$(grep -h '"type":"ai-title"' "$t" | tail -1 | "$JQ" -r '.aiTitle // empty')
[ -n "$title" ] || exit 0
if [ -z "$HERDR_TAB_ID" ]; then
  HC=${HC_BIN:-$(command -v hc)}; APP=$(command -v herdr-app)
  labels=$("$HC" get "$HC_TERMINAL_ID" --json 2>/dev/null | "$JQ" -c '.labels // {}')
  tab=$(printf '%s' "$labels" | "$JQ" -r '.["herdr.tab"] // empty')
  space=$(printf '%s' "$labels" | "$JQ" -r '.["herdr.space"] // empty')
  [ -n "$tab" ] || exit 0
  ls=$("$APP" ls 2>/dev/null) || exit 0
  cur=$(printf '%s' "$ls" | "$JQ" -r --arg t "$tab" '.spaces[].tabs[] | select(.id==$t) | .name')
  [ "$cur" = "$title" ] || "$APP" do tab.rename --id "$tab" --name "$title" >/dev/null 2>&1
  sp=$(printf '%s' "$ls" | "$JQ" -c --arg s "$space" '.spaces[] | select(.id==$s)')
  if [ "$(printf '%s' "$sp" | "$JQ" -r '.tabs | length')" = 1 ] &&
     [ "$(printf '%s' "$sp" | "$JQ" -r '.name')" != "$title" ]; then
    "$APP" do space.rename --id "$space" --name "$title" >/dev/null 2>&1
  fi
  exit 0
fi
tab=$("$H" tab get "$HERDR_TAB_ID" 2>/dev/null | "$JQ" -r '.result.tab.label')
[ "$tab" = "$title" ] || "$H" tab rename "$HERDR_TAB_ID" "$title" >/dev/null 2>&1
ws=$("$H" workspace get "$HERDR_WORKSPACE_ID" 2>/dev/null)
if [ "$(printf '%s' "$ws" | "$JQ" -r '.result.workspace.tab_count')" = 1 ] &&
   [ "$(printf '%s' "$ws" | "$JQ" -r '.result.workspace.label')" != "$title" ]; then
  "$H" workspace rename "$HERDR_WORKSPACE_ID" "$title" >/dev/null 2>&1
fi
exit 0
