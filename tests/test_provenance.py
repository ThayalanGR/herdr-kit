"""Exercise Git discovery and the pre-checkout verification boundary offline."""
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


class ProvenanceTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        env = patch.dict(os.environ, HOME=str(self.home), GIT_ALLOW_PROTOCOL="file",
                         GIT_CONFIG_NOSYSTEM="1", GH_TOKEN="fixture", GITHUB_TOKEN="fixture")
        env.start()
        self.addCleanup(env.stop)
        self.kit = runpy.run_path(str(ROOT / "herdr-kit"))
        self.update = self.kit["update"]
        self.old = {"version": "0.5.0"}
        config = self.kit["CONFIG"].parent
        config.mkdir(parents=True)
        (config / "allowed_signers").touch()
        origin = "https://github.com/ThayalanGR/herdr-kit.git"
        (config / "origin").write_text(origin)
        self.repo = self.home / "repo"
        self.repo.mkdir()
        self.git("init", "-qb", "main")
        self.git("config", "--global", f"url.{self.repo}.insteadOf", origin)
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        (self.repo / "VERSION").write_text("0.5.0\n")
        self.git("add", ".")
        self.git("commit", "-qm", "bridge")
        self.git("tag", "v0.5.0")
        self.git("tag", "published-v0.5.0")
        (self.repo / "VERSION").write_text("0.6.0\n")
        (self.repo / "herdr-kit").write_text("from pathlib import Path\n(Path.home()/'ran').touch()\n")
        self.git("add", ".")
        self.git("commit", "-qm", "candidate")
        self.commit = self.git("rev-parse", "HEAD")
        self.git("tag", "v0.6.0")
        self.gh = self.home / ".local/bin/gh"
        self.gh.parent.mkdir(parents=True)
        self.gh.write_text("#!/bin/sh\nexit 1\n")
        self.gh.chmod(0o700)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True).strip()

    def test_only_matching_new_markers_enable_ci(self):
        self.git("tag", "published-v0.6.0")
        self.git("tag", "attested-v0.6.0", "HEAD^")
        self.assertIsNone(self.update(self.old, True))
        self.assertFalse((self.home / "ran").exists())

    def test_missing_verifier_blocks_before_checkout(self):
        self.git("tag", "attested-v0.6.0")
        with patch("shutil.which", return_value=None), self.assertRaisesRegex(ValueError, "GitHub CLI"):
            self.update(self.old, False)
        self.assertFalse((self.home / "ran").exists())

    def test_attestation_required_before_candidate_runs(self):
        self.git("tag", "attested-v0.6.0")
        original = self.kit["run"]
        verified = []
        def intercept(*args, **kw):
            if args[0] == "/usr/bin/curl":
                self.assertEqual(args[-1], "https://github.com/ThayalanGR/herdr-kit/releases/download/v0.6.0/provenance.json")
                args[-2].write_text("{}")
                return ""
            if str(args[0]) == str(self.gh):
                self.assertEqual(args[1:3], ("attestation", "verify"))
                self.assertEqual(args[3].read_text(), f"v0.6.0 {self.commit}\n")
                for flag, value in {
                    "--repo": "ThayalanGR/herdr-kit", "--source-ref": "refs/heads/main",
                    "--cert-identity": "https://github.com/ThayalanGR/herdr-kit/.github/workflows/release.yml@refs/heads/main",
                    "--source-digest": self.commit, "--cert-oidc-issuer": "https://token.actions.githubusercontent.com",
                }.items():
                    self.assertEqual(args[args.index(flag)+1], value)
                self.assertIn("--deny-self-hosted-runners", args)
                self.assertFalse({"GH_TOKEN","GITHUB_TOKEN"} & kw["env"].keys())
                verified.append(True)
                if len(verified) == 1:
                    raise subprocess.CalledProcessError(1, "gh")
                return ""
            return original(*args, **kw)
        with patch.dict(self.update.__globals__, run=intercept):
            with self.assertRaises(subprocess.CalledProcessError):
                self.update(self.old, False)
            self.assertFalse((self.home / "ran").exists())
            self.assertEqual(self.update(self.old, True), "0.6.0")
            self.assertFalse((self.home / "ran").exists())
            self.assertEqual(self.update(self.old, False), "0.6.0")
            self.assertTrue((self.home / "ran").exists())
            self.assertEqual(len(verified), 3)
