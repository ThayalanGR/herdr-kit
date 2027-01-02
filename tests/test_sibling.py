"""Exercise the installed CLI contract with local simulated Herdr tools only."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SESSION = "ab123456-1234-5678-abcd-123456789abc"
FAKE = r'''
import json, os, sys
from pathlib import Path
home = Path.home()
log = home / "launch"
case = os.environ.get("CASE")
args = sys.argv[1:]
def output(value):
    print(json.dumps(value))
    sys.exit()
if Path(sys.argv[0]).name == "herdr-app":
    if args[0] == "ls":
        tabs = [dict(id="tb1", name="lead", terminals=[dict(terminal="t1")])]
        if log.exists() or case == "duplicate":
            tabs.append(dict(id="tb2", name="Research", terminals=[dict(terminal="t2")]))
        output(dict(spaces=[dict(id="sp1", name="Kit", tabs=tabs)]))
    assert args[:2] == ["do","tab.new"]
    assert args[args.index("--focus")+1] == "false"
    assert args[args.index("--space")+1] == "sp1"
    with log.open("x") as f:
        f.write(args[args.index("--argv")+1])
    output(dict(terminal="t2",tab="tb2",space="sp1"))
if args[0]=="ls":
    output(dict(terminals=[dict(state="live",agent="claude-code",address="t8")] if case=="live" else []))
if args == ["get","t8"]:
    output(dict(argv=["claude","--resume",os.environ["UUID"]]))
if args == ["get","t2"]:
    argv = json.loads(log.read_text())
    app = "claude-code" if argv[0].endswith("/claude") else "codex"
    if case=="lost": argv = argv[:1]
    if case=="node": argv = ["node", *argv]
    output(dict(address="t2",parent=None,state="live",cwd=str(home),turn=0,
                foreground=dict(argv=argv),status=dict(app=app,state="blocked" if case=="blocked" else "idle")))
if args[0]=="read":
    print("auto mode on" if case=="auto" else "  ⏵⏵ bypass permissions on (shift+tab to cycle)")
elif args[0]=="send":
    assert args[1:6] == ["--json","--if","idle","t2","--"]
    with (home/"sent").open("x") as f:
        f.write(args[-1])
    output(dict(started=case!="unsent"))
else:
    sys.exit(2)
'''


class SiblingTest(unittest.TestCase):
    def launch(self, provider, *args, case="", menu=None):
        tmp = tempfile.TemporaryDirectory(prefix="kit sibling ")
        self.addCleanup(tmp.cleanup)
        self.home = home = Path(tmp.name).resolve()
        tools = home / ".local/bin"
        tools.mkdir(parents=True)
        if case=="running":
            # This test process stands in for a Claude outside Herdr, started without the ID.
            started = subprocess.run(["ps","-o","lstart=","-p",str(os.getpid())],capture_output=True,text=True,
                                     env=dict(os.environ,TZ="UTC",LC_ALL="C")).stdout
            (home/".claude/sessions").mkdir(parents=True)
            (home/f".claude/sessions/{os.getpid()}.json").write_text(json.dumps(
                dict(sessionId=SESSION,procStart=started)))
        for name in ("hc","herdr-app","claude","codex"):
            path = tools / name
            path.write_text("#!/usr/bin/env python3\n" + FAKE)
            path.chmod(0o700)
        if menu is not None:
            config = home / ".config/herdr-app/programs.json"
            config.parent.mkdir(parents=True)
            config.write_text(json.dumps({"programs":{provider:{"run":menu}}}))
        return subprocess.run([ROOT/"bin/hc-visible","--sibling",provider,"Research",home,*args],
                              env=dict(os.environ,HOME=str(home),HC_TERMINAL_ID="t1",CASE=case,UUID=SESSION,
                                       HC_SESSION="synthetic",HC_SOCKET=str(home/"mock.sock")),
                              timeout=10,capture_output=True,text=True)

    def test_new_and_resume_for_both_providers(self):
        for provider, flags in [("claude",["--dangerously-skip-permissions"]),
                                ("codex",["--no-daemon","--dangerously-bypass-approvals-and-sandbox"])]:
            r = self.launch(provider,"check only",menu=[provider,*flags])
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(json.loads((self.home/"launch").read_text())[1:],flags)
            self.assertEqual((self.home/"sent").read_text(),"check only")
            self.assertIn("Independent session with no parent",r.stdout)
            if provider=="codex":
                self.assertIn("unconfirmed",r.stderr)
            else:
                self.assertIn("bypass permissions on",r.stdout)
            r = self.launch(provider,"--resume",SESSION)
            self.assertEqual(r.returncode,0,r.stderr)
            self.assertEqual(json.loads((self.home/"launch").read_text())[1:],
                             flags+["--resume" if provider=="claude" else "resume",SESSION])
            self.assertFalse((self.home/"sent").exists())

    def test_agent_running_under_an_interpreter(self):
        result = self.launch("claude","task",case="node")
        self.assertEqual(result.returncode,0,result.stderr)
        self.assertEqual((self.home/"sent").read_text(),"task")

    def test_preflight_stops_before_opening(self):
        for args, kw in [(("--resume","latest"),{}), (("--resume",SESSION),dict(case="live")),
                         (("--resume",SESSION),dict(case="running")),
                         (("task","--resume",SESSION),{}), ((),dict(case="duplicate")),
                         ((),dict(menu=["claude"]))]:
            result = self.launch("claude",*args,**kw)
            self.assertNotEqual(result.returncode,0)
            self.assertFalse((self.home/"launch").exists())

    def test_no_input_for_unverified_claude(self):
        for case in ("auto","lost","blocked"):
            result = self.launch("claude","task",case=case)
            self.assertNotEqual(result.returncode,0)
            self.assertTrue((self.home/"launch").exists())
            self.assertFalse((self.home/"sent").exists())

    def test_uncertain_delivery_never_retried(self):
        result = self.launch("claude","task",case="unsent")
        self.assertNotEqual(result.returncode,0)
        self.assertIn("First turn unconfirmed",result.stderr)
        self.assertEqual((self.home/"sent").read_text(),"task")
