#!/usr/bin/env python3
"""herdr-hc-bridge: herdr's socket protocol (22) on top of herdr-core + the Herdr app.

agentctl talks to herdr over a Unix socket, one JSON request per connection. This daemon answers the
same requests by driving `hc connect` (herdr-core's JSON-RPC API) and
`herdr-app do` (the window), so workers land in the Herdr app:

    herdr workspace  <->  app space        (ids are the app's: sp...)
    herdr tab        <->  app tab          (tb...)
    herdr pane       <->  hc terminal      ("hc:t17")
    agent status     <->  hc status word   (error -> blocked)

Metadata (tokens, titles, agent sessions) and agent names live in the
bridge's own state file. Methods it cannot honour fail with code
"unsupported", never a silent success. Python 3.9 stdlib only.
"""
from __future__ import annotations

import argparse
import json
import os
import queue
import re
import shlex
import shutil
import socket
import socketserver
import subprocess
import sys
import threading
import time
from pathlib import Path

PROTOCOL = 22
VERSION = "0.9.5+hc-bridge"
SHELLS = frozenset({"zsh", "bash", "sh", "fish", "dash", "ksh"})
AGENT_APPS = {"claude-code": "claude", "claude": "claude", "opencode": "opencode", "codex": "codex"}
AGENT_CMDS = {"claude": "claude", "opencode": "opencode", "codex": "codex"}
HC_TO_HERDR = {"idle": "idle", "working": "working", "blocked": "blocked", "done": "done",
               "error": "blocked"}   # an errored agent needs a person, like a dialog
SETTLED = ("idle", "done", "blocked")
RANK = {"blocked": 4, "working": 3, "done": 2, "idle": 1}
# Claude Code's own session marks: a process carrying them makes nested
# claude launches write no transcript (same list as agentctl.herdr.worker_env).
SCRUB = ("CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ID",
         "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN",
         "FLOWSTATE_WORKER", "FACTORY_COCKPIT")
# Typed into a new terminal by the app's own wrapper: cd, name the pane, then
# the user's login shell with the requested env on top.
WRAPPER = ('cd "$1" 2>/dev/null; shift; export HERDR_PANE_ID="hc:$HC_TERMINAL_ID"; '
           'exec /usr/bin/env "$@" "${SHELL:-/bin/zsh}" -l')


class HerdrErr(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(f"{code}: {message}")
        self.code, self.message = code, message


def unsupported(method: str, why: str = "") -> HerdrErr:
    return HerdrErr("unsupported", f"herdr-hc-bridge does not implement {method}"
                    + (f": {why}" if why else ""))


# --------------------------------------------------------------- backend

def _clean_env() -> dict:
    """No HC_* (hc would treat the bridge as a terminal's child), no Claude
    session marks (they would leak into nothing, but keep it boring)."""
    return {k: v for k, v in os.environ.items()
            if not k.startswith(("HC_", "CLAUDE_CODE_SSE_", "CLAUDE_CODE_MCP_")) and k not in SCRUB}


def _which(name: str) -> str:
    return shutil.which(name) or str(Path.home() / ".local" / "bin" / name)


class Watch:
    """`hc connect` + events.subscribe for one terminal; every line it gets
    lands on ``q``. Consumers only use it as a wake-up and re-read state."""

    def __init__(self, hc: str, env: dict, addr: str, q: queue.Queue):
        self.q = q
        self.p = subprocess.Popen([hc, "connect"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, text=True, env=env)
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": 1, "method": "events.subscribe",
                                       "params": {"terminal": addr}}) + "\n")
        self.p.stdin.flush()
        threading.Thread(target=self._pump, daemon=True).start()

    def _pump(self):
        try:
            for line in self.p.stdout:
                self.q.put(line)
        except (OSError, ValueError):
            pass
        self.q.put(None)

    def close(self):
        try:
            self.p.kill()
            self.p.wait(timeout=2)
        except Exception:
            pass


class Backend:
    """Everything that touches hc, the app or the process table."""

    def __init__(self, hc: str | None = None, app: str | None = None):
        self.hc_bin = hc or _which("hc")
        self.app_bin = app or _which("herdr-app")
        self.env = _clean_env()

    def hc(self, method: str, params: dict, timeout: float = 30.0) -> dict:
        req = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
        try:
            r = subprocess.run([self.hc_bin, "connect"], input=req + "\n", capture_output=True,
                               text=True, env=self.env, timeout=timeout)
        except subprocess.TimeoutExpired:
            raise HerdrErr("timeout", f"hc {method} took over {timeout:.0f}s") from None
        except OSError as exc:
            raise HerdrErr("hc_unavailable", f"cannot run {self.hc_bin}: {exc}") from None
        for line in r.stdout.splitlines():
            msg = json.loads(line)
            if msg.get("id") != 1:
                continue
            if "error" in msg:
                e = msg["error"] or {}
                raise HerdrErr((e.get("data") or {}).get("kind") or "hc_error", e.get("message", ""))
            return msg.get("result") or {}
        raise HerdrErr("hc_unavailable", f"hc {method}: no answer ({r.stderr.strip()[:300]})")

    def app(self, cmd: str, args: dict) -> dict:
        r = subprocess.run([self.app_bin, "do", cmd, json.dumps(args)], capture_output=True,
                           text=True, env=self.env, timeout=30)
        try:
            out = json.loads(r.stdout or "{}")
        except ValueError:
            out = {"error": (r.stdout + r.stderr).strip()[:300]}
        if r.returncode != 0 or (isinstance(out, dict) and out.get("error")):
            raise HerdrErr("app_error", f"herdr-app do {cmd}: {out.get('error') or r.stderr.strip()[:300]}")
        return out

    def app_ls(self) -> dict:
        r = subprocess.run([self.app_bin, "ls"], capture_output=True, text=True,
                           env=self.env, timeout=30)
        if r.returncode != 0:
            raise HerdrErr("app_unavailable", f"herdr-app ls: {(r.stderr or r.stdout).strip()[:300]}")
        return json.loads(r.stdout)

    def ps_table(self) -> dict:
        """pid -> (ppid, argv). argv is split on spaces: good enough to read
        a shell's flags, which is all it is used for."""
        out = subprocess.run(["ps", "-axo", "pid=,ppid=,args="], capture_output=True,
                             text=True, timeout=10).stdout
        table = {}
        for line in out.splitlines():
            parts = line.split(None, 2)
            if len(parts) == 3 and parts[0].isdigit() and parts[1].isdigit():
                table[int(parts[0])] = (int(parts[1]), parts[2].split())
        return table

    def watch(self, addr: str, q: queue.Queue) -> Watch:
        return Watch(self.hc_bin, self.env, addr, q)


# ---------------------------------------------------------------- bridge

def addr_of(pane_id: str) -> str:
    return pane_id[3:] if pane_id.startswith("hc:") else pane_id


def pane_id_of(addr: str) -> str:
    return f"hc:{addr}"


def _status(t: dict) -> tuple:
    s = t.get("status")
    if isinstance(s, dict):
        return s.get("app"), s.get("state")
    return None, s if isinstance(s, str) else None


def _title(t: dict) -> str:
    """What the program is waiting on when blocked (hc's status msg, e.g.
    "trust this folder"), else the terminal title."""
    s = t.get("status")
    if isinstance(s, dict) and s.get("state") in ("blocked", "error") and s.get("msg"):
        return s["msg"]
    return t.get("title") or ""


def _fg_name(t: dict) -> str:
    return ((t.get("foreground") or {}).get("name") or "").lstrip("-")


def interactive_shell(argv: list) -> bool:
    """`-zsh`, `zsh -l`, `zsh -ic '...'` yes; `bash script`, `sh -c '...'` no."""
    if not argv or os.path.basename(argv[0]).lstrip("-") not in SHELLS:
        return False
    flags = "".join(a[1:] for a in argv[1:] if a.startswith("-") and not a.startswith("--"))
    if "i" in flags:
        return True
    return "c" not in flags and not any(not a.startswith("-") for a in argv[1:])


def _rollup(words) -> str:
    best = max((w for w in words if w in RANK), key=RANK.get, default=None)
    return best or "unknown"


class Bridge:
    def __init__(self, backend: Backend, sock: Path, state_path: Path):
        self.b, self.sock, self.state_path = backend, Path(sock), Path(state_path)
        self.lock = threading.RLock()
        try:
            self.state = json.loads(self.state_path.read_text())
        except (OSError, ValueError):
            self.state = {}
        for k in ("agents", "panes", "workspaces"):
            self.state.setdefault(k, {})

    def save(self):
        with self.lock:
            self.state_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.state_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.state, indent=1))
            tmp.replace(self.state_path)

    def dispatch(self, method: str, params: dict) -> dict:
        fn = getattr(self, "m_" + method.replace(".", "_"), None)
        if fn is None:
            raise unsupported(method)
        return fn(params or {})

    # ------------------------------------------------------------ lookups

    def term(self, pane_id: str) -> dict:
        try:
            t = self.b.hc("terminal.get", {"terminal": addr_of(pane_id)})
        except HerdrErr as e:
            if e.code == "not_found":
                raise HerdrErr("pane_not_found", f"pane {pane_id} not found") from None
            raise
        if t.get("state") != "live":
            raise HerdrErr("pane_not_found", f"pane {pane_id} not found (finished)")
        return t

    def layout(self) -> dict:
        """App ls, indexed: spaces (ordered), tab -> space, terminal -> (space, tab, app pane)."""
        ls = self.b.app_ls()
        spaces = ls.get("spaces") or []
        tabs, terms = {}, {}
        for s in spaces:
            for tab in s.get("tabs") or []:
                tabs[tab["id"]] = (s, tab)
                for term in tab.get("terminals") or []:
                    terms[term["terminal"]] = (s, tab, term)
        return {"spaces": spaces, "tabs": tabs, "terms": terms}

    def agent_kind(self, t: dict) -> str | None:
        """An agent is present when the program reports an app status AND the
        foreground is not a shell (a nested shell's return is not detected by
        hc, so the stale status alone would outlive the agent)."""
        app, word = _status(t)
        if not word or _fg_name(t) in SHELLS:
            return None
        if app:
            return AGENT_APPS.get(app, app)
        started = self.state["agents"].get(self.agent_name_of(pane_id_of(t["address"])) or "")
        return started["kind"] if started else None

    def agent_status(self, t: dict) -> str:
        if not self.agent_kind(t):
            return "unknown"
        return HC_TO_HERDR.get(_status(t)[1] or "", "unknown")

    def agent_name_of(self, pane_id: str) -> str | None:
        return next((n for n, a in self.state["agents"].items() if a["pane_id"] == pane_id), None)

    def pane_info(self, t: dict) -> dict:
        pid = pane_id_of(t["address"])
        labels = t.get("labels") or {}
        meta = self.state["panes"].get(pid, {})
        kind = self.agent_kind(t)
        session = meta.get("agent_session")
        if not session:
            a = self.state["agents"].get(self.agent_name_of(pid) or "", {})
            session = {"value": a["session"]} if a.get("session") else None
        info = {"pane_id": pid, "terminal_id": t["address"],
                "workspace_id": labels.get("herdr.space"), "tab_id": labels.get("herdr.tab"),
                "focused": False, "cwd": t.get("cwd"),
                "foreground_cwd": (t.get("foreground") or {}).get("cwd"),
                "agent": kind, "agent_status": self.agent_status(t),
                "agent_session": session if kind else None,
                "state_change_seq": t.get("status_ms") or 0,
                "terminal_title_stripped": _title(t),
                "label": meta.get("label"), "tokens": meta.get("tokens", {}),
                "revision": t.get("turn", 0)}
        if meta.get("display_agent"):
            info["display_agent"] = meta["display_agent"]
        return info

    def ws_info(self, n: int, s: dict) -> dict:
        tabs = s.get("tabs") or []
        active = next((t["id"] for t in tabs if t.get("active")), tabs[0]["id"] if tabs else None)
        words = [term.get("status") for t in tabs for term in t.get("terminals") or []]
        return {"workspace_id": s["id"], "number": n, "label": s.get("name") or "",
                "focused": bool(s.get("active")), "tab_count": len(tabs),
                "pane_count": sum(len(t.get("terminals") or []) for t in tabs),
                "active_tab_id": active, "agent_status": _rollup(words),
                "tokens": self.state["workspaces"].get(s["id"], {}).get("tokens", {})}

    @staticmethod
    def tab_info(s: dict, n: int, tab: dict) -> dict:
        terms = tab.get("terminals") or []
        return {"tab_id": tab["id"], "workspace_id": s["id"], "number": n,
                "label": tab.get("name") or str(n), "focused": bool(tab.get("active")),
                "pane_count": len(terms), "agent_status": _rollup(t.get("status") for t in terms)}

    def space(self, lay: dict, ws_id: str) -> tuple:
        for n, s in enumerate(lay["spaces"], 1):
            if s["id"] == ws_id:
                return n, s
        raise HerdrErr("workspace_not_found", f"workspace {ws_id} not found")

    def tab(self, lay: dict, tab_id: str) -> tuple:
        if tab_id not in lay["tabs"]:
            raise HerdrErr("tab_not_found", f"tab {tab_id} not found")
        s, tab = lay["tabs"][tab_id]
        return s, s["tabs"].index(tab) + 1, tab

    def resolve_agent(self, target: str) -> tuple:
        """``target`` is an agent name or a pane id -> (pane_id, terminal)."""
        a = self.state["agents"].get(target)
        pid = a["pane_id"] if a else (target if target.startswith("hc:") or re.fullmatch(r"t\d+\w*", target) else None)
        if pid is None:
            raise HerdrErr("agent_not_found", f"agent target {target} not found")
        pid = pane_id_of(addr_of(pid))
        try:
            t = self.term(pid)
        except HerdrErr as e:
            if e.code == "pane_not_found":
                raise HerdrErr("agent_not_found", f"agent target {target} not found") from None
            raise
        if not self.agent_kind(t):
            raise HerdrErr("agent_not_found", f"no agent is running in {pid} ({target})")
        return pid, t

    def agent_info(self, pid: str, t: dict) -> dict:
        p = self.pane_info(t)
        return {"name": self.agent_name_of(pid), "pane_id": pid, "workspace_id": p["workspace_id"],
                "tab_id": p["tab_id"], "kind": p["agent"], "agent": p["agent"],
                "agent_status": p["agent_status"], "agent_session": p["agent_session"],
                "display_agent": p.get("display_agent"), "title": p["terminal_title_stripped"]}

    def wait_for(self, pid: str, pred, timeout_s: float) -> dict:
        """Re-read the terminal on every hc event (or every 5 s) until
        ``pred(terminal)``; HerdrErr("timeout") when time runs out."""
        deadline = time.monotonic() + timeout_s
        q: queue.Queue = queue.Queue()
        w = None
        try:
            while True:
                t = self.term(pid)
                if pred(t):
                    return t
                rem = deadline - time.monotonic()
                if rem <= 0:
                    raise HerdrErr("timeout", f"timed out after {timeout_s:.0f}s waiting on {pid}")
                if w is None:
                    w = self.b.watch(addr_of(pid), q)   # subscribe, then re-check: no lost wakeups
                    continue
                try:
                    if q.get(timeout=min(rem, 5.0)) is None:
                        time.sleep(min(rem, 0.5))       # stream ended: fall back to a slow re-read
                except queue.Empty:
                    pass
        finally:
            if w:
                w.close()

    def wrapper(self, env: dict | None, cwd: str | None, ws_id: str | None = None) -> list:
        full = {**(env or {}), "HERDR_SOCKET_PATH": str(self.sock)}
        if ws_id:
            full["HERDR_WORKSPACE_ID"] = ws_id
        return ["/bin/sh", "-c", WRAPPER, "hcb", cwd or "", *[f"{k}={v}" for k, v in full.items()]]

    def _rm_terminals(self, addrs):
        """Closing a tab/space ends its terminals; also drop their finished
        records so `hc ls --all` does not fill with bridge leftovers."""
        for a in addrs:
            for _ in range(10):
                try:
                    self.b.hc("terminal.rm", {"terminal": a})
                    break
                except HerdrErr as e:
                    if e.code == "not_found":
                        break
                    time.sleep(0.3)
        with self.lock:
            for a in addrs:
                self.state["panes"].pop(pane_id_of(a), None)
                for n in [n for n, v in self.state["agents"].items() if v["pane_id"] == pane_id_of(a)]:
                    del self.state["agents"][n]
            self.save()

    # ------------------------------------------------------------ liveness

    def m_ping(self, p):
        return {"type": "pong", "version": VERSION, "protocol": PROTOCOL,
                "capabilities": {"hc_bridge": True}}

    # ---------------------------------------------------------- workspaces

    def m_workspace_list(self, p):
        lay = self.layout()
        return {"type": "workspace_list",
                "workspaces": [self.ws_info(n, s) for n, s in enumerate(lay["spaces"], 1)]}

    def m_workspace_get(self, p):
        n, s = self.space(self.layout(), p["workspace_id"])
        return {"type": "workspace_info", "workspace": self.ws_info(n, s)}

    def m_workspace_create(self, p):
        made = self.b.app("space.new", {"name": p.get("label"), "folder": p.get("cwd"),
                                        "argv": self.wrapper(p.get("env"), p.get("cwd")),
                                        "focus": bool(p.get("focus", False))})
        lay = self.layout()
        n, s = self.space(lay, made["space"])
        s_, tn, tab = self.tab(lay, made["tab"])
        return {"type": "workspace_created", "workspace": self.ws_info(n, s),
                "tab": self.tab_info(s, tn, tab),
                "root_pane": self.pane_info(self.term(made["terminal"]))}

    def m_workspace_rename(self, p):
        self.space(self.layout(), p["workspace_id"])
        self.b.app("space.rename", {"id": p["workspace_id"], "name": p.get("label") or ""})
        return self.m_workspace_get(p)

    def m_workspace_focus(self, p):
        self.space(self.layout(), p["workspace_id"])
        self.b.app("space.select", {"id": p["workspace_id"]})
        return self.m_workspace_get(p)

    def m_workspace_close(self, p):
        n, s = self.space(self.layout(), p["workspace_id"])
        addrs = [t["terminal"] for tab in s.get("tabs") or [] for t in tab.get("terminals") or []]
        self.b.app("space.close", {"id": s["id"], "confirmed": True})
        with self.lock:
            self.state["workspaces"].pop(s["id"], None)
        self._rm_terminals(addrs)
        return {"type": "workspace_closed", "workspace_id": s["id"]}

    def m_workspace_report_metadata(self, p):
        self.space(self.layout(), p["workspace_id"])
        with self.lock:
            ws = self.state["workspaces"].setdefault(p["workspace_id"], {})
            self._merge_tokens(ws, p.get("tokens"))
            self.save()
        return {"type": "workspace_metadata_reported", "workspace_id": p["workspace_id"]}

    @staticmethod
    def _merge_tokens(meta: dict, tokens: dict | None):
        if tokens is None:
            return
        cur = meta.setdefault("tokens", {})
        for k, v in tokens.items():
            if v is None:
                cur.pop(k, None)
            else:
                cur[k] = str(v)

    # ----------------------------------------------------------------- tabs

    def m_tab_list(self, p):
        lay = self.layout()
        spaces = [self.space(lay, p["workspace_id"])[1]] if p.get("workspace_id") else lay["spaces"]
        return {"type": "tab_list", "tabs": [self.tab_info(s, n, t) for s in spaces
                                             for n, t in enumerate(s.get("tabs") or [], 1)]}

    def m_tab_get(self, p):
        s, n, tab = self.tab(self.layout(), p["tab_id"])
        return {"type": "tab_info", "tab": self.tab_info(s, n, tab)}

    def m_tab_create(self, p):
        ws_id = p["workspace_id"]
        self.space(self.layout(), ws_id)
        made = self.b.app("tab.new", {"space": ws_id, "name": p.get("label"), "folder": p.get("cwd"),
                                      "argv": self.wrapper(p.get("env"), p.get("cwd"), ws_id),
                                      "focus": bool(p.get("focus", False))})
        s, n, tab = self.tab(self.layout(), made["tab"])
        return {"type": "tab_created", "tab": self.tab_info(s, n, tab),
                "root_pane": self.pane_info(self.term(made["terminal"]))}

    def m_tab_rename(self, p):
        self.tab(self.layout(), p["tab_id"])
        self.b.app("tab.rename", {"id": p["tab_id"], "name": p.get("label") or ""})
        return self.m_tab_get(p)

    def m_tab_focus(self, p):
        self.tab(self.layout(), p["tab_id"])
        self.b.app("tab.select", {"id": p["tab_id"]})
        return self.m_tab_get(p)

    def m_tab_close(self, p):
        s, n, tab = self.tab(self.layout(), p["tab_id"])
        addrs = [t["terminal"] for t in tab.get("terminals") or []]
        self.b.app("tab.close", {"id": tab["id"], "confirmed": True})
        self._rm_terminals(addrs)
        return {"type": "tab_closed", "tab_id": tab["id"]}

    # ---------------------------------------------------------------- panes

    def m_pane_list(self, p):
        lay = self.layout()
        spaces = [self.space(lay, p["workspace_id"])[1]] if p.get("workspace_id") else lay["spaces"]
        live = {t["address"]: t for t in self.b.hc("terminal.list", {}).get("terminals", [])}
        panes = [self.pane_info(live[term["terminal"]]) for s in spaces for tab in s.get("tabs") or []
                 for term in tab.get("terminals") or [] if term["terminal"] in live]
        return {"type": "pane_list", "panes": panes}

    def m_pane_get(self, p):
        return {"type": "pane_info", "pane": self.pane_info(self.term(p["pane_id"]))}

    def m_pane_split(self, p):
        target = p["target_pane_id"]
        t = self.term(target)
        lay = self.layout()
        if t["address"] not in lay["terms"]:
            raise HerdrErr("pane_not_found", f"pane {target} is not shown in the Herdr app, so it cannot be split")
        s, tab, term = lay["terms"][t["address"]]
        if p.get("ratio") is not None:
            raise unsupported("pane.split ratio", "the app has no split ratio")
        made = self.b.app("pane.split", {"direction": p.get("direction", "down"), "pane": term["pane"],
                                         "argv": self.wrapper(p.get("env"), p.get("cwd") or t.get("cwd"), s["id"])})
        return {"type": "pane_split", "pane": self.pane_info(self.term(made["terminal"]))}

    def m_pane_close(self, p):
        t = self.term(p["pane_id"])
        lay = self.layout()
        if t["address"] in lay["terms"]:
            self.b.app("pane.close", {"pane": lay["terms"][t["address"]][2]["pane"]})
        else:
            self.b.hc("terminal.kill", {"terminal": t["address"]})
        self._rm_terminals([t["address"]])
        return {"type": "pane_closed", "pane_id": pane_id_of(t["address"])}

    def m_pane_rename(self, p):
        t = self.term(p["pane_id"])
        with self.lock:
            self.state["panes"].setdefault(pane_id_of(t["address"]), {})["label"] = p.get("label")
            self.save()
        return self.m_pane_get(p)

    def m_pane_focus(self, p):
        t = self.term(p["pane_id"])
        self.b.app("pane.focus", {"terminal": t["address"]})
        return self.m_pane_get(p)

    def m_pane_send_input(self, p):
        t = self.term(p["pane_id"])
        text, keys = p.get("text"), list(p.get("keys") or [])
        if text is not None:
            # hc can only paste text WITH Enter (terminal.send); every agentctl
            # caller types a whole line, so that is the one shape we accept.
            if keys != ["enter"]:
                raise unsupported("pane.send_input text without a trailing enter",
                                  "hc pastes text only as a submitted line")
            self.b.hc("terminal.send", {"terminal": t["address"], "text": text, "force": True}, timeout=90)
        elif keys:
            self.b.hc("terminal.keys", {"terminal": t["address"], "keys": keys}, timeout=90)
        return {"type": "ok"}

    def m_pane_send_keys(self, p):
        t = self.term(p["pane_id"])
        self.b.hc("terminal.keys", {"terminal": t["address"], "keys": list(p.get("keys") or [])}, timeout=90)
        return {"type": "ok"}

    def m_pane_read(self, p):
        t = self.term(p["pane_id"])
        lines = p.get("lines")
        r = self.b.hc("terminal.read", {"terminal": t["address"], "lines": int(lines or 200)})
        text = r.get("text") or ""
        rows = text.rstrip("\n").split("\n")
        truncated = bool(lines) and len(rows) > lines
        if lines:
            rows = rows[-lines:]
        return {"type": "pane_read", "read": {
            "pane_id": pane_id_of(t["address"]), "workspace_id": (t.get("labels") or {}).get("herdr.space"),
            "tab_id": (t.get("labels") or {}).get("herdr.tab"), "source": p.get("source", "recent_unwrapped"),
            "format": "text", "text": "\n".join(rows), "revision": t.get("turn", 0), "truncated": truncated}}

    def m_pane_process_info(self, p):
        t = self.term(p["pane_id"])
        table = self.b.ps_table()
        # The app wraps every program in `zsh -lic ...`, so the shell a person
        # types into is the deepest INTERACTIVE shell below the terminal's
        # root. Script shells (`bash agentctl ...`, `sh -c ...`) are commands
        # run by it, not it: descending into them broke the identity gate.
        shell = t.get("pid")
        while shell is not None:
            kids = [pid for pid, (ppid, argv) in table.items()
                    if ppid == shell and interactive_shell(argv)]
            if len(kids) != 1:
                break
            shell = kids[0]
        fg = t.get("foreground") or {}
        procs = []
        if fg.get("pid"):
            argv = fg.get("argv") or []
            procs.append({"pid": fg["pid"], "name": _fg_name(t), "argv0": argv[0] if argv else "",
                          "argv": argv[1:], "cmdline": " ".join(argv), "cwd": fg.get("cwd")})
        return {"type": "pane_process_info", "process_info": {
            "pane_id": pane_id_of(t["address"]), "shell_pid": shell,
            "foreground_process_group_id": fg.get("pid"), "foreground_processes": procs}}

    def m_pane_report_metadata(self, p):
        t = self.term(p["pane_id"])
        with self.lock:
            meta = self.state["panes"].setdefault(pane_id_of(t["address"]), {})
            for k in ("title", "display_agent", "state_labels"):
                if p.get(k) is not None:
                    meta[k] = p[k]
            self._merge_tokens(meta, p.get("tokens"))
            self.save()
        return {"type": "pane_metadata_reported", "pane_id": pane_id_of(t["address"])}

    def m_pane_report_agent_session(self, p):
        t = self.term(p["pane_id"])
        with self.lock:
            meta = self.state["panes"].setdefault(pane_id_of(t["address"]), {})
            sid = p.get("agent_session_id")
            meta["agent_session"] = ({"value": sid, "agent": p.get("agent"),
                                      "path": p.get("agent_session_path")} if sid else None)
            self.save()
        return {"type": "agent_session_reported", "pane_id": pane_id_of(t["address"])}

    # --------------------------------------------------------------- agents

    def m_agent_list(self, p):
        terms = self.b.hc("terminal.list", {}).get("terminals", [])
        return {"type": "agent_list", "agents": [self.agent_info(pane_id_of(t["address"]), t)
                                                  for t in terms if self.agent_kind(t)]}

    def m_agent_get(self, p):
        pid, t = self.resolve_agent(p["target"])
        return {"type": "agent_info", "agent": self.agent_info(pid, t)}

    def m_agent_focus(self, p):
        pid, t = self.resolve_agent(p["target"])
        self.b.app("agent.focus", {"terminal": t["address"]})
        return {"type": "agent_info", "agent": self.agent_info(pid, t)}

    def m_agent_send_keys(self, p):
        pid, t = self.resolve_agent(p["target"])
        self.b.hc("terminal.keys", {"terminal": t["address"], "keys": list(p.get("keys") or [])}, timeout=90)
        return {"type": "ok"}

    def m_agent_wait(self, p):
        pid, _ = self.resolve_agent(p["target"])
        until = p.get("until") or list(SETTLED)
        timeout = (p.get("timeout_ms") or 180_000) / 1000
        t = self.wait_for(pid, lambda t: self.agent_status(t) in until or not self.agent_kind(t), timeout)
        if not self.agent_kind(t):
            raise HerdrErr("agent_not_found", f"agent in {pid} exited while waiting")
        return {"type": "agent_wait", "agent": self.agent_info(pid, t)}

    def m_agent_prompt(self, p):
        pid, t = self.resolve_agent(p["target"])
        if self.agent_status(t) == "blocked":
            raise HerdrErr("agent_blocked", f"{pid} is waiting at a dialog: {_title(t)}".strip())
        try:
            sent = self.b.hc("terminal.send", {"terminal": t["address"], "text": p["text"]}, timeout=90)
        except HerdrErr as e:
            if e.code == "blocked":
                raise HerdrErr("agent_blocked", e.message) from None
            raise
        wait = p.get("wait") or {}
        if wait:
            until = wait.get("until") or list(SETTLED)
            turn0, started = sent.get("turn", 0), sent.get("started")

            def done(t):
                if not self.agent_kind(t):
                    return True
                s = self.agent_status(t)
                # A settled word only counts once the prompt's own turn ended.
                return s in until and (s not in SETTLED or t.get("turn", 0) > turn0 or started is False)
            t = self.wait_for(pid, done, (wait.get("timeout_ms") or 180_000) / 1000)
        return {"type": "agent_prompted", "agent": self.agent_info(pid, t)}

    def m_agent_start(self, p):
        name, kind = p["name"], p.get("kind")
        if kind not in AGENT_CMDS:
            raise unsupported(f"agent.start kind {kind!r}", f"known kinds: {sorted(AGENT_CMDS)}")
        t = self.term(p["pane_id"])
        pid = pane_id_of(t["address"])
        args = list(p.get("args") or [])
        sid = next((args[i + 1] for i, a in enumerate(args[:-1]) if a in ("--session-id", "--session")), None)
        with self.lock:
            other = self.state["agents"].get(name)
            if other and other["pane_id"] != pid:
                try:
                    self.resolve_agent(name)
                    raise HerdrErr("agent_name_taken", f"agent name {name} is already in use")
                except HerdrErr as e:
                    if e.code != "agent_not_found":
                        raise
            self.state["agents"][name] = {"pane_id": pid, "kind": kind, "session": sid}
            self.save()
        # `command`: the harness's own argv, not a shell alias around it.
        self.b.hc("terminal.send", {"terminal": t["address"], "force": True,
                                    "text": "command " + shlex.join([AGENT_CMDS[kind], *args])}, timeout=90)
        try:
            t = self.wait_for(pid, lambda t: bool(self.agent_kind(t)) and self.agent_status(t) in SETTLED,
                              (p.get("timeout_ms") or 30_000) / 1000)
        except HerdrErr as e:
            if e.code == "timeout":
                raise HerdrErr("agent_not_ready", f"{kind} in {pid} did not settle: {e.message}") from None
            raise
        if self.agent_status(t) == "blocked":
            raise HerdrErr("agent_not_ready", f"{kind} in {pid} is blocked at startup: {_title(t) or 'a dialog'}")
        return {"type": "agent_started", "agent": self.agent_info(pid, t)}

    def m_agent_view_set(self, p):
        raise unsupported("agent.view.set", "the Herdr app has no agent-panel filter; use `herdr-app ls`")

    m_agent_view_clear = m_agent_view_set

    # --------------------------------------------------------------- events

    def m_events_wait(self, p):
        m = p.get("match_event") or {}
        if m.get("event") != "pane_agent_status_changed" or not m.get("pane_id"):
            raise unsupported("events.wait", "only match_event pane_agent_status_changed with a pane_id")
        want = m.get("agent_status")
        t = self.wait_for(m["pane_id"], lambda t: want is None or self.agent_status(t) == want,
                          (p.get("timeout_ms") or 180_000) / 1000)
        return {"type": "event", "event": {"event": "pane_agent_status_changed",
                                           "data": {"pane_id": m["pane_id"], "agent_status": self.agent_status(t)}}}

    def subscribe(self, p: dict, write, closed) -> None:
        """Stream pane_agent_status_changed / pane_closed for the requested
        panes until the client goes away. ``write(obj)`` sends one line."""
        subs = p.get("subscriptions") or []
        panes = {}
        for s in subs:
            if s.get("type") not in ("pane.agent_status_changed", "pane.closed") or not s.get("pane_id"):
                raise unsupported(f"events.subscribe type {s.get('type')!r}",
                                  "only pane.agent_status_changed and pane.closed with a pane_id")
            panes.setdefault(pane_id_of(addr_of(s["pane_id"])), set()).add(s["type"])
        q: queue.Queue = queue.Queue()
        last, gone = {}, set()
        watches = [self.b.watch(addr_of(pid), q) for pid in panes]
        write({"type": "subscription_started"})
        try:
            while not closed():
                for pid, kinds in panes.items():
                    if pid in gone:
                        continue
                    try:
                        st = self.agent_status(self.term(pid))
                    except HerdrErr as e:
                        if e.code != "pane_not_found":
                            raise
                        gone.add(pid)
                        if "pane.closed" in kinds:
                            write({"event": "pane_closed", "data": {"pane_id": pid}})
                        continue
                    if pid in last and st != last[pid] and "pane.agent_status_changed" in kinds:
                        write({"event": "pane_agent_status_changed",
                               "data": {"pane_id": pid, "agent_status": st}})
                    last[pid] = st
                try:
                    q.get(timeout=2.0)
                except queue.Empty:
                    pass
        finally:
            for w in watches:
                w.close()


# ---------------------------------------------------------------- server

class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        bridge: Bridge = self.server.bridge
        line = self.rfile.readline()
        if not line.strip():
            return
        rid = None

        def write(obj):
            self.wfile.write((json.dumps(obj) + "\n").encode())
            self.wfile.flush()

        def wrap(result):
            write({"id": rid, "result": result})

        def closed() -> bool:
            try:
                return self.request.recv(1, socket.MSG_PEEK | socket.MSG_DONTWAIT) == b""
            except BlockingIOError:
                return False
            except OSError:
                return True

        try:
            req = json.loads(line)
            rid, method, params = req.get("id"), req.get("method", ""), req.get("params") or {}
            if method == "events.subscribe":
                first = [True]

                def emit(obj):   # ack goes in the response envelope, events raw
                    if first[0]:
                        first[0] = False
                        wrap(obj)
                    else:
                        write(obj)
                bridge.subscribe(params, emit, closed)
                return
            wrap(bridge.dispatch(method, params))
        except HerdrErr as e:
            self._err(rid, e.code, e.message)
        except KeyError as e:
            self._err(rid, "invalid_request", f"missing parameter {e}")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:  # never leave a client hanging without an answer
            self._err(rid, "bridge_error", f"{type(e).__name__}: {e}")

    def _err(self, rid, code, message):
        try:
            self.wfile.write((json.dumps({"id": rid, "error": {"code": code, "message": message}}) + "\n").encode())
        except OSError:
            pass


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True


def default_socket(session: str) -> Path:
    # agentctl maps a session name to this path (agentctl.herdr.socket_path),
    # so the bridge must live here for `herdr.Herdr(session)` to find it.
    return Path.home() / ".config" / "herdr" / "sessions" / session / "herdr.sock"


def serve(sock: Path, bridge: Bridge) -> None:
    sock.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    if sock.is_symlink() or (sock.exists() and not sock.is_socket()):
        sys.exit(f"Refusing an unexpected bridge path at {sock}")
    if sock.exists():
        probe = socket.socket(socket.AF_UNIX)
        try:
            probe.connect(str(sock))
            sys.exit(f"herdr-hc-bridge: something already answers on {sock}; not replacing it")
        except ConnectionRefusedError:
            sock.unlink()
        finally:
            probe.close()
    srv = Server(str(sock), Handler)
    os.chmod(sock, 0o600)
    srv.bridge = bridge
    print(f"herdr-hc-bridge listening on {sock}", flush=True)
    try:
        srv.serve_forever()
    finally:
        sock.unlink(missing_ok=True)


def main(argv=None) -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--session", default="hc",
                    help="herdr session name to impersonate (socket ~/.config/herdr/sessions/<name>/herdr.sock)")
    ap.add_argument("--socket", help="explicit socket path (overrides --session)")
    ap.add_argument("--state", help="state file (default: bridge-state.json beside the socket)")
    a = ap.parse_args(argv)
    sock = Path(a.socket) if a.socket else default_socket(a.session)
    bridge = Bridge(Backend(), sock, Path(a.state) if a.state else sock.parent / "bridge-state.json")
    serve(sock, bridge)


if __name__ == "__main__":
    main()
