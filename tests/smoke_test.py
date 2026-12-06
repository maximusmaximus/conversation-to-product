#!/usr/bin/env python3
"""Smoke tests for conversation-to-product pipeline."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import pipeline_cli  # noqa: E402
import security_scan  # noqa: E402
import validate_repo  # noqa: E402


def test_mcp_tools_exist():
    tools_file = ROOT / "mcp/tools.json"
    assert tools_file.exists(), "mcp/tools.json missing"
    data = json.loads(tools_file.read_text(encoding="utf-8"))
    assert "tools" in data
    assert len(data["tools"]) >= 5


def test_hermes_soul_exists():
    assert (ROOT / "hermes/soul.md").exists()
    assert (ROOT / "hermes/SKILL.md").exists()


def test_docs_exist():
    assert (ROOT / "docs/index.html").exists()
    assert (ROOT / "docs/pair.html").exists()
    assert (ROOT / "docs/history.html").exists()
    assert (ROOT / "docs/share.html").exists()
    assert (ROOT / "docs/ci-pulse.html").exists()
    assert (ROOT / "docs/admin.html").exists()
    cfg = json.loads((ROOT / "docs/config.json").read_text(encoding="utf-8"))
    assert cfg.get("apiBaseUrl", "").startswith("https://")
    assert cfg.get("prPolicy") == "pr-only-review-required"
    vis = json.loads((ROOT / "config/public-visibility.json").read_text(encoding="utf-8"))
    assert vis.get("default_project_visibility") == "private"


def test_repo_validation_passes():
    errors = validate_repo.validate_repository(ROOT)
    assert not errors, f"Repo validation errors: {errors}"


def test_security_scan_passes():
    findings = security_scan.scan_repository(ROOT)
    assert not findings, f"Security scan findings: {findings}"


def test_pipeline_runs_on_example():
    sample = (ROOT / "examples/1bit-audio-merge.md").read_text(encoding="utf-8")
    pkg = pipeline_cli.build_product_package(sample, deadline="2026-12-19")
    assert pkg["pairing_code"].startswith("CTP-")
    assert len(pkg["pairing_code"]) == 10
    assert len(pkg["workstreams"]) >= 2
    assert len(pkg["private_tooling_repos"]) >= 1
    assert len(pkg["public_demos"]) >= 1


if __name__ == "__main__":
    os.chdir(ROOT)
    test_mcp_tools_exist()
    test_hermes_soul_exists()
    test_docs_exist()
    test_repo_validation_passes()
    test_security_scan_passes()
    test_pipeline_runs_on_example()
    print("Smoke tests passed")
