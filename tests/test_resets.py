import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch


class ResetTest(unittest.TestCase):
    def setUp(self):
        with tempfile.TemporaryDirectory() as home, patch.dict(os.environ, HOME=home):
            self.helper = runpy.run_path(str(Path(__file__).resolve().parents[1] / "bin/codex-usage"))

    def test_summary_excludes_identifiers_and_incomplete_expiries(self):
        summary = self.helper["reset_summary"]
        for value in (None, {}, {"availableCount": False}, {"availableCount": -1}):
            self.assertIsNone(summary(value))
        self.assertEqual(summary({"availableCount": 0}), {"count": 0})
        rows = [{"status":"available", "id":"private", "expiresAt":200},
                {"status":"redeemed", "expiresAt":75}]
        self.assertEqual(summary({"availableCount":2, "credits":rows}), {"count":2})
        rows.append({"status":"available", "expiresAt":150})
        self.assertEqual(summary({"availableCount":2, "credits":rows}), {"count":2,"expires":150})

    def test_only_explicit_refresh_requests_details(self):
        fetch = self.helper["cached_usage"]
        result = {"rateLimits":{"primary":{"windowDurationMins":10080,"usedPercent":20,"resetsAt":200}},
                  "rateLimitResetCredits":{"availableCount":1,"credits":None}}
        with tempfile.TemporaryDirectory() as tmp, patch.dict(fetch.__globals__, CACHE=Path(tmp)), \
                patch.dict(fetch.__globals__, account_limits=lambda details: calls.append(details) or result):
            calls = []
            self.assertEqual(fetch(False)["resets"], {"count":1})
            fetch(False)
            fetch(True)
            self.assertEqual(calls,[False,True])
