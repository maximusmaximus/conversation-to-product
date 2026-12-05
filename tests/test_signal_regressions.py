#!/usr/bin/env python3
"""
Regression test suite hardened from real & anticipated user friction signals.

As users interact with Portal, Pair View, History, Share View, CLI, and MCP,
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


class TestUserSignalRegressions(unittest.TestCase):
    def test_dogfood_workflow_enforces_pr_only_and_zero_stubs(self) -> None:
        wf = (ROOT / ".github/workflows/dogfood.yml").read_text(encoding="utf-8")
        self.assertIn("gh pr create", wf)
        self.assertIn("scripts/dogfood_e2e.py", wf)
        self.assertIn("scripts/ci_signal_triage.py", wf)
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

    def test_ci_signal_triage_scrubs_and_renders_deterministic_backlog(self) -> None:
        synthetic_email = "leak" + "@" + "privatecorp.io"
        sample_digest = {
            "metrics": {
                "total_projects": 2,
                "total_signals": 7,
                "actionable_signals": 2,
                "unique_sessions_total": 3,
            },
            "surfaces": [{"surface": "pair", "count": 4}, {"surface": "portal", "count": 3}],
            "signal_breakdown": [{"signal_type": "pair_not_found", "severity": "warn", "count": 2}],
            "proposals": [
                {
                    "fingerprint": "abcdef1234567890",
                    "title": f"Fix lookup miss for {synthetic_email}",
                    "category": "friction",
                    "surface": "pair",
                    "severity": "warn",
                    "signal_count": 2,
                    "status": "queued",
                    "recommendation": "Show inline example CTP-1BIT01 on 404.",
                    "target_files": ["docs/pair.html"],
                }
            ],
        }
        backlog = ci_signal_triage.build_clean_backlog(sample_digest)
        serialized = json.dumps(backlog)
        self.assertNotIn(synthetic_email, serialized)
        self.assertIn("[REDACTED_EMAIL]", serialized)

        md = ci_signal_triage.render_digest_markdown(backlog)
        self.assertIn("Live User-Driven CI Telemetry Digest", md)
        self.assertIn("abcdef1234567890", md)

        with tempfile.TemporaryDirectory() as td:
            pr_body = ci_signal_triage.render_pr_body(backlog)
            out = Path(td) / "pr.md"
            out.write_text(pr_body, encoding="utf-8")
            self.assertIn("Automated Workflow Development PR", out.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
