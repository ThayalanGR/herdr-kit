import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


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

    def launch(self, scenario, *flags):
        return subprocess.run([ROOT / "bin/hc-visible", *flags, "review", self.home, "check", "task"],
                              env={**os.environ, "HOME": str(self.home), "HC_TERMINAL_ID": "t1",
                                   "SCENARIO": scenario}, capture_output=True, text=True, timeout=6)

    def test_attach_before_delivery(self):
        result = self.launch("delayed", "--handoff")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue((self.home / "restored").exists())
        self.assertIn("--outlive-parent", (self.home / "run").read_text())
        self.assertEqual(json.loads(result.stdout.splitlines()[0])["terminal"], "t2")

    def test_undelivered_task_stays_visible(self):
        result = self.launch("blocked")
        self.assertNotEqual(result.returncode, 0)
        self.assertTrue((self.home / "attached").exists())
        self.assertIn("startup dialog", result.stderr)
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
    if [[ $SCENARIO == blocked ]]; then
      echo '{"address":"t2","first_message":{"sent":false,"reason":"startup dialog"}}'
    else
      echo '{"address":"t2","first_message":{"sent":true}}'
    fi ;;
  get)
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
if [[ $SCENARIO == failed ]]; then space=s2; fi
if [[ -s space ]]; then space=$(cat space); fi
case "$1 ${2-}" in
  "ls ")
    if [[ -f redirected ]]; then
      echo '{"spaces":[{"id":"s2","name":"Other","tabs":[{"id":"tb2","terminals":[{"terminal":"t2"}]}]}]}'
    else
      echo '{"spaces":[{"id":"s1","name":"Demo","tabs":[
        {"id":"tb1","active":true,"terminals":[{"terminal":"t1"}]},
        {"id":"tb2","name":"review","terminals":[{"terminal":"t2"}]}]}]}'
    fi ;;
  "status ")
    tab=tb1
    if [[ -f attached && ! -f restored ]]; then tab=tb2; fi
    jq -n --arg space "$space" --arg tab "$tab" '{space:$space,tab:$tab}' ;;
  "do space.select") echo "$4" > space ;;
  "do terminal.keep")
    if [[ $SCENARIO == failed ]]; then exit 9; fi
    if [[ $SCENARIO == lag && ! -f lagged ]]; then
      touch lagged
      echo '{"error":"no running terminal t2"}'
      exit 1
    fi
    if [[ $SCENARIO == switched && ! -f parked ]]; then touch redirected; fi
    touch attached
    echo '{"tab":"tb2"}' ;;
  "do terminal.park") mv redirected parked ;;
  "do tab.select") touch restored ;;
  *) exit 2 ;;
esac
"""
