"""Run release stages against a private Git mirror and simulated GitHub assets."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class ReleaseTest(unittest.TestCase):
    def test_bridge_then_keyless(self):
        with tempfile.TemporaryDirectory() as d:
            home = Path(d).resolve()
            repo = home / "source"
            repo.mkdir()
            env = dict(HOME=str(home), GIT_CONFIG_NOSYSTEM="1", GIT_ALLOW_PROTOCOL="file",
                       PATH=f"{home}:{os.environ['PATH']}", GITHUB_REF="refs/heads/main",
                       GITHUB_REPOSITORY="fixture/example", RUNNER_TEMP=str(home),
                       BUNDLE=str(home / "bundle.json"))
            def call(*args, fail=False):
                r = subprocess.run(args, cwd=repo, env=env, text=True, capture_output=True)
                self.assertEqual(bool(r.returncode), fail, r.stdout + r.stderr)
                return r.stdout.strip()
            def git(*args):
                return call("git", *args)
            git("init", "-qb", "main")
            git("init", "--bare", "-q", str(home / "mirror"))
            git("remote", "add", "origin", str(home / "mirror"))
            git("config", "user.name", "Fixture")
            git("config", "user.email", "fixture@example.invalid")
            call("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(home / "key"))
            env["PUBLIC_KEY"] = " ".join((home / "key.pub").read_text().split()[:2])
            git("config", "gpg.format", "ssh")
            git("config", "user.signingkey", str(home / "key"))
            script = ".github/scripts/release.sh"
            (repo / ".github/scripts").mkdir(parents=True)
            shutil.copy(ROOT / script, repo / script)
            (repo / "package.sh").write_text('''set -eu
mkdir -p dist
cd dist
file="herdr-kit-$(cat ../VERSION).tar.gz"
echo fixture > "$file"
shasum -a 256 "$file" > "$file.sha256"
''')
            (home / "gh").write_text('''#!/bin/bash
set -eu
case "$1 $2" in
  "attestation verify") test "$(cat "$5")" = valid ;;
  "release view") exit 1 ;;
  "release create") cp -R dist "$HOME/upload" ;;
  "release download") cp -R "$HOME/upload" "$5" ;;
  *) exit 2 ;;
esac
''')
            (home / "gh").chmod(0o700)
            for v, marker in [("0.5.0", "published-"), ("0.6.0", "attested-")]:
                tag = "v" + v
                (repo / "VERSION").write_text(v + "\n")
                git("add", "VERSION", script, "package.sh")
                git("commit", "-qm", v)
                git("push", "origin", "main")
                env.update(GITHUB_SHA=git("rev-parse", "HEAD"), RELEASE_TAG=tag)
                if v == "0.5.0":
                    call("bash", script, "prepare", fail=True)
                    git("tag", "-s", tag, "-m", tag)
                    git("push", "origin", "refs/tags/" + tag)
                else:
                    git("fetch", "--tags", "origin")
                call("bash", script, "prepare")
                bundle = Path(env["BUNDLE"])
                bundle.write_text("invalid")
                call("bash", script, "publish", fail=True)
                self.assertEqual(git("ls-remote", "origin", "refs/tags/" + marker + tag), "")
                bundle.write_text("valid")
                call("bash", script, "publish")
                self.assertEqual(git("ls-remote", "origin", "refs/tags/" + marker + tag).split()[0],
                                 git("rev-parse", "refs/tags/" + tag))
                self.assertEqual(git("ls-remote", "origin", "refs/tags/" +
                                     ("published-" if marker == "attested-" else "attested-") + tag), "")
                for folder in ("assets", "upload"):
                    shutil.rmtree(home / folder)
