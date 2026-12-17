import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class SweepTest(unittest.TestCase):
    def sweep(self, scenario, *args):
        with tempfile.TemporaryDirectory(prefix="kit sweep ") as directory:
            home = Path(directory)
            tools = home / ".local/bin"
            tools.mkdir(parents=True)
            (tools / "jq").symlink_to(shutil.which("jq"))
            for name, body in {"hc": CORE, "herdr-app": APP}.items():
                path = tools / name
                path.write_text('#!/bin/bash\nset -eu\ncd "$HOME"\n' + body)
                path.chmod(0o700)
            result = subprocess.run([ROOT / "bin/hc-sweep", *args],
                                    env={**os.environ, "HOME": directory, "HC_TERMINAL_ID": "t1",
                                         "SCENARIO": scenario}, capture_output=True, text=True, timeout=5)
            actions = (home / "actions").read_text().splitlines() if (home / "actions").exists() else []
            return result, actions

    def test_listing_is_read_only(self):
        result, actions = self.sweep("live")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["address"], "t2")
        self.assertEqual(actions, [])

    def test_collects_only_verified_pane_and_worker_record(self):
        for scenario in ("live", "delayed"):
            with self.subTest(scenario=scenario):
                result, actions = self.sweep(scenario, "--collect", "t2")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(actions, ["close p2", "rm t2"])

    def test_collects_finished_worker_without_closing_pane(self):
        result, actions = self.sweep("finished", "--collect", "t2")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(actions, ["rm t2"])

    def test_refuses_unsafe_workers_without_mutation(self):
        for scenario in ("handoff", "outlives-parent", "wrong-owner", "working", "blocked",
                         "unreported", "unreported-finished", "undelivered", "zero-turn",
                         "pinned", "pinned-finished", "active", "split", "duplicate", "descendants",
                         "late-pin", "late-descendant", "changed-turn", "changed-pane", "invalid-layout"):
            with self.subTest(scenario=scenario):
                result, actions = self.sweep(scenario, "--collect", "t2")
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(actions, [])

    def test_stops_before_rm_if_core_or_desktop_no_longer_matches(self):
        for scenario in ("stale-pane", "stuck-core", "late-pin-after-close"):
            with self.subTest(scenario=scenario):
                result, actions = self.sweep(scenario, "--collect", "t2")
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(actions, ["close p2"])


CORE = r"""
case $1 in
  ls|get)
    count=0
    if [[ -f core-count ]]; then read -r count < core-count; fi
    if [[ $1 == ls ]]; then count=$((count+1)); echo "$count" > core-count; fi
    state=live
    if [[ $SCENARIO == *finished ]]; then state=finished; fi
    if [[ -f closed && $SCENARIO != stuck-core ]]; then
      if [[ $SCENARIO != delayed || $count -ge 4 ]]; then state=finished; fi
    fi
    jq -n --arg op "$1" --arg target "$2" --arg scenario "$SCENARIO" --arg state "$state" --argjson count "$count" \
      --arg removed "$(test ! -f removed || echo yes)" '
      {address:"t1",state:"live",labels:{"herdr.tab":"tb1"}} as $parent |
      {address:"t2",name:"worker",parent:"t1",state:$state,die_with_parent:true,reported:true,
        status:{state:"done"},turn:2,status_ms:42,
        labels:{"hybrid.owner":"t1","hybrid.mode":"worker","herdr.tab":"tb2"}} |
      if $state=="finished" then .status=null | del(.labels["herdr.tab"]) else . end |
      if $scenario=="handoff" then .labels["hybrid.mode"]="handoff"
      elif $scenario=="outlives-parent" then .die_with_parent=false
      elif $scenario=="wrong-owner" then .labels["hybrid.owner"]="t3"
      elif $scenario=="working" or $scenario=="blocked" then .status.state=$scenario
      elif ($scenario|startswith("unreported")) then .reported=false
      elif $scenario=="undelivered" then .first_message={sent:false}
      elif $scenario=="zero-turn" then .turn=0
      elif ($scenario|startswith("pinned")) or ($scenario=="late-pin" and $count>=2)
        or ($scenario=="late-pin-after-close" and $state=="finished") then .labels["herdr.pinned"]="true"
      elif $scenario=="changed-turn" and $count>=2 then .turn+=1 else . end |
      if $op=="get" then (if $target=="t1" then $parent else . end) else
      {terminals:[$parent, (if $removed=="" then . else empty end),
        (if $scenario=="descendants" or ($scenario=="late-descendant" and $count>=2)
         then {address:"t3",parent:"t2",state:"finished"} else empty end)] | map({address,parent,state,name,turn,status:.status.state})} end' ;;
  rm)
    [[ $2 == t2 ]]
    echo "rm $2" >> actions
    touch removed ;;
  *) exit 2 ;;
esac
"""

APP = r"""
case "$1 ${2-}" in
  "ls ")
    count=0
    if [[ -f app-count ]]; then read -r count < app-count; fi
    count=$((count+1))
    echo "$count" > app-count
    attached=true
    if [[ ( -f closed && $SCENARIO != stale-pane ) || $SCENARIO == *finished ]]; then attached=false; fi
    jq -n --arg scenario "$SCENARIO" --argjson attached "$attached" --argjson count "$count" '
      {id:"tb1",active:true,terminals:[{terminal:"t1",pane:"p1"}]} as $owner |
      {id:"tb2",active:($scenario=="active"),terminals:[
        {terminal:"t2",pane:(if $scenario=="changed-pane" and $count>=2 then "p3" else "p2" end)},
        (if $scenario=="split" then {terminal:"t3",pane:"p4"} else empty end)]} as $worker |
      if $scenario=="invalid-layout" then {}
      else {spaces:[{tabs:[$owner,(if $attached then $worker else empty end),
        (if $scenario=="duplicate" then ($worker | .id="tb3") else empty end)]}]} end' ;;
  "do pane.close")
    [[ $3 == --pane && $4 == p2 ]]
    echo "close $4" >> actions
    touch closed ;;
  *) exit 2 ;;
esac
"""
