import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / "bin/herdr-notes"


class NotePrivacyTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="kit notes ")
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.env = {**os.environ, "HOME": str(self.home)}
        self.bin = self.home / ".local/bin"
        self.bin.mkdir(parents=True)

    def call(self, *args, fail=False):
        result = subprocess.run([TOOL, *args], cwd=self.home, env=self.env,
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(bool(result.returncode), fail, result.stderr + result.stdout[:160])
        return result.stderr if fail else json.loads(result.stdout) if result.stdout else None

    def stage(self, payload):
        path = Path(self.call("stage")["path"])
        path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        return path

    def test_large_note_round_trip_and_legacy_read(self):
        body = "A note with 🍎 and accents é\n" * 42000
        note = dict(id="large", title="Private draft", body=body, tags="", folder="",
                    archived=False, trashed=0, pinned=False, revision=None)
        path = self.stage(note)
        for directory in (path.parent, path.parent.parent):
            self.assertEqual(stat.S_IMODE(directory.stat().st_mode), 0o700)
        saved = self.call("save", "--file", path)
        self.assertEqual(saved["body"], body)
        self.assertFalse(path.parent.exists())
        self.assertEqual(self.call("list"), [saved])
        self.assertEqual(self.call("history", '{"id":"large"}'), [])

    def test_failed_and_abandoned_requests_are_cleaned_up(self):
        path = self.stage({})
        path.write_text('{"body":"private unclosed string', encoding="utf-8")
        self.assertEqual(self.call("save", "--file", path, fail=True), "invalid JSON payload\n")
        self.assertFalse(path.parent.exists())

        path = self.stage({"id": "entry"})
        self.call("save", "--file", path, fail=True)
        self.assertFalse(path.parent.exists())

        old = self.stage({"body": "abandoned draft"})
        past = time.time() - 7200
        os.utime(old.parent, (past, past))
        active = self.stage({})
        self.assertFalse(old.parent.exists())
        self.assertTrue(active.exists())
        self.call("discard", active)
        self.call("discard", active)
        self.assertFalse(active.parent.exists())

    def test_outside_paths_and_symlink_payloads_are_rejected(self):
        outside = self.home / "payload.json"
        outside.write_text("{}", encoding="utf-8")
        self.call("list", "--file", outside, fail=True)
        self.call("discard", outside, fail=True)

        path = Path(self.call("stage")["path"])
        path.symlink_to(outside)
        self.call("list", "--file", path, fail=True)
        self.assertFalse(path.parent.exists())
        self.assertEqual(outside.read_text(encoding="utf-8"), "{}")

    def test_suggestion_text_is_only_passed_on_stdin(self):
        for name in ("herdr-notes-suggest", "claude"):
            helper = self.bin / name
            helper.write_text(
                '#!/bin/sh\n'
                'case "$*" in *private*) exit 1;; esac\n'
                'if [ "${0##*/}" = herdr-notes-suggest ] && [ "$*" != --stdin ]; then exit 1; fi\n'
                'payload=$(cat)\n'
                'case "$payload" in *"private context"*"private prefix"*) ;; *) exit 1;; esac\n'
                'echo "test continuation"\n',
                encoding="utf-8",
            )
            helper.chmod(0o700)
        context = dict(note="private context", prefix="private prefix", space="", terminal="")
        for action, payload in (
            ("suggest", context),
            ("complete", {**context, "provider": "claude", "model": "haiku", "effort": "low"}),
        ):
            with self.subTest(action=action):
                path = self.stage(payload)
                self.assertEqual(self.call(action, "--file", path), "test continuation")
                self.assertFalse(path.parent.exists())


if __name__ == "__main__":
    unittest.main()
