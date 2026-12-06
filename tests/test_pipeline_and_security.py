#!/usr/bin/env python3
"""Unit tests for security scanning, repo validation, and pipeline execution."""
from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import pipeline_cli  # noqa: E402
import security_scan  # noqa: E402
import validate_repo  # noqa: E402
import visibility_cli  # noqa: E402


class TestSecurityScan(unittest.TestCase):
    def test_detects_github_and_telegram_tokens(self) -> None:
        fake_gh = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2"
        fake_tg = "123456789:AA" + "B" * 33
        findings = security_scan.scan_text(f"token={fake_gh}\nbot={fake_tg}\n", "sample.txt")
        rules = {f["rule"] for f in findings}
        self.assertIn("github_token", rules)
        self.assertIn("telegram_bot_token", rules)

    def test_detects_personal_email_and_allows_example(self) -> None:
        synthetic_email = "private-person" + "@" + "contoso.io"
        findings = security_scan.scan_text(
            f"contact alice@example.com or {synthetic_email}\n", "contact.md"
        )
        self.assertEqual(len(findings), 1)
        self.assertEqual(findings[0]["rule"], "email_address")

    def test_repository_is_clean(self) -> None:
        self.assertEqual(security_scan.scan_repository(ROOT), [])


class TestRepoValidation(unittest.TestCase):
    def test_repository_passes_contract_validation(self) -> None:
        errors = validate_repo.validate_repository(ROOT)
        self.assertEqual(errors, [])


class TestPipelineCLI(unittest.TestCase):
    def test_pairing_code_format(self) -> None:
        code = pipeline_cli.generate_pairing_code()
        self.assertTrue(code.startswith("CTP-"))
        self.assertEqual(len(code), 10)
        self.assertEqual(code, code.upper())

    def test_redacts_sensitive_content_in_transcript(self) -> None:
        synthetic_email = "user" + "@" + "realcompany.io"
        synthetic_tok = "ghp_" + "AbCdEfGhIjKlMnOpQrStUvWxYz1234"
        raw = (
            "# Launch Plan\n"
            f"- Build MCP server and Cloudflare Worker API for {synthetic_email}\n"
            f"- Never leak token {synthetic_tok}\n"
            '- "Keep demos fast and public-safe"\n'
        )
        pkg = pipeline_cli.build_product_package(raw, deadline="2026-12-20")
        serialized = str(pkg)
        self.assertNotIn(synthetic_email, serialized)
        self.assertNotIn(synthetic_tok, serialized)
        self.assertIn("[REDACTED_EMAIL]", serialized)
        self.assertIn("[REDACTED_TOKEN]", serialized)
        self.assertTrue(any("mcp" in r["name"] for r in pkg["private_tooling_repos"]))
        self.assertEqual(pkg["visibility"], "private")
        self.assertFalse(pkg["is_public"])

    def test_visibility_cli_enforces_private_default_and_toggles(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "public-visibility.json"
            self.assertEqual(visibility_cli.main(["--policy-file", str(p), "allow", "--code", "c2p-1bit01"]), 0)
            data = visibility_cli.load_policy(p)
            self.assertEqual(data["default_project_visibility"], "private")
            self.assertIn("CTP-1BIT01", data["public_projects"])

            self.assertEqual(
                visibility_cli.main(["--policy-file", str(p), "set-surfaces", "--history", "on", "--share", "on"]),
                0,
            )
            data = visibility_cli.load_policy(p)
            self.assertTrue(data["public_surfaces"]["history"])
            self.assertTrue(data["public_surfaces"]["share"])
            self.assertFalse(data["public_surfaces"]["pair"])

            self.assertEqual(visibility_cli.main(["--policy-file", str(p), "lockdown"]), 0)
            data = visibility_cli.load_policy(p)
            self.assertEqual(data["public_projects"], [])
            self.assertFalse(data["public_surfaces"]["history"])
            self.assertTrue(data["require_repo_approval"])

            # Verify subcommand accepts --api-url after 'sync' cleanly (fails only on missing token, not argparse)
            prev_tok = os.environ.pop("C2P_ADMIN_TOKEN", None)
            try:
                rc = visibility_cli.main(
                    ["--policy-file", str(p), "sync", "--api-url", "https://example.com"]
                )
                self.assertEqual(rc, 1)
            finally:
                if prev_tok is not None:
                    os.environ["C2P_ADMIN_TOKEN"] = prev_tok

    def test_telemetry_respects_opt_out_env(self) -> None:
        prev = os.environ.get("C2P_TELEMETRY")
        os.environ["C2P_TELEMETRY"] = "0"
        try:
            sent = pipeline_cli.emit_ci_signal("unit_test", "cli", "noop")
            self.assertFalse(sent)
        finally:
            if prev is None:
                os.environ.pop("C2P_TELEMETRY", None)
            else:
                os.environ["C2P_TELEMETRY"] = prev


if __name__ == "__main__":
    unittest.main()
