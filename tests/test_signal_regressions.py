#!/usr/bin/env python3
"""
Regression test suite hardened from real & anticipated user friction signals.

As users interact with Studio, Pair View, Projects, Share View, CLI, and MCP,
newly discovered friction patterns are locked in here via reviewed PRs.
"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import ci_signal_triage  # noqa: E402
import dogfood_e2e  # noqa: E402
import pipeline_cli  # noqa: E402


class TestUserSignalRegressions(unittest.TestCase):
    def test_dogfood_workflow_enforces_pr_only_actionable_triage_and_closure(self) -> None:
        wf = (ROOT / ".github/workflows/dogfood.yml").read_text(encoding="utf-8")
        self.assertIn("gh pr create", wf)
        self.assertIn("scripts/dogfood_e2e.py", wf)
        self.assertIn("scripts/ci_signal_triage.py", wf)
        self.assertIn("--e2e-report", wf)
        self.assertIn("--mark-pr-opened", wf)
        self.assertNotIn("Continuous dogfood stub", wf)
        self.assertNotIn("git push origin main", wf)

    def test_mcp_tools_parity_between_json_and_worker(self) -> None:
        tools_json = json.loads((ROOT / "mcp/tools.json").read_text(encoding="utf-8"))
        json_names = {t["name"] for t in tools_json["tools"]}
        worker_src = (ROOT / "worker/src/mcp.ts").read_text(encoding="utf-8")
        for expected in (
            "create_plan",
            "scaffold_private_repo",
            "generate_demo",
            "update_status",
            "list_history",
            "report_signal",
            "get_ci_digest",
        ):
            self.assertIn(expected, json_names)
            self.assertIn(f'"{expected}"', worker_src)

    def test_local_dogfood_runner_passes_zero_leak(self) -> None:
        results = dogfood_e2e.run_local_dogfood()
        self.assertGreaterEqual(len(results), 2)
        for item in results:
            self.assertTrue(item["ok"], f"Local dogfood check failed: {item}")

    def test_vtt_normalization_in_pipeline_cli(self) -> None:
        vtt = (
            "WEBVTT\n\n"
            "1\n00:00:01.000 --> 00:00:03.000\n<v Maya>We decided to keep demos simple.</v>\n\n"
            "2\n00:00:03.200 --> 00:00:05.000\n<v Maya>Max three buttons.</v>\n\n"
            "3\n00:00:05.500 --> 00:00:07.000\nDevon: Should we export PLAN.md too?\n"
        )
        pkg = pipeline_cli.build_product_package(vtt, title="VTT Test")
        self.assertIn("Maya", pkg["speakers"])
        self.assertIn("Devon", pkg["speakers"])
        self.assertGreaterEqual(len(pkg["decisions"]), 1)
        self.assertGreaterEqual(len(pkg["open_questions"]), 1)

    def test_counter_only_telemetry_does_not_trigger_pr_churn(self) -> None:
        prev = ci_signal_triage.build_clean_backlog({"metrics": {"total_signals": 6}, "proposals": []})
        nxt = ci_signal_triage.build_clean_backlog({"metrics": {"total_signals": 999}, "proposals": []})
        should_open, reason = ci_signal_triage.has_actionable_delta(prev, nxt)
        self.assertFalse(should_open, f"Counter-only tick unexpectedly triggered PR: {reason}")

        # E2E failure must trigger an actionable PR
        with_fail = ci_signal_triage.build_clean_backlog(
            {"proposals": []}, e2e_failures=[{"name": "worker_health", "details": "HTTP 500"}]
        )
        should_open_fail, _ = ci_signal_triage.has_actionable_delta(prev, with_fail)
        self.assertTrue(should_open_fail)

    def test_ci_signal_triage_scrubs_and_detects_new_proposals(self) -> None:
        synthetic_email = "leak" + "@" + "privatecorp.io"
        empty = ci_signal_triage.build_clean_backlog({"proposals": []})
        sample_digest = {
            "proposals": [
                {
                    "fingerprint": "abcdef1234567890",
                    "title": f"Fix lookup miss for {synthetic_email}",
                    "category": "friction",
                    "surface": "pair",
                    "severity": "warn",
                    "signal_count": 2,
                    "status": "queued",
                    "recommendation": "Show inline hint on 404.",
                    "target_files": ["docs/pair.html"],
                }
            ],
        }
        backlog = ci_signal_triage.build_clean_backlog(sample_digest)
        should_open, _ = ci_signal_triage.has_actionable_delta(empty, backlog)
        self.assertTrue(should_open)

        serialized = json.dumps(backlog)
        self.assertNotIn(synthetic_email, serialized)
        self.assertIn("[REDACTED_EMAIL]", serialized)

        md = ci_signal_triage.render_digest_markdown(backlog)
        self.assertIn("Actionable User-Driven CI Backlog", md)
        self.assertIn("abcdef1234567890", md)

        with tempfile.TemporaryDirectory() as td:
            pr_body = ci_signal_triage.render_pr_body(backlog)
            out = Path(td) / "pr.md"
            out.write_text(pr_body, encoding="utf-8")
            self.assertIn("Automated Actionable Workflow PR", out.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
