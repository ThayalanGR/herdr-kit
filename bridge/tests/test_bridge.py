"""Protocol 22 tests over a local Unix socket with a fake hc and app."""
from __future__ import annotations

import itertools
import json
import os
import socket
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import herdr_hc_bridge as hb  # noqa: E402

class FakeWatch:
    def __init__(self, fake, q):
        self.fake, self.q = fake, q
        fake.queues.append(q)

    def close(self):
        if self.q in self.fake.queues:
            self.fake.queues.remove(self.q)


class FakeBackend:
    """In-memory herdr-core + app. Terminals are hc Terminal dicts; spaces
    are `herdr-app ls` dicts."""

    def __init__(self):
        self.ids = itertools.count(1)
        self.terms: dict = {}
        self.spaces: list = []
        self.calls: list = []
        self.queues: list = []
        self.screen: dict = {}
        self.ps = {}

    # helpers
    def add_term(self, argv=None, labels=None, fg="zsh"):
        n = next(self.ids)
        a = f"t{n}"
        self.terms[a] = {"address": a, "state": "live", "pid": 1000 + n, "cwd": "/tmp",
                         "argv": argv or ["/bin/zsh", "-l"], "labels": labels or {}, "title": "",
                         "status": None, "status_ms": None, "turn": 0,
                         "foreground": {"pid": 1000 + n, "name": fg, "argv": [fg], "cwd": "/tmp"}}
        self.ps[1000 + n] = (1, ["/bin/zsh", "-lic", "x"])
        return a

    def notify(self):
        for q in list(self.queues):
            q.put("event\n")

    def set_status(self, a, word, app="claude-code", fg="2.1.0"):
        t = self.terms[a]
        if t["status"] and t["status"]["state"] == "working" and word != "working":
            t["turn"] += 1
        t["status"] = {"app": app, "state": word} if word else None
        t["status_ms"] = int(time.time() * 1000) + next(self.ids)
        t["foreground"] = {"pid": t["pid"] + 500, "name": fg, "argv": [fg], "cwd": "/tmp"}
        self.notify()

    def _new_term_in(self, space, tab_id, argv):
        a = self.add_term(argv=argv, labels={"herdr.space": space["id"], "herdr.tab": tab_id})
        return a, {"terminal": a, "pane": f"p{a}", "status": None, "app": None, "name": None}

    # Backend API
    def hc(self, method, params, timeout=30.0):
        self.calls.append((method, params))
        a = params.get("terminal")
        if a is not None and a not in self.terms:
            raise hb.HerdrErr("not_found", f'no terminal "{a}"')
        t = self.terms.get(a)
        if method == "terminal.get":
            return dict(t)
        if method == "terminal.list":
            return {"terminals": [dict(x) for x in self.terms.values() if x["state"] == "live"]}
        if method == "terminal.send":
            if (t["status"] or {}).get("state") == "blocked" and not params.get("force"):
                raise hb.HerdrErr("blocked", "it is blocked")
            turn = t["turn"]
            self.screen.setdefault(a, []).append(params["text"])
            text = params["text"]
            if text.startswith("command claude"):
                self.set_status(a, "idle")
            elif t["status"] and "app" in t["status"]:
                self.set_status(a, "working")
                self.set_status(a, "idle")
            return {"turn": turn, "started": True, "status": None}
        if method == "terminal.keys":
            self.screen.setdefault(a, []).append("<keys %s>" % " ".join(params["keys"]))
            return {"turn": t["turn"]}
        if method == "terminal.read":
            return {"text": "\n".join(self.screen.get(a, [])) + "\n\n", "complete": True, "how": "history"}
        if method == "terminal.kill":
            t["state"] = "finished"
            return dict(t)
        if method == "terminal.rm":
            del self.terms[a]
            return {}
        raise AssertionError(method)

    def app(self, cmd, args):
        self.calls.append((cmd, args))
        if cmd == "space.new":
            sid, tid = f"sp{next(self.ids)}", f"tb{next(self.ids)}"
            space = {"id": sid, "name": args.get("name"), "active": False, "tabs": []}
            a, term = self._new_term_in(space, tid, args.get("argv"))
            space["tabs"].append({"id": tid, "name": "1", "active": True, "terminals": [term]})
            self.spaces.append(space)
            return {"space": sid, "tab": tid, "terminal": a}
        if cmd == "tab.new":
            space = next(s for s in self.spaces if s["id"] == args["space"])
            tid = f"tb{next(self.ids)}"
            a, term = self._new_term_in(space, tid, args.get("argv"))
            space["tabs"].append({"id": tid, "name": args.get("name"), "active": False, "terminals": [term]})
            return {"space": space["id"], "tab": tid, "terminal": a}
        if cmd == "pane.split":
            for s in self.spaces:
                for tab in s["tabs"]:
                    if any(x["pane"] == args["pane"] for x in tab["terminals"]):
                        a, term = self._new_term_in(s, tab["id"], args.get("argv"))
                        tab["terminals"].append(term)
                        return {"pane": term["pane"], "terminal": a}
            return {"error": "no pane"}
        if cmd in ("space.close", "tab.close", "pane.close"):
            for s in list(self.spaces):
                if cmd == "space.close" and s["id"] == args["id"]:
                    for tab in s["tabs"]:
                        for x in tab["terminals"]:
                            self.terms[x["terminal"]]["state"] = "finished"
                    self.spaces.remove(s)
                for tab in list(s["tabs"]):
                    if cmd == "tab.close" and tab["id"] == args["id"]:
                        for x in tab["terminals"]:
                            self.terms[x["terminal"]]["state"] = "finished"
                        s["tabs"].remove(tab)
                    for x in list(tab["terminals"]):
                        if cmd == "pane.close" and x["pane"] == args["pane"]:
                            self.terms[x["terminal"]]["state"] = "finished"
                            tab["terminals"].remove(x)
            return {"ok": True}
        if cmd in ("space.rename", "tab.rename"):
            for s in self.spaces:
                if s["id"] == args["id"]:
                    s["name"] = args["name"]
                for tab in s["tabs"]:
                    if tab["id"] == args["id"]:
                        tab["name"] = args["name"]
            return {"ok": True}
        if cmd in ("space.select", "tab.select", "pane.focus", "agent.focus"):
            return {"ok": True}
        raise AssertionError(cmd)

    def app_ls(self):
        return {"spaces": json.loads(json.dumps(self.spaces))}

    def ps_table(self):
        return dict(self.ps)

    def watch(self, addr, q):
        return FakeWatch(self, q)


class RawClient:
    """Minimal protocol client."""

    def __init__(self, sock):
        self.sock = sock

    def messages(self, method, params, timeout):
        with socket.socket(socket.AF_UNIX) as stream:
            stream.settimeout(timeout or 10)
            stream.connect(str(self.sock))
            request = {"id": "x", "method": method, "params": params or {}}
            stream.sendall((json.dumps(request) + "\n").encode())
            with stream.makefile() as replies:
                for line in replies:
                    msg = json.loads(line)
                    if "error" in msg:
                        raise ClientError(msg["error"]["code"], msg["error"]["message"])
                    yield msg.get("result", msg)

    def request(self, method, params=None, timeout=None):
        return next(self.messages(method, params, timeout))

    def subscribe(self, subs, timeout):
        replies = self.messages("events.subscribe", {"subscriptions": subs}, timeout)
        if next(replies)["type"] != "subscription_started":
            raise AssertionError("Missing subscription acknowledgment")
        yield from replies


class ClientError(Exception):
    def __init__(self, code, message):
        super().__init__(f"{code}: {message}")
        self.code = code


ERRORS = (ClientError,)


class BridgeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(dir="/tmp")
        self.sock = Path(self.tmp.name) / "herdr.sock"
        self.fake = FakeBackend()
        self.bridge = hb.Bridge(self.fake, self.sock, Path(self.tmp.name) / "state.json")
        self.srv = hb.Server(str(self.sock), hb.Handler)
        self.srv.bridge = self.bridge
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.c = RawClient(self.sock)

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.tmp.cleanup()

    def req(self, method, params=None, timeout=None):
        return self.c.request(method, params or {}, timeout=timeout)

    def ws(self, label="TASK-1 test"):
        return self.req("workspace.create", {"label": label, "cwd": "/tmp", "env": {"FLOWSTATE_WORKER": "1"}})

    def started_agent(self):
        made = self.ws()
        pane = made["root_pane"]["pane_id"]
        self.req("agent.start", {"name": "w1", "kind": "claude", "pane_id": pane,
                                 "args": ["--session-id", "sid-1"], "timeout_ms": 2000})
        return made, pane

    # ------------------------------------------------------------- liveness
    def test_ping(self):
        r = self.req("ping")
        self.assertEqual((r["type"], r["protocol"]), ("pong", 22))

    def test_unknown_method_fails_loudly(self):
        with self.assertRaises(ERRORS) as cm:
            self.req("pane.teleport")
        self.assertEqual(cm.exception.code, "unsupported")

    # ----------------------------------------------------------- workspaces
    def test_workspace_create(self):
        r = self.ws()
        self.assertEqual(r["workspace"]["label"], "TASK-1 test")
        self.assertTrue(r["root_pane"]["pane_id"].startswith("hc:t"))
        argv = self.fake.calls[0][1]["argv"]
        self.assertIn("FLOWSTATE_WORKER=1", argv)
        self.assertIn(f"HERDR_SOCKET_PATH={self.sock}", argv)
        self.assertFalse(self.fake.calls[0][1]["focus"])

    def test_workspace_list(self):
        self.ws()
        ws = self.req("workspace.list")["workspaces"]
        self.assertEqual(len(ws), 1)
        self.assertEqual(ws[0]["tab_count"], 1)

    def test_workspace_get(self):
        wid = self.ws()["workspace"]["workspace_id"]
        self.assertEqual(self.req("workspace.get", {"workspace_id": wid})["workspace"]["workspace_id"], wid)
        with self.assertRaises(ERRORS) as cm:
            self.req("workspace.get", {"workspace_id": "nope"})
        self.assertEqual(cm.exception.code, "workspace_not_found")

    def test_workspace_rename(self):
        wid = self.ws()["workspace"]["workspace_id"]
        self.assertEqual(self.req("workspace.rename", {"workspace_id": wid, "label": "x"})["workspace"]["label"], "x")

    def test_workspace_focus(self):
        wid = self.ws()["workspace"]["workspace_id"]
        self.req("workspace.focus", {"workspace_id": wid})
        self.assertIn(("space.select", {"id": wid}), self.fake.calls)

    def test_workspace_close(self):
        r = self.ws()
        self.req("workspace.close", {"workspace_id": r["workspace"]["workspace_id"], "close_group": False})
        self.assertEqual(self.req("workspace.list")["workspaces"], [])
        self.assertNotIn(r["root_pane"]["terminal_id"], self.fake.terms)   # rm'd too

    def test_workspace_report_metadata(self):
        wid = self.ws()["workspace"]["workspace_id"]
        self.req("workspace.report_metadata", {"workspace_id": wid, "source": "agentctl",
                                               "tokens": {"run": "r1", "gone": None}})
        self.assertEqual(self.req("workspace.list")["workspaces"][0]["tokens"], {"run": "r1"})

    # ----------------------------------------------------------------- tabs
    def test_tab_create(self):
        wid = self.ws()["workspace"]["workspace_id"]
        r = self.req("tab.create", {"workspace_id": wid, "label": "T01", "cwd": "/tmp", "env": {"A": "1"}})
        self.assertEqual(r["tab"]["label"], "T01")
        self.assertEqual(r["root_pane"]["workspace_id"], wid)
        argv = next(a for c, a in self.fake.calls if c == "tab.new")["argv"]
        self.assertIn(f"HERDR_WORKSPACE_ID={wid}", argv)

    def test_tab_list(self):
        wid = self.ws()["workspace"]["workspace_id"]
        self.req("tab.create", {"workspace_id": wid, "label": "T01"})
        self.assertEqual(len(self.req("tab.list", {"workspace_id": wid})["tabs"]), 2)

    def test_tab_rename(self):
        tid = self.ws()["tab"]["tab_id"]
        self.assertEqual(self.req("tab.rename", {"tab_id": tid, "label": "lead"})["tab"]["label"], "lead")

    def test_tab_focus(self):
        tid = self.ws()["tab"]["tab_id"]
        self.req("tab.focus", {"tab_id": tid})
        self.assertIn(("tab.select", {"id": tid}), self.fake.calls)

    def test_tab_close(self):
        r = self.ws()
        self.req("tab.close", {"tab_id": r["tab"]["tab_id"]})
        with self.assertRaises(ERRORS) as cm:
            self.req("pane.get", {"pane_id": r["root_pane"]["pane_id"]})
        self.assertEqual(cm.exception.code, "pane_not_found")

    # ---------------------------------------------------------------- panes
    def test_pane_list(self):
        self.ws()
        self.assertEqual(len(self.req("pane.list")["panes"]), 1)

    def test_pane_get(self):
        p = self.ws()["root_pane"]["pane_id"]
        info = self.req("pane.get", {"pane_id": p})["pane"]
        self.assertEqual((info["agent"], info["agent_status"]), (None, "unknown"))

    def test_pane_split(self):
        p = self.ws()["root_pane"]["pane_id"]
        new = self.req("pane.split", {"target_pane_id": p, "direction": "right", "focus": False})["pane"]
        self.assertNotEqual(new["pane_id"], p)
        with self.assertRaises(ERRORS) as cm:
            self.req("pane.split", {"target_pane_id": p, "ratio": 0.3})
        self.assertEqual(cm.exception.code, "unsupported")

    def test_pane_close(self):
        p = self.ws()["root_pane"]["pane_id"]
        self.req("pane.close", {"pane_id": p})
        with self.assertRaises(ERRORS):
            self.req("pane.get", {"pane_id": p})

    def test_pane_rename(self):
        p = self.ws()["root_pane"]["pane_id"]
        self.assertEqual(self.req("pane.rename", {"pane_id": p, "label": "x"})["pane"]["label"], "x")

    def test_pane_focus(self):
        p = self.ws()["root_pane"]["pane_id"]
        self.req("pane.focus", {"pane_id": p})
        self.assertIn(("pane.focus", {"terminal": p[3:]}), self.fake.calls)

    def test_pane_send_input(self):
        p = self.ws()["root_pane"]["pane_id"]
        self.req("pane.send_input", {"pane_id": p, "text": "echo hi", "keys": ["enter"]})
        self.assertEqual(self.fake.calls[-1], ("terminal.send", {"terminal": p[3:], "text": "echo hi", "force": True}))
        with self.assertRaises(ERRORS) as cm:   # text without Enter: hc cannot do it
            self.req("pane.send_input", {"pane_id": p, "text": "half a line"})
        self.assertEqual(cm.exception.code, "unsupported")

    def test_pane_send_keys(self):
        p = self.ws()["root_pane"]["pane_id"]
        self.req("pane.send_keys", {"pane_id": p, "keys": ["ctrl+u"]})
        self.assertEqual(self.fake.calls[-1][1]["keys"], ["ctrl+u"])

    def test_pane_read(self):
        p = self.ws()["root_pane"]["pane_id"]
        for i in range(5):
            self.req("pane.send_input", {"pane_id": p, "text": f"line{i}", "keys": ["enter"]})
        text = self.req("pane.read", {"pane_id": p, "lines": 2})["read"]["text"]
        self.assertEqual(text, "line3\nline4")

    def test_pane_process_info(self):
        p = self.ws()["root_pane"]["pane_id"]
        t = self.fake.terms[p[3:]]
        inner = t["pid"] + 1   # app wrapper zsh -> inner login zsh (the one people type into)
        self.fake.ps[inner] = (t["pid"], ["/bin/zsh", "-l"])
        t["foreground"] = {"pid": inner, "name": "zsh", "argv": ["/bin/zsh", "-l"], "cwd": "/tmp"}
        info = self.req("pane.process_info", {"pane_id": p})["process_info"]
        self.assertEqual(info["shell_pid"], inner)
        self.assertEqual(info["foreground_processes"][0]["pid"], inner)
        self.assertEqual(info["foreground_processes"][0]["name"], "zsh")
        # a shell SCRIPT running in it (agentctl is bash) is a command, not the shell
        self.fake.ps[inner + 1] = (inner, ["bash", "/x/bin/agentctl", "team", "init"])
        t["foreground"] = {"pid": inner + 1, "name": "bash", "argv": ["bash", "/x/bin/agentctl"], "cwd": "/tmp"}
        info = self.req("pane.process_info", {"pane_id": p})["process_info"]
        self.assertEqual((info["shell_pid"], info["foreground_process_group_id"]), (inner, inner + 1))
        self.assertTrue(hb.interactive_shell(["zsh", "-ic", "claude; exec zsh -i"]))
        self.assertFalse(hb.interactive_shell(["/bin/sh", "-c", "cd x"]))

    def test_pane_report_metadata(self):
        p = self.ws()["root_pane"]["pane_id"]
        self.req("pane.report_metadata", {"pane_id": p, "source": "agentctl", "title": "T01",
                                          "display_agent": "claude-code/sonnet", "tokens": {"ticket": "TASK-1"}})
        info = self.req("pane.get", {"pane_id": p})["pane"]
        self.assertEqual((info["tokens"], info["display_agent"]), ({"ticket": "TASK-1"}, "claude-code/sonnet"))

    def test_pane_report_agent_session(self):
        made, p = self.started_agent()
        self.req("pane.report_agent_session", {"pane_id": p, "source": "herdr:claude", "agent": "claude",
                                               "agent_session_id": "sid-2"})
        self.assertEqual(self.req("pane.get", {"pane_id": p})["pane"]["agent_session"]["value"], "sid-2")

    # --------------------------------------------------------------- agents
    def test_agent_start(self):
        made, p = self.started_agent()
        self.assertTrue(self.fake.screen[p[3:]][-1].startswith("command claude --session-id sid-1"))
        pane = self.req("pane.get", {"pane_id": p})["pane"]
        self.assertEqual((pane["agent"], pane["agent_status"], pane["agent_session"]["value"]),
                         ("claude", "idle", "sid-1"))

    def test_agent_start_blocked_is_agent_not_ready(self):
        p = self.ws()["root_pane"]["pane_id"]
        orig = self.fake.hc

        def hc(method, params, timeout=30.0):
            r = orig(method, params, timeout)
            if method == "terminal.send":
                self.fake.set_status(params["terminal"], "blocked")
            return r
        self.fake.hc = hc
        with self.assertRaises(ERRORS) as cm:
            self.req("agent.start", {"name": "w1", "kind": "claude", "pane_id": p, "timeout_ms": 2000})
        self.assertEqual(cm.exception.code, "agent_not_ready")

    def test_agent_list(self):
        self.started_agent()
        agents = self.req("agent.list")["agents"]
        self.assertEqual([a["name"] for a in agents], ["w1"])

    def test_agent_get(self):
        made, p = self.started_agent()
        self.assertEqual(self.req("agent.get", {"target": "w1"})["agent"]["pane_id"], p)
        with self.assertRaises(ERRORS) as cm:
            self.req("agent.get", {"target": made["root_pane"]["pane_id"] + "x"})
        self.assertEqual(cm.exception.code, "agent_not_found")

    def test_agent_focus(self):
        self.started_agent()
        self.req("agent.focus", {"target": "w1"})
        self.assertIn("agent.focus", [c for c, _ in self.fake.calls])

    def test_agent_prompt(self):
        made, p = self.started_agent()
        r = self.req("agent.prompt", {"target": "w1", "text": "do it",
                                      "wait": {"until": ["idle", "done", "blocked"], "timeout_ms": 3000}},
                     timeout=10)
        self.assertEqual(r["agent"]["agent_status"], "idle")
        self.assertEqual(self.fake.screen[p[3:]][-1], "do it")

    def test_agent_prompt_refuses_over_dialog(self):
        made, p = self.started_agent()
        self.fake.set_status(p[3:], "blocked")
        with self.assertRaises(ERRORS) as cm:
            self.req("agent.prompt", {"target": "w1", "text": "x"})
        self.assertEqual(cm.exception.code, "agent_blocked")

    def test_agent_prompt_to_shell_pane_is_agent_not_found(self):
        # surface.send_text falls back to raw input on exactly this code
        p = self.ws()["root_pane"]["pane_id"]
        with self.assertRaises(ERRORS) as cm:
            self.req("agent.prompt", {"target": p, "text": "x"})
        self.assertEqual(cm.exception.code, "agent_not_found")

    def test_agent_wait(self):
        made, p = self.started_agent()
        self.fake.set_status(p[3:], "working")
        threading.Timer(0.3, self.fake.set_status, (p[3:], "done")).start()
        r = self.req("agent.wait", {"target": "w1", "until": ["idle", "done"], "timeout_ms": 5000}, timeout=10)
        self.assertEqual(r["agent"]["agent_status"], "done")
        self.fake.set_status(p[3:], "working")
        with self.assertRaises(ERRORS) as cm:
            self.req("agent.wait", {"target": "w1", "until": ["idle"], "timeout_ms": 300}, timeout=10)
        self.assertEqual(cm.exception.code, "timeout")

    def test_agent_send_keys(self):
        made, p = self.started_agent()
        self.req("agent.send_keys", {"target": "w1", "keys": ["esc"]})
        self.assertEqual(self.fake.screen[p[3:]][-1], "<keys esc>")

    def test_agent_view_set_is_unsupported(self):
        for m in ("agent.view.set", "agent.view.clear"):
            with self.assertRaises(ERRORS) as cm:
                self.req(m, {"source": "agentctl"})
            self.assertEqual(cm.exception.code, "unsupported")

    # --------------------------------------------------------------- events
    def test_events_wait(self):
        made, p = self.started_agent()
        threading.Timer(0.3, self.fake.set_status, (p[3:], "blocked")).start()
        r = self.req("events.wait", {"match_event": {"event": "pane_agent_status_changed", "pane_id": p,
                                                     "agent_status": "blocked"}, "timeout_ms": 5000}, timeout=10)
        self.assertEqual(r["event"]["data"]["agent_status"], "blocked")

    def test_events_subscribe(self):
        made, p = self.started_agent()
        got = []
        subs = [{"type": "pane.agent_status_changed", "pane_id": p}, {"type": "pane.closed", "pane_id": p}]
        stream = self.c.subscribe(subs, timeout=10)

        def drive():
            time.sleep(0.4)
            self.fake.set_status(p[3:], "working")
            time.sleep(0.4)
            self.fake.terms[p[3:]]["state"] = "finished"
            self.fake.notify()
        threading.Thread(target=drive, daemon=True).start()
        for ev in stream:
            got.append(ev)
            if ev["event"] == "pane_closed":
                break
        self.assertEqual([e["event"] for e in got], ["pane_agent_status_changed", "pane_closed"])
        self.assertEqual(got[0]["data"]["agent_status"], "working")

    def test_events_subscribe_rejects_other_types(self):
        with self.assertRaises(ERRORS) as cm:
            next(self.c.subscribe([{"type": "workspace.created"}], timeout=5))
        self.assertEqual(cm.exception.code, "unsupported")


if __name__ == "__main__":
    unittest.main()
