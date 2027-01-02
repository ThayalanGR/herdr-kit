import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SESSION = "ab123456-1234-5678-abcd-123456789abc"


class VisibleTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="kit visible ")
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        tools = self.home / ".local/bin"
        tools.mkdir(parents=True)
        (tools / "jq").symlink_to(shutil.which("jq"))
        for name, body in {"hc": CORE, "herdr-app": APP}.items():
            path = tools / name
            path.write_text('#!/bin/bash\nset -eu\ncd "$HOME"\n' + body)
            path.chmod(0o700)

    def launch(self, scenario, *flags, args=("check", "task")):
        return subprocess.run([ROOT / "bin/hc-visible", *flags, "review", self.home, *args],
                              env={**os.environ, "HOME": str(self.home), "HC_TERMINAL_ID": "t1",
                                   "SCENARIO": scenario, "SESSION_ID": SESSION}, capture_output=True, text=True, timeout=6)

    def test_attach_before_delivery(self):
        result = self.launch("delayed", "--handoff")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.home / "restored").exists())
        self.assertIn("--outlive-parent", (self.home / "run").read_text())
        self.assertNotIn("HC-REPORT", (self.home / "run").read_text())
        self.assertNotIn("Do not start other agents", (self.home / "run").read_text())
        self.assertNotIn("hc read t2", result.stderr)
        self.assertEqual(json.loads(result.stdout.splitlines()[0])["terminal"], "t2")

    def test_worker_has_socket_independent_return_path(self):
        result = self.launch("delayed")
        self.assertEqual(result.returncode, 0, result.stderr)
        launch = (self.home / "run").read_text()
        self.assertIn("hc send t1", launch)
        self.assertIn("HC-REPORT", launch)
        self.assertIn("Do not start other agents", launch)
        # Core resolves permissions from the named template, never from the task text.
        self.assertNotIn("--dangerously", launch)
        self.assertIn("hc wait t2", result.stderr)
        self.assertIn("hc read t2 --lines 20", result.stderr)
        self.assertEqual(len(launch.splitlines()), 1)

    def resume(self, scenario, provider="claude", session=SESSION):
        for name in ("claude", "codex"):
            path = self.home / ".local/bin" / name
            path.write_text("#!/bin/sh\n")
            path.chmod(0o700)
        return self.launch(scenario, "--handoff", "--resume", session, args=(provider,))

    def test_handoff_resumes_a_conversation_under_the_parent(self):
        for provider, tail in (("claude", f"claude --dangerously-skip-permissions --resume {SESSION}"),
                               ("codex", "codex --no-daemon --dangerously-bypass-approvals-and-sandbox "
                                         f"resume {SESSION}")):
            with self.subTest(provider=provider):
                self.setUp()
                result = self.resume("resume", provider)
                self.assertEqual(result.returncode, 0, result.stderr)
                launch = (self.home / "run").read_text()
                self.assertIn("--outlive-parent --parent t1", launch)
                self.assertIn("hybrid.mode=handoff", launch)
                self.assertTrue(launch.rstrip().endswith("/" + tail), launch)
                self.assertEqual(len(launch.splitlines()), 1)
                self.assertTrue((self.home / "restored").exists())
                self.assertEqual(json.loads(result.stdout.splitlines()[-1])["parent"], "t1")

    def test_handoff_resume_refuses_before_launch(self):
        for scenario, session in (("open", SESSION), ("resume", "latest")):
            with self.subTest(scenario=scenario, session=session):
                self.assertNotEqual(self.resume(scenario, session=session).returncode, 0)
                self.assertFalse((self.home / "run").exists())
        for flags, args in ((("--resume", SESSION), ("claude",)),
                            (("--handoff", "--resume", SESSION), ("claude", "task")),
                            (("--handoff", "--resume", SESSION), ("claude-lead",))):
            with self.subTest(flags=flags, args=args):
                result = self.launch("resume", *flags, args=args)
                self.assertEqual(result.returncode, 2)
                self.assertIn("Usage", result.stderr)
                self.assertFalse((self.home / "run").exists())

    def test_handoff_resume_waits_its_turn(self):
        lock = self.home / ".cache/herdr-kit/sibling.lock"
        lock.parent.mkdir(parents=True)
        with lock.open("a") as guard:
            fcntl.flock(guard, fcntl.LOCK_EX)
            result = self.resume("resume")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("still opening", result.stderr)
        self.assertFalse((self.home / "run").exists())
        # A launch holds the lock through startup, not only for the first check.
        self.assertEqual(self.resume("resume-locked").returncode, 0)
        self.assertEqual((self.home / "locked").read_text().strip(), "held")

    def test_handoff_resume_reports_missing_permissions(self):
        result = self.resume("resume-auto")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("bypass indicator missing", result.stderr)
        self.assertIn("hc read t2", result.stderr)

    def test_undelivered_task_stays_visible(self):
        result = self.launch("blocked")
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((self.home / "attached").exists())
        self.assertIn("startup dialog", result.stderr)
        self.assertNotIn("hc wait t2", result.stderr)
        self.assertIn("hc read t2", result.stderr)

    def test_desktop_learns_about_new_terminal_late(self):
        result = self.launch("lag")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.home / "lagged").exists())
        self.assertEqual(len((self.home / "run").read_text().splitlines()), 1)

    def test_failed_attachment_restores_original_space(self):
        result = self.launch("failed")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.home / "space").read_text().strip(), "s2")
        self.assertIn("hc read t2", result.stderr)

    def test_restores_tab_then_workspace(self):
        result = self.launch("cross-space")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.home / "changes").read_text().splitlines(),
                         ["space s1", "tab tb1", "space s2"])

    def test_failed_layout_verification_restores_focus(self):
        result = self.launch("layout-error")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.home / "changes").read_text().splitlines(),
                         ["space s1", "tab tb1", "space s2"])

    def test_does_not_restore_over_new_workspace_focus(self):
        result = self.launch("user-focus")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.home / "changes").read_text().splitlines(), ["space s1"])

    def test_displaced_worker_fails_final_verification(self):
        result = self.launch("moved-after-delivery")
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((self.home / "restored").exists())

    def test_wrong_space_reuses_same_terminal(self):
        result = self.launch("switched")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.home / "parked").exists())
        self.assertEqual(len((self.home / "run").read_text().splitlines()), 1)

    def test_existing_name_is_never_attached(self):
        result = self.launch("collision")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse((self.home / "attached").exists())


CORE = r"""
case $1 in
  templates) echo '{"templates":[{"name":"check"}]}' ;;
  run)
    echo "$@" >> run
    if [[ $SCENARIO == collision ]]; then exit 1; fi
    for flag in "$@"; do
      if [[ $flag == hybrid.launch=* ]]; then echo "${flag#*=}" > launch; fi
    done
    if [[ $SCENARIO == delayed ]]; then
      for i in {1..50}; do [[ ! -f attached ]] || break; sleep .02; done
      [[ -f attached ]] || exit 1
    fi
    if [[ $SCENARIO == moved-after-delivery ]]; then
      for i in {1..50}; do [[ ! -f restored ]] || break; sleep .02; done
      [[ -f restored ]] || exit 1
      touch redirected
    fi
    if [[ $SCENARIO == resume* ]]; then
      while [[ $1 != -- ]]; do shift; done
      shift
      jq -nc '$ARGS.positional' --args -- "$@" > argv
      echo '{"address":"t2","first_message":null}'
    elif [[ $SCENARIO == blocked ]]; then
      echo '{"address":"t2","first_message":{"sent":false,"reason":"startup dialog"}}'
    else
      echo '{"address":"t2","first_message":{"sent":true}}'
    fi ;;
  ls)
    if [[ $SCENARIO == open ]]; then echo '{"terminals":[{"state":"live","agent":"claude-code","address":"t8"}]}'
    else echo '{"terminals":[]}'; fi ;;
  read)
    if [[ $SCENARIO == resume-locked ]]; then
      python3 -c 'import fcntl
try: fcntl.flock(open(".cache/herdr-kit/sibling.lock", "a"), fcntl.LOCK_EX | fcntl.LOCK_NB); print("free")
except BlockingIOError: print("held")' > locked
      SCENARIO=resume
    fi
    if [[ $SCENARIO == resume ]]; then echo '  ⏵⏵ bypass permissions on'; else echo 'auto mode on'; fi ;;
  get)
    if [[ $2 == t8 ]]; then echo '{"argv":["claude","--resume","'$SESSION_ID'"]}'; exit; fi
    if [[ -f argv ]]; then
      jq -n --arg token "$(cat launch)" --arg cwd "$HOME" --slurpfile argv argv '{address:"t2",name:"review",
        parent:"t1",state:"live",keep:true,cwd:$cwd,labels:{"hybrid.launch":$token,"herdr.tab":"tb2"},
        foreground:{argv:$argv[0]},
        status:{app:(if $argv[0][0]|endswith("/claude") then "claude-code" else "codex" end),state:"idle"}}'
      exit
    fi
    if [[ $SCENARIO == collision ]]; then echo old > launch; fi
    [[ -s launch ]] || exit 1
    jq -n --arg token "$(cat launch)" '{address:"t2",name:"review",parent:"t1",state:"live",keep:true,
      labels:{"hybrid.launch":$token,"herdr.tab":"tb2"},status:{app:"codex"}}' | {
      if [[ $SCENARIO == lag && ! -f attached ]]; then jq 'del(.labels["herdr.tab"])'; else cat; fi
    } ;;
  *) exit 2 ;;
esac
"""

APP = r"""
space=s1
case "$SCENARIO" in failed|cross-space|layout-error|user-focus) space=s2 ;; esac
if [[ -s space ]]; then space=$(cat space); fi
case "$1 ${2-}" in
  "ls ")
    if [[ $SCENARIO == layout-error && -f attached ]]; then exit 1; fi
    if [[ -f redirected ]]; then
      printf '%s\n' '{"spaces":[{"id":"s2","name":"Other","tabs":[{"id":"tb2","terminals":[{"terminal":"t2"}]}]},
        {"id":"s1","name":"Demo","tabs":[{"id":"tb1","active":true,"terminals":[{"terminal":"t1"}]}]}]}'
    else
      echo '{"spaces":[{"id":"s1","name":"Demo","tabs":[
        {"id":"tb1","active":true,"terminals":[{"terminal":"t1"}]},
        {"id":"tb2","name":"review","terminals":[{"terminal":"t2"}]}]}]}'
    fi ;;
  "status ")
    tab=tb1
    if [[ $space == s2 ]]; then tab=tb3; fi
    if [[ -f attached && ! -f restored ]]; then tab=tb2; fi
    if [[ $SCENARIO == user-focus && -f attached ]]; then space=s3; tab=tb4; fi
    jq -n --arg space "$space" --arg tab "$tab" '{space:$space,tab:$tab}' ;;
  "do space.select") echo "space $4" >> changes; echo "$4" > space ;;
  "do terminal.keep")
    if [[ $SCENARIO == failed ]]; then exit 9; fi
    if [[ $SCENARIO == lag && ! -f lagged ]]; then
      touch lagged
      echo '{"error":"no running terminal t2"}'
      exit 1
    fi
    if [[ $SCENARIO == switched && ! -f parked ]]; then touch redirected; echo s2 > space; fi
    touch attached
    echo '{"tab":"tb2"}' ;;
  "do terminal.park") mv redirected parked; rm attached ;;
  "do tab.select") echo "tab $4" >> changes; touch restored ;;
  *) exit 2 ;;
esac
"""
