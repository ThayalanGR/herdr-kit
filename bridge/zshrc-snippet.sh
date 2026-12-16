# herdr-hc-bridge: in a Herdr app terminal, point agentctl at the bridge
# (herdr's protocol over herdr-core). Values already set (by the bridge, for
# the worker terminals it opens) win. No bridge socket -> nothing changes.
if [ -n "$HC_TERMINAL_ID" ] && [ -S "$HOME/.config/herdr/sessions/hc/herdr.sock" ]; then
  export HERDR_SOCKET_PATH="${HERDR_SOCKET_PATH:-$HOME/.config/herdr/sessions/hc/herdr.sock}"
  export HERDR_PANE_ID="${HERDR_PANE_ID:-hc:$HC_TERMINAL_ID}"
  if [ -z "$HERDR_WORKSPACE_ID" ]; then
    _hcb_ws=$(hc get "$HC_TERMINAL_ID" --json 2>/dev/null | sed -n 's/.*"herdr\.space":"\([^"]*\)".*/\1/p')
    [ -n "$_hcb_ws" ] && export HERDR_WORKSPACE_ID="$_hcb_ws"
    unset _hcb_ws
  fi
fi
