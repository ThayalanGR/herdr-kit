"""Run widget render and interaction regressions without opening Herdr."""
from pathlib import Path
import subprocess
import unittest


class WidgetTest(unittest.TestCase):
    def test_widget_rendering(self):
        script = Path(__file__).with_name("widgets.mjs")
        result = subprocess.run(
            ["node", "--experimental-vm-modules", str(script)], capture_output=True, text=True
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
