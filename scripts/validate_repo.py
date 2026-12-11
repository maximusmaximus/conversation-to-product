#!/usr/bin/env python3
"""
validate_repo.py — Consistency and contract validator for conversation-to-product.

Verifies:
- Required files & directory layout exist
- mcp/tools.json is valid JSON with complete tool schemas
- Hermes skill files have valid YAML-style frontmatter (name + description)
- Pairing code prefix is standardized on CTP- (no stale C2P- docs mismatch)
- Relative links inside docs/*.html resolve to existing files
- CI workflow does not retain placeholder echo stubs
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import List

REQUIRED_FILES = [
    "README.md",
    "PROCESS.md",
    "mcp/tools.json",
    "hermes/soul.md",
    "hermes/SKILL.md",
    "hermes/skills/plan.md",
    "hermes/skills/dogfood-meta.md",
    "hermes/skills/dogfood-repair.md",
    "hermes/skills/dogfood-continuous.md",
    "grokbot/main-prompt.md",
    "grokbot/prompts.md",
    "grokbot/dogfood-prompts.md",
    "telegram/ONBOARDING.md",
    "dogfood/README.md",
    "docs/index.html",
    "docs/pair.html",
    "docs/history.html",
    "docs/share.html",
    "docs/ci-pulse.html",
    "docs/admin.html",
    "docs/PRODUCT_DECISIONS.md",
    "docs/config.json",
    "docs/assets/styles.css",
    "docs/assets/c2p-client.js",
    "docs/assets/transcript-tools.js",
    "config/public-visibility.json",
    "scripts/security_scan.py",
    "scripts/pipeline_cli.py",
    "scripts/visibility_cli.py",
    "scripts/dogfood_e2e.py",
    "scripts/ci_signal_triage.py",
    "worker/wrangler.jsonc",
    "worker/src/index.ts",
    ".github/workflows/ci.yml",
    ".github/workflows/pages.yml",
    ".github/workflows/dogfood.yml",
    ".github/workflows/sync-visibility.yml",
]

REQUIRED_MCP_TOOLS = {
    "create_plan",
    "scaffold_private_repo",
    "generate_demo",
    "update_status",
    "list_history",
    "report_signal",
    "get_ci_digest",
}

HREF_RE = re.compile(r'href=["\']([^"\']+)["\']', re.IGNORECASE)
STALE_PREFIX_RE = re.compile(r"\bC2P-[A-Z0-9]{4,8}\b")


def validate_repository(root: Path) -> List[str]:
    errors: List[str] = []

    for rel in REQUIRED_FILES:
        if not (root / rel).exists():
            errors.append(f"Missing required file: {rel}")

    # Validate mcp/tools.json
    tools_path = root / "mcp/tools.json"
    if tools_path.exists():
        try:
            data = json.loads(tools_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            errors.append(f"Invalid JSON in mcp/tools.json: {exc}")
            data = {}
        tools = data.get("tools", [])
        if not isinstance(tools, list) or len(tools) < len(REQUIRED_MCP_TOOLS):
            errors.append("mcp/tools.json must define a 'tools' array with core pipeline tools")
        else:
            seen = set()
            for tool in tools:
                name = tool.get("name")
                desc = tool.get("description")
                schema = tool.get("inputSchema")
                if not name or not desc or not isinstance(schema, dict):
                    errors.append(f"Incomplete MCP tool definition: {tool}")
                else:
                    if name in seen:
                        errors.append(f"Duplicate MCP tool name: {name}")
                    seen.add(name)
            missing_tools = REQUIRED_MCP_TOOLS - seen
            if missing_tools:
                errors.append(f"Missing core MCP tools in mcp/tools.json: {sorted(missing_tools)}")

    # Validate Hermes skill frontmatter
    skill_files = [root / "hermes/SKILL.md"] + sorted((root / "hermes/skills").glob("*.md"))
    for sf in skill_files:
        if not sf.exists():
            continue
        text = sf.read_text(encoding="utf-8")
        rel = str(sf.relative_to(root)).replace("\\", "/")
        if not text.startswith("---"):
            errors.append(f"{rel} missing YAML frontmatter delimiter '---'")
            continue
        parts = text.split("---", 2)
        if len(parts) < 3:
            errors.append(f"{rel} has unclosed YAML frontmatter")
            continue
        fm = parts[1]
        if "name:" not in fm or "description:" not in fm:
            errors.append(f"{rel} frontmatter must include both 'name:' and 'description:'")

    # Validate standardized pairing code prefix in user-facing docs
    for rel in ["README.md", "telegram/ONBOARDING.md", "docs/pair.html"]:
        p = root / rel
        if p.exists():
            content = p.read_text(encoding="utf-8")
            if STALE_PREFIX_RE.search(content):
                errors.append(
                    f"{rel} uses non-canonical 'C2P-' pairing prefix; standardize on 'CTP-XXXXXX'"
                )

    # Validate relative href targets in docs/*.html
    docs_dir = root / "docs"
    if docs_dir.exists():
        for html_file in sorted(docs_dir.glob("*.html")):
            content = html_file.read_text(encoding="utf-8")
            rel = str(html_file.relative_to(root)).replace("\\", "/")
            for href in HREF_RE.findall(content):
                if (
                    href.startswith("http://")
                    or href.startswith("https://")
                    or href.startswith("#")
                    or href.startswith("mailto:")
                    or href.startswith("javascript:")
                    or "${" in href
                ):
                    continue
                target_path = href.split("?", 1)[0].split("#", 1)[0]
                if not target_path:
                    continue
                resolved = (html_file.parent / target_path).resolve()
                if not resolved.exists():
                    errors.append(f"{rel} references missing local href target: {href}")

    # Validate private-by-default visibility policy file
    vis_path = root / "config/public-visibility.json"
    if vis_path.exists():
        try:
            vis = json.loads(vis_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            errors.append(f"Invalid JSON in config/public-visibility.json: {exc}")
            vis = {}
        if vis.get("default_project_visibility") != "private":
            errors.append("config/public-visibility.json must keep default_project_visibility == 'private'")
        if not isinstance(vis.get("public_projects"), list):
            errors.append("config/public-visibility.json must define a 'public_projects' array")

    # Validate CI & Dogfood workflows have no leftover placeholder stubs and enforce PR-only flow
    ci_path = root / ".github/workflows/ci.yml"
    if ci_path.exists():
        ci_text = ci_path.read_text(encoding="utf-8")
        if "placeholder" in ci_text.lower():
            errors.append(".github/workflows/ci.yml still contains placeholder steps")

    dogfood_path = root / ".github/workflows/dogfood.yml"
    if dogfood_path.exists():
        df_text = dogfood_path.read_text(encoding="utf-8")
        if "stub" in df_text.lower() or "placeholder" in df_text.lower():
            errors.append(".github/workflows/dogfood.yml still contains stub/placeholder steps")
        if "gh pr create" not in df_text:
            errors.append(".github/workflows/dogfood.yml must submit improvements via Pull Request (gh pr create)")

    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate conversation-to-product repository integrity.")
    parser.add_argument("--root", default=".", help="Repository root directory")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    errors = validate_repository(root)
    if errors:
        print(f"REPO VALIDATION FAILED ({len(errors)} issue(s)):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print(f"REPO VALIDATION PASSED: {root}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
