"""Exercise recording and reopening with simulated Herdr, Claude and Codex tools."""
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
CLAUDE = "ab123456-1234-5678-abcd-123456789abc"
CODEX = "01a28257-3dda-7670-a618-408b86fabbc1"
OTHER = "01a28257-3dda-7670-a618-000000000000"
FULL = {"claude": ["--dangerously-skip-permissions"],
        "codex": ["--no-daemon", "--dangerously-bypass-approvals-and-sandbox"]}
# world.json holds terminals, process start times and Codex locks.
FAKE = r'''
import json, os, shlex, sys
from pathlib import Path
home = Path.home()
world = json.loads((home / "world.json").read_text())
name, args = Path(sys.argv[0]).name, sys.argv[1:]
with (home / "calls").open("a") as f:
    f.write(json.dumps([name, *args]) + "\n")
if name == "ps":
    if "-axo" in args:
        for pid, comm in world.get("comm", {}).items(): print(pid, comm)
    else:
        for pid in args[-1].split(","):
            if pid in world["ps"]: print(pid, world["ps"][pid])
elif name == "lsof":
    for pid in args[args.index("-p") + 1].split(","):
        print("p" + pid)
        for s in world["locks"].get(pid, []): print(f"n{home}/.codex/thread-writer-locks/{s}.lock")
    sys.exit(1)
elif args[0] == "ls":
    if world.get("restore_after") and (home / "seen").exists():
        t = world["terminals"]["t1"]
        t["pid"] = pid = world.pop("restore_after")
        t["foreground"] = dict(pid=pid, argv=["-zsh"], cwd=t["cwd"])
        (home / "world.json").write_text(json.dumps(world))
        (home / "seen").unlink()
    elif world.get("restore_after"):
        (home / "seen").touch()
    print(json.dumps({"terminals": [dict(address=a, state="live") for a in world["terminals"]]}))
elif args[0] == "get":
    print(json.dumps(world["terminals"][args[1]]))
elif args[0] == "send" and world.get("case") != "stuck":
    t = world["terminals"][args[1]]
    argv = shlex.split(args[2].split(" && ")[-1])
    app = "claude-code" if argv[0].endswith("/claude") else "codex"
    t["foreground"] = dict(pid=9000, argv=argv, cwd=t["cwd"])
    t["status"] = dict(app=app, state=world.get("state", "idle"))
    if world.get("late"):
        world["comm"] = {"800": "codex"}
        world["locks"]["800"] = [world["late"]]
    (home / "world.json").write_text(json.dumps(world))
'''


class RelightTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="kit ", dir="/tmp")
        self.addCleanup(tmp.cleanup)
        self.home = home = Path(tmp.name).resolve()
        tools = home / ".local/bin"
        self.data = home / ".local/share/herdr-kit"
        self.work = home / "work folder"
        for folder in (tools, self.data, self.work, home / ".claude/sessions", home / ".claude/projects/p",
                       home / ".codex/sessions/2026/12/17"):
            folder.mkdir(parents=True)
        for name in ("hc", "ps", "lsof", "claude", "codex"):
            (tools / name).write_text("#!/usr/bin/env python3\n" + FAKE)
            (tools / name).chmod(0o700)
        (home / f".claude/projects/p/{CLAUDE}.jsonl").touch()
        (home / f".codex/sessions/2026/12/17/rollout-x-{CODEX}.jsonl").touch()
        self.core = socket.socket(socket.AF_UNIX)
        self.addCleanup(self.core.close)
        self.core.bind(str(home / "s"))
        self.core.listen(8)
        self.env = dict(os.environ, HOME=str(home), PATH=f"{tools}:{os.environ['PATH']}", HC_SOCKET=str(home / "s"),
                        HERDR_KIT_RELIGHT_WAIT="0.5")
        self.env.pop("HC_TERMINAL_ID", None)
        self.world = {"terminals": {}, "ps": {}, "locks": {}}

    def run_tool(self, action, code=0):
        (self.home / "world.json").write_text(json.dumps(self.world))
        (self.home / "calls").write_text("")
        r = subprocess.run([ROOT / "bin/hc-relight", action], env=self.env, capture_output=True, text=True, timeout=15)
        self.assertEqual(r.returncode, code, r.stdout + r.stderr)
        self.world = json.loads((self.home / "world.json").read_text())
        self.calls = [json.loads(line) for line in (self.home / "calls").read_text().splitlines()]
        self.sent = [c[2:] for c in self.calls if c[:2] == ["hc", "send"]]
        return r.stdout + r.stderr

    def store(self):
        path = self.data / "relight.json"
        return json.loads(path.read_text()) if path.exists() else {}

    def agent(self, address, provider, session, flags=None, pid=100, created=1):
        flags = FULL[provider] if flags is None else flags
        front = pid + 1
        self.world["ps"].update({str(pid): "Mon Dec  7 01:00:00 2026", str(front): "Mon Dec  7 02:00:00 2026"})
        app = {"claude": "claude-code", "codex": "codex"}[provider]
        self.world["terminals"][address] = dict(
            address=address, state="live", pid=pid, created_ms=created, cwd=str(self.work), labels={"where": address},
            status=dict(app=app, state="idle"), foreground=dict(pid=front, argv=[provider, *flags], cwd=str(self.work)))
        if provider == "claude":
            (self.home / f".claude/sessions/{front}.json").write_text(json.dumps(
                dict(sessionId=session, cwd=str(self.work), procStart="Mon Dec 7 02:00:00 2026")))
        else:
            self.world["locks"][str(front)] = [session]

    def shell(self, address, pid=None):
        """The agent is gone. A new pid means Core restored the terminal."""
        t = self.world["terminals"][address]
        self.world["ps"].pop(str(t["foreground"]["pid"]), None)
        self.world["locks"].pop(str(t["foreground"]["pid"]), None)
        if pid:
            self.world["ps"].pop(str(t["pid"]), None)
            self.world["ps"][str(pid)] = "Mon Dec 28 01:00:00 2026"
            t["pid"] = pid
        t.update(status=None, foreground=dict(pid=t["pid"], argv=["-zsh"], cwd=str(self.work)))

    def both(self):
        self.agent("t1", "claude", CLAUDE, pid=100, created=1)
        self.agent("t2", "codex", CODEX, pid=200, created=2)
        self.run_tool("record")

    def reboot(self):
        self.shell("t1", 500)
        self.shell("t2", 600)

    def test_restart_reopens_each_conversation_once(self):
        self.both()
        path = self.data / "relight.json"
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.reboot()
        self.run_tool("record")  # A recording after the restart keeps the lost agents.
        self.assertEqual({k: v["session"] for k, v in self.store().items()}, {"t1": CLAUDE, "t2": CODEX})
        self.assertIn("with full access", self.run_tool("status"))
        self.assertEqual(self.sent, [])
        self.assertIn("Reopened 2", self.run_tool("open"))
        tools = self.home / ".local/bin"
        self.assertEqual(self.sent, [
            ["t1", f"'{tools}/claude' --dangerously-skip-permissions --resume {CLAUDE}"
             if " " in str(tools) else f"{tools}/claude --dangerously-skip-permissions --resume {CLAUDE}"],
            ["t2", f"'{tools}/codex' --no-daemon --dangerously-bypass-approvals-and-sandbox"
             f" -c check_for_update_on_startup=false resume {CODEX}"]])
        self.assertIn("Nothing to reopen", self.run_tool("open"))
        self.assertEqual(self.sent, [])

    def test_access_is_never_raised(self):
        self.agent("t1", "claude", CLAUDE, flags=[], pid=100)
        self.agent("t2", "codex", CODEX, flags=["--yolo"], pid=200, created=2)
        self.run_tool("record")
        self.reboot()
        self.run_tool("open")
        self.assertNotIn("--dangerously", self.sent[0][1])
        self.assertIn("--dangerously", self.sent[1][1])

    def test_restricted_agents_are_never_loosened(self):
        full = FULL["codex"]
        cases = [("claude", ["--permission-mode", "plan"], True), ("claude", FULL["claude"] + ["--disallowedTools=Bash"], True),
                 ("claude", ["--model", "opus", "-c", "do a - b"], False), ("codex", ["-s", "read-only"], True),
                 ("codex", ["-c", 'sandbox_mode="read-only"'], True), ("codex", full + ["-p", "strict"], True),
                 ("codex", full + ["-c", "check_for_update_on_startup=false", "resume", CODEX], False)]
        for provider, flags, skipped in cases:
            with self.subTest(flags=flags):
                self.world["terminals"].clear()
                (self.data / "relight.json").unlink(missing_ok=True)
                self.agent("t1", provider, CLAUDE if provider == "claude" else CODEX, flags=flags)
                self.run_tool("record")
                self.shell("t1", 500)
                self.assertEqual("custom options" in self.run_tool("open"), skipped)
                self.assertEqual(len(self.sent), 0 if skipped else 1)

    def test_lost_conversations_expire_or_move(self):
        self.both()
        self.reboot()
        self.run_tool("record")
        self.agent("t3", "claude", CLAUDE, pid=300, created=3)  # Continued in a new tab.
        store = self.store()
        store["t2"]["lost"] -= 7 * 86400
        (self.data / "relight.json").write_text(json.dumps(store))
        self.run_tool("record")
        self.assertEqual(set(self.store()), {"t3"})

    def test_conversation_opened_meanwhile_is_not_duplicated(self):
        self.both()
        self.reboot()
        self.world["late"] = CODEX  # Opened by hand while t1 starts.
        self.assertIn("Nothing sent", self.run_tool("open", code=1))
        self.assertEqual([s[0] for s in self.sent], ["t1"])

    def test_closed_agents_stay_closed(self):
        self.both()
        self.shell("t1")
        self.run_tool("record")
        self.assertIn("ended", self.store()["t1"])  # Could still be a shutdown.
        store = self.store()
        store["t1"]["ended"] = int(time.time()) - 61
        (self.data / "relight.json").write_text(json.dumps(store))
        self.run_tool("record")
        self.assertEqual(set(self.store()), {"t2"})

    def test_agent_stopped_by_shutdown_is_kept(self):
        self.both()
        self.shell("t1")
        self.run_tool("record")
        self.shell("t1", 500)
        self.run_tool("record")
        self.run_tool("open")
        self.assertEqual([s[0] for s in self.sent], ["t1"])

    def test_missing_terminal_is_kept_until_recovered(self):
        self.both()
        lost = self.world["terminals"].pop("t1")
        self.run_tool("record")
        self.assertIn("gone", self.store()["t1"])
        self.world["terminals"]["t1"] = lost
        self.shell("t1", 500)
        self.run_tool("record")
        self.assertNotIn("gone", self.store()["t1"])
        self.world["terminals"]["t1"]["created_ms"] = 99  # A different terminal reused the address.
        self.run_tool("record")
        self.assertNotIn("t1", self.store())

    def test_waits_for_core_to_restore_a_tab(self):
        self.both()
        # Not started yet, a dead process Core has not noticed, or no foreground reading.
        for pid, front in ((None, None), (404, dict(pid=404, argv=["claude"])), (500, None)):
            with self.subTest(pid=pid):
                self.shell("t1", 500)
                self.world["terminals"]["t1"].update(pid=pid, foreground=front)
                self.world["restore_after"] = 500
                self.assertIn("Ready t1", self.run_tool("status"))

    def test_unproven_conversation_is_not_recorded(self):
        self.agent("t1", "claude", CLAUDE)
        self.agent("t2", "codex", CODEX, pid=200)
        self.world["locks"]["201"] = [CODEX, OTHER]
        info = self.home / ".claude/sessions/101.json"
        info.write_text(info.read_text().replace("02:00", "03:00"))  # Left by an earlier process.
        self.run_tool("record")
        self.assertEqual(self.store(), {})
        self.world["terminals"]["t2"]["foreground"]["argv"] += ["resume", CODEX]
        self.run_tool("record")
        self.assertEqual(self.store()["t2"]["session"], CODEX)

    def test_skips_tabs_in_use_and_live_conversations(self):
        self.both()
        self.reboot()
        self.world["terminals"]["t1"]["foreground"] = dict(pid=700, argv=["vim"], cwd=str(self.work))
        self.world["comm"] = {"800": "/opt/codex"}  # Opened outside Herdr.
        self.world["locks"]["800"] = [CODEX]
        out = self.run_tool("open")
        self.assertIn("busy running vim", out)
        self.assertIn("already open elsewhere", out)
        self.assertEqual(self.sent, [])

    def test_deleted_conversation_and_folder(self):
        self.both()
        self.reboot()
        (self.home / f".claude/projects/p/{CLAUDE}.jsonl").unlink()
        store = self.store()
        store["t2"]["cwd"] = str(self.home / "removed")
        (self.data / "relight.json").write_text(json.dumps(store))
        out = self.run_tool("open")
        self.assertIn("no saved conversation", out)
        self.assertIn("folder is missing", out)
        self.assertEqual(self.sent, [])

    def test_current_tab_and_other_folder(self):
        self.both()
        self.reboot()
        self.env["HC_TERMINAL_ID"] = "t1"
        self.world["terminals"]["t2"]["foreground"]["cwd"] = str(self.home)
        out = self.run_tool("open")
        self.assertIn(f"--resume {CLAUDE}", out)
        self.assertEqual([s[0] for s in self.sent], ["t2"])
        self.assertTrue(self.sent[0][1].startswith(f"cd '{self.work}' && "), self.sent)

    def test_unconfirmed_start_is_reported_and_others_continue(self):
        self.both()
        self.reboot()
        self.world["case"] = "stuck"
        out = self.run_tool("open", code=1)
        self.assertEqual(out.count("startup unconfirmed"), 2)
        self.assertEqual(len(self.sent), 2)
        self.world.update(case=None, state="blocked")
        self.assertIn("needs your attention", self.run_tool("open", code=1))

    def test_recorder_never_starts_a_stopped_core(self):
        self.core.close()
        self.run_tool("record")
        self.assertEqual(self.calls, [])
        self.assertEqual(self.store(), {})

    def test_damaged_store_is_replaced(self):
        (self.data / "relight.json").write_text("{")
        self.assertIn("Nothing to reopen", self.run_tool("status"))
        self.both()
        self.assertEqual(len(self.store()), 2)


if __name__ == "__main__":
    unittest.main()
