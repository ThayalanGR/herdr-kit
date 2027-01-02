import json
import os
import plistlib
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
KIT = ROOT / "herdr-kit"


class KitTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="kit test ")
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.app = self.home / ".config/herdr-app"
        self.bin = self.home / ".local/bin"
        self.cfg = self.home / ".config/herdr-kit/config.json"
        self.cfg.parent.mkdir(parents=True)
        self.bin.mkdir(parents=True)
        self.env = {**os.environ, "HOME": str(self.home), "GIT_CONFIG_NOSYSTEM": "1"}
        for exe in ["jq", "codex", "claude", "herdr-app", "hc"]:
            path = self.bin / exe
            path.write_text('#!/bin/sh\nexit 0\n')
            path.chmod(0o700)
        # Never reach the real launchd. Keep one marker per loaded label.
        (self.home / "loaded").mkdir()
        ctl = self.bin / "launchctl"
        ctl.write_text('#!/bin/sh\ncd "$HOME/loaded" || exit 1\ncase "$1" in print) test -e "${2##*/}";; '
                       'bootstrap) touch "$(basename "$3" .plist)";; bootout) unlink "${2##*/}";; *) exit 2;; esac\n')
        ctl.chmod(0o700)
        (self.app / "layouts").mkdir(parents=True)
        (self.app / "layouts/main.json").write_text(json.dumps({"id": "root", "children": [
            {"id": "tabs", "content": {"mod": "sheet-tabs"}},
            {"id": "sheet", "children": []}, {"id": "work-bottom", "children": []}]}))
        stock = self.app / "mods/sheet-tabs"
        stock.mkdir(parents=True)
        for name in ["sidebar.js", "foot-left.svg", "foot-right.svg"]:
            (stock / name).touch()
        self.keys = self.app / "keys.json"
        self.keys.write_text('{"global":{"cmd-t":"tab.new"}}')
        self.notes = self.app / "mods/notes/main.js"
        self.layout = self.app / "layouts/herdr-kit.json"

    def call(self, *cmd, fail=False, cwd=None):
        result = subprocess.run(cmd, env=self.env, cwd=cwd or self.home, capture_output=True, text=True)
        self.assertEqual(bool(result.returncode), fail, result.stdout + result.stderr)
        return result.stdout + result.stderr

    def test_notes_menu(self):
        stock = self.app / "mods/menu/main.js"
        stock.parent.mkdir()
        original = "function items(p, git) { return terminals(); }"
        stock.write_text(original)
        self.call(KIT, "install")
        layout = self.app / "layouts/herdr-kit.json"
        menu = self.app / "mods/notes-menu/main.js"
        self.assertEqual(json.loads(layout.read_text())["terminal_menu"], "notes-menu")
        self.assertIn("Insert into active note", menu.read_text())
        self.assertNotIn("term?.selection", menu.read_text())
        self.assertIn("p.target?.terminal", menu.read_text())
        self.assertEqual(stock.read_text(), original)
        self.call(KIT, "uninstall")
        self.assertFalse(menu.exists())
        self.assertEqual(stock.read_text(), original)

    def test_menu_requests_selection_before_focus_and_reuses_key(self):
        stock = self.app / "mods/menu/main.js"
        stock.parent.mkdir()
        stock.write_text("""
function items(p, git) { return terminals(); }
class Menu {
  init(_props, cx) { cx.focus(); }
  render() { return items(props(), this.git); }
  choose() { return items(props(), this.git)[0][1]; }
}
""")
        self.call(KIT, "install")
        menu = self.app / "mods/notes-menu/main.js"
        script = menu.read_text() + """
const assert = require("node:assert/strict");
const events = [], terminals = () => [], run = command => events.push(command);
const props = () => ({tab:"pane",target:{terminal:"t7"}});
const menu = new Menu();
menu.init({}, {focus:()=>events.push("focus")});
assert.match(events[0], /^notes[.]prepare-menu[a-z0-9]+-t7$/);
assert.equal(events[1], "focus");
assert.equal(menu.render()[0][1], menu.choose());
assert.equal(menu.choose(), events[0].replace("notes.prepare-", "sheet-tabs-notes.capture-"));
"""
        self.call("node", "-e", script)

    def test_local_development(self):
        self.call(KIT, "install")
        data = self.home / ".local/share/herdr-kit"
        before = (data / "state.json").read_bytes()
        overrides = [self.home / ".config/herdr-core/templates/codex-lead.md",
                     self.home / ".claude/skills/hybrid/SKILL.md"]
        for path in overrides:
            path.write_text("local override")
        original = self.notes.read_bytes()
        source = self.home / "source"
        source.mkdir()
        for folder in ["mods", "bin", "skills"]:
            shutil.copytree(ROOT / folder, source / folder)
        skill = source / "skills/hybrid/SKILL.md"
        managed = self.home / ".agents/skills/hybrid/SKILL.md"
        original_skill = managed.read_bytes()
        skill.write_text("development preview")
        for name in ["herdr-kit", "layout.json", "VERSION"]:
            shutil.copy2(ROOT / name, source / name)
        cli = self.bin / "herdr-kit"
        self.call(source / "herdr-kit", "dev", "start")
        self.assertTrue(json.loads(self.call(cli, "panel", "status"))["development"])
        self.assertTrue((self.bin / "hc-sibling").is_file())
        self.assertEqual(managed.read_text(), "development preview")
        self.assertEqual(overrides[1].read_text(), "local override")
        job = self.home / "Library/LaunchAgents/local.herdr-kit.dev.plist"
        edit = source / "mods/notes/main.js"
        self.assertIn(str(edit), plistlib.loads(job.read_bytes())["WatchPaths"])
        edit.write_bytes(original + b"\n// working change")
        self.call(cli, "dev", "sync")
        self.assertEqual(self.notes.read_bytes(), edit.read_bytes())
        stamp = self.notes.stat().st_mtime_ns
        self.call(cli, "dev", "sync")
        self.assertEqual(stamp, self.notes.stat().st_mtime_ns)
        for action in [("install",), ("rollback",), ("uninstall",), ("panel", "apply", "{}"), ("update",)]:
            self.assertIn("dev stop", self.call(cli, *action, fail=True))
        self.env["HERDR_KIT_SCHEDULED"] = "1"
        self.call(cli, "update")
        self.env.pop("HERDR_KIT_SCHEDULED")
        (self.bin / "herdr-app").write_text('#!/bin/sh\n[ "$1" != check ] || exit 1\n')
        edit.write_text("broken")
        self.call(cli, "dev", "sync", fail=True)
        self.assertEqual(stamp, self.notes.stat().st_mtime_ns)
        edit.write_bytes(self.notes.read_bytes())
        helper = source / "bin/herdr-notes"
        helper.write_text("#!/usr/bin/env python3\nif :")
        self.assertIn("syntax", self.call(cli, "dev", "sync", fail=True))
        self.notes.write_text("manual")
        self.call(cli, "dev", "stop", fail=True)
        self.assertEqual(self.notes.read_text(), "manual")
        self.notes.write_bytes(original + b"\n// working change")
        shutil.rmtree(source)
        self.call(cli, "dev", "stop")
        self.assertEqual(self.notes.read_bytes(), original)
        self.assertEqual((data / "state.json").read_bytes(), before)
        self.assertFalse((data / "previous.json").exists())
        self.assertFalse(job.exists())
        self.assertFalse((data / "dev.json").exists())
        self.assertEqual(managed.read_bytes(), original_skill)
        for path in overrides:
            self.assertEqual(path.read_text(), "local override")
        (self.bin / "herdr-app").write_text("#!/bin/sh\nexit 0\n")
        self.assertIn("locally changed", self.call(KIT, "plan", fail=True))

    def test_desktop_updates(self):
        launcher = self.bin / "herdr-app"
        bundle = self.home / "Applications/Herdr.app"
        binary = bundle / "Contents/MacOS/Herdr"
        binary.parent.mkdir(parents=True)
        launcher.rename(binary)
        launcher.symlink_to(binary)
        self.assertIn("Desktop update directory writable", self.call(KIT, "doctor"))
        bundle.with_name("Herdr.app.new.noindex").mkdir()
        self.assertIn("Staged desktop update", self.call(KIT, "doctor"))
        if os.getuid() != 0:
            bundle.parent.chmod(0o500)
            try:
                self.assertIn("Desktop updates blocked", self.call(KIT, "doctor"))
            finally:
                bundle.parent.chmod(0o700)

    def test_host_upgrade(self):
        self.call(KIT, "install")
        state = self.home / ".local/share/herdr-kit/state.json"
        before = state.read_bytes()
        self.assertIn("Compatibility OK", self.call(KIT, "doctor"))
        stock = self.app / "mods/sheet-tabs/main.js"
        stock.write_text("// new upstream tabs")
        self.assertIn("sheet-tabs/main.js", self.call(KIT, "doctor"))
        launcher = self.bin / "herdr-app"
        launcher.write_text('#!/bin/sh\n[ "$1" != check ] || exit 1\n')
        self.assertIn("check", self.call(KIT, "doctor", fail=True))
        self.assertEqual(state.read_bytes(), before)

    def test_scheduled_host_check(self):
        self.call(KIT, "install")
        self.cfg.write_text('{"updates":true}')
        self.env["HERDR_KIT_SCHEDULED"] = "1"
        (self.cfg.parent / "origin").write_text(str(self.home / "offline"))
        (self.cfg.parent / "allowed_signers").touch()
        launcher = self.bin / "herdr-app"
        launcher.write_text('#!/bin/sh\n[ "$1" != check ] || exit 1\n')
        self.env["GIT_ALLOW_PROTOCOL"] = "file"
        self.assertNotIn("Compatibility check failed", self.call(KIT, "update", fail=True))
        (self.app / "mods/toast").mkdir()
        (self.app / "mods/toast/main.js").write_text("// changed")
        result = self.call(KIT, "update", fail=True)
        self.assertIn("Compatibility check failed", result)
        self.assertIn("ls-remote", result)
        (self.home / ".local/share/herdr-kit/paused").touch()
        self.assertEqual(self.call(KIT, "update"), "")

    def test_incompatible_layout(self):
        self.call(KIT, "install")
        original = self.layout.read_bytes()
        stock = self.app / "layouts/main.json"
        stock.write_text(stock.read_text().replace("work-bottom", "new-footer"))
        self.assertIn("work-bottom", self.call(KIT, "doctor", fail=True))
        self.assertEqual(self.layout.read_bytes(), original)

    def test_settings_shortcut(self):
        for mask in range(8):
            with self.subTest(mask=mask):
                flags = {key: bool(mask & bit) for bit, key in
                         [(1, "claude_usage"), (2, "codex_usage"), (4, "awake")]}
                self.cfg.write_text(json.dumps(flags))
                self.call(KIT, "install")
                footer = json.loads(self.layout.read_text())["children"][-1]["children"]
                self.assertEqual(footer[-1]["content"]["mod"], "kit-settings")
                self.assertEqual(footer[-1]["size"]["px"], footer[-1]["min"])
                self.assertEqual(footer[-2]["id"] == "status-awake", flags["awake"])
                expected = [None, "claude-limits", "codex-limits", "usage-bar"][mask & 3]
                self.assertEqual([block["content"]["mod"] for block in footer[0]["children"]],
                                 [expected] if expected else [])
                for provider in ("claude-limits", "codex-limits"):
                    path = self.app / "mods/usage-bar" / (provider + ".js")
                    self.assertEqual(path.exists(), expected == "usage-bar")

    def test_lifecycle(self):
        self.call(KIT, "plan")
        self.assertFalse(self.layout.exists())
        self.call(KIT, "install")
        self.assertIn("Already current", self.call(self.bin / "herdr-kit", "install"))
        self.assertTrue(self.notes.exists())
        self.assertIn("codex-limits", self.layout.read_text())
        self.assertNotIn("claude-limits", self.layout.read_text())
        self.assertTrue((self.app / "mods/codex-limits/refresh.svg").exists())
        self.assertNotIn("/Users/", (self.home / ".config/herdr-core/templates/codex-lead.md").read_text().replace(str(self.home), ""))
        keys = json.loads(self.keys.read_text())
        keys["global"]["custom"] = "user"
        self.keys.write_text(json.dumps(keys))
        self.cfg.write_text('{"notes":false,"awake":false,"codex_usage":false,"hybrid":false}')
        self.call(KIT, "install")
        self.assertFalse(self.notes.exists())
        self.assertNotIn("status-plans", self.layout.read_text())
        self.call(KIT, "rollback")
        self.assertTrue(self.notes.exists())
        self.call(KIT, "uninstall")
        self.assertFalse(self.layout.exists())
        self.assertEqual(json.loads(self.keys.read_text()), {"global": {"cmd-t": "tab.new", "custom": "user"}})

    def test_hybrid_worker_commands(self):
        roles = ("codex-implementer", "codex-reviewer", "codex-lead", "claude-lead", "implementer", "reviewer")
        models = {"codex-reviewer": "fixture-a", "implementer": "fixture-b"}
        self.cfg.write_text(json.dumps({"models": models}))
        self.assertIn("full access", self.call(KIT, "plan"))
        self.call(KIT, "install")
        self.assertIn("Already current", self.call(self.bin / "herdr-kit", "install"))
        folder = self.home / ".config/herdr-core/templates"
        self.assertEqual({p.stem for p in folder.glob("*.md")}, set(roles))
        for role in roles:
            with self.subTest(role=role):
                text = (folder / (role + ".md")).read_text()
                command, = [line[9:] for line in text.splitlines() if line.startswith("command: ")]
                if role.startswith("codex-"):
                    expected = [str(self.bin / "codex"), "--no-daemon",
                                "--dangerously-bypass-approvals-and-sandbox",
                                "-c", "check_for_update_on_startup=false"]
                else:
                    expected = [str(self.bin / "claude"), "--dangerously-skip-permissions"]
                if role in models:
                    expected.extend(["--model", models[role]])
                self.assertEqual(shlex.split(command), expected)
                self.assertEqual(text.count("--dangerously"), 1)
                # Only leads may delegate without permission in the brief.
                self.assertEqual("You may start workers" in text, role.endswith("-lead"))

    def test_adopt_and_drift(self):
        self.notes.parent.mkdir()
        self.notes.write_text("existing")
        self.call(KIT, "install", fail=True)
        self.assertFalse(self.layout.exists())
        self.call(KIT, "install", "--adopt")
        original = self.notes.read_bytes()
        self.notes.write_text("manual edit")
        self.call(KIT, "install", "--adopt", fail=True)
        self.call(KIT, "uninstall", fail=True)
        self.notes.write_bytes(original)
        self.call(KIT, "uninstall")
        self.assertEqual(self.notes.read_text(), "existing")

    def test_shortcut_collision(self):
        self.keys.write_text('{"global":{"cmd-shift-n":"mine"}}')
        self.call(KIT, "install", "--adopt", fail=True)
        self.assertFalse(self.notes.exists())

    def test_redirect(self):
        self.notes.parent.mkdir()
        self.notes.symlink_to(self.keys)
        self.call(KIT, "install", "--adopt", fail=True)
        self.assertFalse(self.layout.exists())

    def test_hooks(self):
        hooks = self.home / ".claude/settings.json"
        hooks.parent.mkdir()
        hooks.write_text('{"hooks":{"Stop":[{"name":"mine"}]}}')
        self.cfg.write_text('{"tab_titles":true,"claude_usage":true}')
        self.call(KIT, "install")
        self.assertEqual(len(json.loads(hooks.read_text())["hooks"]["Stop"]), 2)
        self.call(KIT, "uninstall")
        self.assertEqual(json.loads(hooks.read_text())["hooks"], {"Stop": [{"name": "mine"}]})

    def test_service_failure_restores_files(self):
        self.cfg.write_text('{"bridge":true}')
        ctl = self.bin / "launchctl"
        ctl.write_text("#!/bin/sh\nexit 1\n")
        ctl.chmod(0o700)
        self.call(KIT, "install", fail=True)
        self.assertFalse(self.layout.exists())
        self.assertFalse(self.notes.exists())
        self.assertFalse((self.home / ".local/share/herdr-kit/state.json").exists())
        self.assertEqual(json.loads(self.keys.read_text()), {"global": {"cmd-t": "tab.new"}})

    def test_relight_service(self):
        job = self.home / "Library/LaunchAgents/local.herdr-kit.relight.plist"
        loaded = self.home / "loaded/local.herdr-kit.relight"
        data = self.home / ".local/share/herdr-kit"
        self.call(KIT, "install")  # On by default when hc is present.
        self.assertTrue(loaded.exists())
        panel = self.bin / "herdr-kit"
        status = json.loads(self.call(panel, "panel", "status"))
        self.assertEqual((status["config"]["relight"], status["enabled"]["relight"]), ("auto", True))
        spec = plistlib.loads(job.read_bytes())
        self.assertEqual(spec["ProgramArguments"][1:], [str(data / "current/bin/hc-relight"), "record"])
        self.assertNotIn("KeepAlive", spec)
        self.assertTrue(os.access(spec["ProgramArguments"][1], os.X_OK))
        self.assertTrue(spec["WatchPaths"][0].startswith(str(self.home)))
        (self.bin / "hc").write_text("#!/bin/sh\necho '{\"terminals\":[]}'\n")
        self.assertIn("Nothing to reopen", self.call(panel, "relight", "status"))
        self.assertIn("Use relight", self.call(panel, "relight", "update", fail=True))
        store = data / "relight.json"
        store.write_text("{}")
        self.call(panel, "install")
        self.assertTrue(store.exists())
        self.call(panel, "panel", "apply", '{"relight":false}')
        self.assertFalse(store.exists() or job.exists() or loaded.exists())
        self.assertIn("Kit Settings", self.call(panel, "relight", fail=True))
        self.call(panel, "panel", "apply", '{"relight":"auto"}')
        self.call(panel, "uninstall")
        self.assertFalse(job.exists() or loaded.exists())

    def test_settings_panel(self):
        self.cfg.write_text('{"models":{"codex-lead":"custom"}}')
        self.call(KIT, "install")
        panel = self.bin / "herdr-kit"
        before = json.loads(self.call(panel, "panel", "status"))
        self.assertEqual(before["defaults"], json.loads((ROOT / "defaults.json").read_text()))
        self.assertEqual(before["config"]["hybrid"], "auto")
        self.assertTrue(before["enabled"]["hybrid"])
        self.assertTrue({"hc", "jq", "codex", "claude"}.issubset(before["tools"]))
        self.assertFalse(before["trusted"])
        self.assertFalse(before["rollback"])
        applied = json.loads(self.call(panel, "panel", "apply", '{"notes":false,"hybrid":false}'))
        self.assertFalse(applied["enabled"]["notes"])
        self.assertTrue(applied["rollback"])
        self.assertFalse(self.notes.exists())
        self.assertEqual(applied["config"]["models"]["codex-lead"], "custom")
        self.assertTrue((self.app / "mods/kit-settings/mod.json").exists())
        self.assertEqual((self.app / "mods/kit-settings/mark.svg").read_bytes(),
                         (ROOT / "site/mark.svg").read_bytes())
        reverted = json.loads(self.call(panel, "panel", "rollback"))
        self.assertTrue(reverted["paused"])
        self.assertEqual(reverted["config"], before["config"])
        self.assertTrue(self.notes.exists())
        self.assertFalse(json.loads(self.call(panel, "panel", "resume"))["paused"])

    def test_settings_check_only_what_changed(self):
        log = self.home / "checked"
        launcher = self.bin / "herdr-app"
        launcher.write_text('#!/bin/sh\n[ "$1" != --version ] || cat "$HOME/version" 2>/dev/null\n'
                            '[ "$1" != check ] || basename "$2" >> "$HOME/checked"\n')
        self.call(KIT, "install")
        self.assertIn("notes", log.read_text())
        panel = self.bin / "herdr-kit"

        def apply(changes):
            log.write_text("")
            self.call(panel, "panel", "apply", changes)
            return set(log.read_text().split())
        self.assertEqual(apply('{"awake":false}'), set())
        self.assertEqual(apply('{"awake":true}'), {"keep-awake"})
        self.assertEqual(apply('{"notes":false}'), set())
        self.assertEqual(apply('{"notes":true}'), {"notes", "sheet-tabs-notes"})
        everything = {"notes", "keep-awake", "kit-settings"}
        (self.home / "version").write_text("herdr-app 9.9")  # Herdr itself changed.
        self.assertTrue(everything <= apply('{"toasts":false}'))
        (self.app / "mods/sheet-tabs/sidebar.js").write_text("// changed by Herdr")
        self.assertTrue(everything <= apply('{"tab_titles":false}'))
        self.assertEqual(apply('{"awake":false}'), set())
        log.write_text("")
        self.call(KIT, "install")  # Reinstalling is the repair path.
        self.assertIn("notes", log.read_text())
        launcher.write_text(launcher.read_text() + '[ "$1" != check ]\n')  # Same Herdr, failing check.
        self.call(panel, "panel", "apply", '{"awake":true}', fail=True)
        self.assertFalse(json.loads(self.cfg.read_text())["awake"])

    def test_settings_reuse_the_suggestion_helper(self):
        built = self.home / "built"
        swiftc = self.bin / "swiftc"
        swiftc.write_text('#!/bin/sh\necho built >> "$HOME/built"\nfor out; do :; done\necho helper > "$out"\n')
        swiftc.chmod(0o700)
        self.cfg.write_text('{"apple_suggestions":true}')
        self.call(KIT, "install")
        panel = self.bin / "herdr-kit"
        self.call(panel, "panel", "apply", '{"awake":false}')
        self.assertEqual(built.read_text().split(), ["built"])
        self.assertEqual((self.bin / "herdr-notes-suggest").read_text(), "helper\n")
        self.call(KIT, "install")
        self.assertEqual(built.read_text().split(), ["built"] * 2)

    def test_settings_reject_failed_changes(self):
        self.call(KIT, "install")
        panel = self.bin / "herdr-kit"
        before = self.layout.read_bytes()
        for changes in ({"models": {}}, {"notes": "false"}, {"updates": True}, {"unknown": True}):
            self.call(panel, "panel", "apply", json.dumps(changes), fail=True)
            self.assertFalse(self.cfg.exists())
            self.assertEqual(before, self.layout.read_bytes())
        self.notes.write_text("personal edits")
        self.call(panel, "panel", "apply", '{"notes":false}', fail=True)
        self.assertFalse(self.cfg.exists())
        self.assertEqual(self.notes.read_text(), "personal edits")

    def test_note_storage(self):
        note = dict(id="kitexample1234", title="Demo", tags="", body="hello", folder="",
                    archived=False, trashed=0, pinned=False, revision=None)
        tool = ROOT / "bin/herdr-notes"
        saved = json.loads(self.call(tool, "save", json.dumps(note)))
        self.call(tool, "save", json.dumps({**saved, "folder": "Group"}))
        self.assertEqual(len(json.loads(self.call(tool, "list"))), 1)

    def test_signed_updates(self):
        self.call(KIT, "install")
        source = self.home / "mirror"
        source.mkdir()
        for f in ("herdr-kit", "defaults.json", "preferences.json", "layout.json"):
            shutil.copy2(ROOT / f, source)
        for d in ("mods", "skills", "templates", "bin", "bridge"):
            shutil.copytree(ROOT / d, source / d)
        key = self.home / "fixture"
        self.call("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", key)
        origin = "https://github.com/fixture/example.git"
        self.call(KIT, "trust", "--repository", origin, "--public-key", key.with_suffix(".pub"))
        self.call("git", "config", "--file", self.home / ".gitconfig", f"url.{source}.insteadOf", origin)
        self.env["GIT_ALLOW_PROTOCOL"] = "file"
        def git(*args):
            return self.call("git", *args, cwd=source)
        git("init", "-qb", "main")
        git("config", "user.name", "Fixture")
        git("config", "user.email", "fixture@example.invalid")
        git("config", "gpg.format", "ssh")
        git("config", "user.signingkey", str(key))
        (source / "VERSION").write_text("99.1.0\n")
        git("add", ".")
        git("commit", "-qm", "fixture")
        git("tag", "-a", "v99.1.0", "-m", "unsigned")
        git("update-ref", "refs/tags/published-v99.1.0", "refs/tags/v99.1.0")
        self.call(KIT, "update", fail=True)
        git("tag", "-fs", "v99.1.0", "-m", "signed")
        self.call(KIT, "check", fail=True)
        git("update-ref", "refs/tags/published-v99.1.0", "refs/tags/v99.1.0")
        self.assertIn("Verified v99.1.0", self.call(KIT, "check"))
        def panel(action):
            result = subprocess.run([self.bin / "herdr-kit", "panel", action], env=self.env,
                                    capture_output=True, text=True, check=True)
            return json.loads(result.stdout)
        self.assertEqual(panel("check")["available"], "99.1.0")
        self.assertEqual(panel("update")["version"], "99.1.0")
        self.assertIsNone(panel("check")["available"])
        self.assertIn("Already current", self.call(KIT, "update"))
        self.call(KIT, "rollback")
        self.assertIn("Verified v99.1.0", self.call(KIT, "check"))
