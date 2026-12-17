from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]


class EditorTest(unittest.TestCase):
    def test_render_and_interaction(self):
        result = subprocess.run(
            ["node", "--experimental-vm-modules", "--test", "tests/editor.mjs"],
            cwd=ROOT, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
