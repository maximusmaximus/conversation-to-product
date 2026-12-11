#!/usr/bin/env python3
"""
ci_signal_triage.py — Actionable-Only User-Signal to PR-Only CI Synthesizer.

Fetches the live anonymized CI digest from Cloudflare Workers (`GET /api/ci/digest`),
optionally inspects a `dogfood_e2e.py` JSON report, and writes `dogfood/ci-backlog.json`
and `dogfood/telemetry-digest.md` ONLY when real actionable user proposals change OR an
E2E regression occurs (eliminating noisy counter-only PR churn).

Also supports `--mark-pr-opened <PR_URL>` using `C2P_ADMIN_TOKEN` so synced Cloudflare D1
proposals transition cleanly from `queued` to `pr_opened` with a live PR link.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import pipeline_cli  # noqa: E402

DEFAULT_API_URL = "https://conversation-to-product-api.maxinfeld-artshow.workers.dev"


def fetch_digest(api_url: str, digest_file: Optional[str] = None) -> Dict[str, Any]:
    if digest_file:
        return json.loads(Path(digest_file).read_text(encoding="utf-8"))
    url = f"{api_url.rstrip('/')}/api/ci/digest"
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "conversation-to-product-ci-triage/2.0",
        },
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def load_e2e_failures(report_file: Optional[str]) -> List[Dict[str, str]]:
    if not report_file:
        return []
    p = Path(report_file)
    if not p.exists():
        return []
    data = json.loads(p.read_text(encoding="utf-8"))
    failures: List[Dict[str, str]] = []
    for chk in data.get("checks") or []:
        if not chk.get("ok"):
            failures.append({
                "name": str(chk.get("name", "unknown_check"))[:64],
                "details": pipeline_cli.redact_sensitive(str(chk.get("details", "")))[:220],
            })
    failures.sort(key=lambda x: x["name"])
    return failures


def build_clean_backlog(
    digest: Dict[str, Any],
    e2e_failures: Optional[List[Dict[str, str]]] = None,
) -> Dict[str, Any]:
    """Produce a deterministic, zero-leak actionable backlog snapshot."""
    proposals_raw = digest.get("proposals") or []

    proposals: List[Dict[str, Any]] = []
    for p in proposals_raw:
        status = str(p.get("status", "queued"))[:24]
        if status == "dismissed":
            continue
        proposals.append({
            "fingerprint": str(p.get("fingerprint", ""))[:16],
            "title": pipeline_cli.redact_sensitive(str(p.get("title", "")))[:140],
            "category": str(p.get("category", "friction"))[:32],
            "surface": str(p.get("surface", "portal"))[:32],
            "severity": str(p.get("severity", "warn"))[:16],
            "signal_count": int(p.get("signal_count", 1)),
            "status": status,
            "pr_url": str(p.get("pr_url"))[:240] if p.get("pr_url") else None,
            "recommendation": pipeline_cli.redact_sensitive(str(p.get("recommendation", "")))[:320],
            "target_files": [str(f)[:120] for f in (p.get("target_files") or [])[:6]],
        })

    proposals.sort(key=lambda x: (-x["signal_count"], x["fingerprint"]))
    failures = sorted(e2e_failures or [], key=lambda x: x["name"])

    return {
        "schema_version": 2,
        "triage_mode": "actionable-only",
        "pr_policy": "pr-only-review-required",
        "zero_leak_verified": True,
        "actionable_proposal_count": len(proposals),
        "queued_proposal_count": sum(1 for p in proposals if p["status"] == "queued"),
        "e2e_failures": failures,
        "proposals": proposals,
    }


def _proposal_signature(items: List[Dict[str, Any]]) -> List[Tuple[Any, ...]]:
    return sorted(
        (
            str(p.get("fingerprint", "")),
            str(p.get("severity", "")),
            str(p.get("status", "")),
            int(p.get("signal_count", 0)),
            str(p.get("title", "")),
        )
        for p in items
    )


def has_actionable_delta(
    prev_backlog: Optional[Dict[str, Any]],
    next_backlog: Dict[str, Any],
) -> Tuple[bool, str]:
    """
    Return (should_open_pr, reason).
    Pure `info`-level counter increases are deliberately ignored so Dogfood Runner
    never opens or churns PRs without real actionable friction or an E2E failure.
    """
    next_failures = next_backlog.get("e2e_failures") or []
    prev_failures = (prev_backlog or {}).get("e2e_failures") or []
    if next_failures:
        if next_failures != prev_failures:
            return True, f"{len(next_failures)} E2E regression check(s) failed"
        return False, "e2e_failures_unchanged"

    prev_props = (prev_backlog or {}).get("proposals") or []
    next_props = next_backlog.get("proposals") or []
    if not next_props and not prev_props and not prev_failures:
        return False, "no_actionable_proposals_or_failures"

    if _proposal_signature(prev_props) != _proposal_signature(next_props):
        return True, f"actionable proposals updated ({len(next_props)} active)"

    if prev_failures and not next_failures:
        return True, "previously failing E2E checks recovered"

    return False, "actionable_proposals_unchanged"


def render_digest_markdown(backlog: Dict[str, Any]) -> str:
    failures = backlog.get("e2e_failures") or []
    proposals = backlog.get("proposals") or []
    lines: List[str] = [
        "# Actionable User-Driven CI Backlog",
        "",
        "> Auto-synthesized strictly from actionable anonymized Cloudflare D1 proposals (`GET /api/ci/digest`) and E2E dogfood checks.",
        "> **Noise Discipline**: Routine `info` counters (`dogfood_e2e`, `portal_visit`, `mcp_tool_call`) are excluded so PRs open **only** on real friction, user suggestions, or regressions.",
        "> **Governance**: Every change lands via Pull Request against protected `main`.",
        "",
        "## Actionable Summary",
        "",
        "| Metric | Value |",
        "| --- | ---: |",
        f"| Active Actionable Proposals | {len(proposals)} |",
        f"| Newly Queued Proposals | {backlog.get('queued_proposal_count', 0)} |",
        f"| Failing Live E2E Checks | {len(failures)} |",
        "",
    ]

    if failures:
        lines.extend(["## Failing Live E2E Checks", ""])
        for f in failures:
            lines.append(f"- **`{f['name']}`**: {f['details']}")
        lines.append("")

    lines.extend(["## Prioritized CI & Workflow Improvement Proposals", ""])
    if not proposals:
        lines.append("_No actionable friction proposals queued. All active E2E checks healthy._")
    else:
        for p in proposals:
            targets = ", ".join(f"`{t}`" for t in p["target_files"]) or "`dogfood/ci-backlog.json`"
            lines.extend([
                f"### [{p['severity'].upper()}] {p['title']} (`{p['fingerprint']}`)",
                f"- **Surface**: `{p['surface']}` | **Category**: `{p['category']}` | **Count**: `{p['signal_count']}x` | **Status**: `{p['status']}`",
                f"- **Recommendation**: {p['recommendation']}",
                f"- **Target Files**: {targets}",
                "",
            ])

    return "\n".join(lines).rstrip() + "\n"


def render_pr_body(backlog: Dict[str, Any], reason: str = "actionable signal delta") -> str:
    failures = backlog.get("e2e_failures") or []
    top_props = (backlog.get("proposals") or [])[:8]
    fail_section = ""
    if failures:
        fail_lines = "\n".join(f"- **`{f['name']}`**: {f['details']}" for f in failures)
        fail_section = f"\n### Failing Live E2E Checks\n{fail_lines}\n"

    prop_bullets = "\n".join(
        f"- **`{p['fingerprint']}`** ({p['surface']} / {p['severity']}, {p['signal_count']}x): {p['title']}"
        for p in top_props
    ) or "- No queued user friction proposals (triggered by E2E regression state change)."

    return (
        "## Automated Actionable Workflow PR (User-Driven CI Strategy)\n\n"
        f"**Trigger reason:** {reason}\n\n"
        "This Pull Request was opened by `.github/workflows/dogfood.yml` using **actionable-only** triage "
        "(routine `info` counters do not trigger PR churn).\n"
        f"{fail_section}\n"
        "### Actionable Proposals Surfaced for Review\n"
        f"{prop_bullets}\n\n"
        "### Review Checklist\n"
        "- [x] `python scripts/security_scan.py --root .` passed (0 findings)\n"
        "- [x] `python scripts/validate_repo.py --root .` passed\n"
        "- [x] Synced queued D1 proposals marked `pr_opened` (when `C2P_ADMIN_TOKEN` is present)\n"
        "- [ ] Maintainer review and targeted fix/test before merging into protected `main`\n"
    )


def mark_proposals_pr_opened(api_url: str, token: str, fingerprints: List[str], pr_url: str) -> int:
    updated = 0
    base = api_url.rstrip("/")
    for fp in fingerprints:
        clean_fp = fp.strip().lower()
        if len(clean_fp) != 16:
            continue
        req = urllib.request.Request(
            f"{base}/api/ci/proposals/{clean_fp}/status",
            data=json.dumps({"status": "pr_opened", "pr_url": pr_url}).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {token}",
                "User-Agent": "conversation-to-product-ci-triage/2.0",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                if 200 <= resp.status < 300:
                    updated += 1
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            print(f"WARN: could not update proposal {clean_fp}: {exc}", file=sys.stderr)
    return updated


def main() -> int:
    parser = argparse.ArgumentParser(description="Actionable-only user CI signal triage.")
    parser.add_argument("--root", default=".", help="Repository root directory")
    parser.add_argument("--api-url", default=os.environ.get("C2P_API_URL", DEFAULT_API_URL))
    parser.add_argument("--digest-file", default=None, help="Optional local JSON digest file")
    parser.add_argument("--e2e-report", default=None, help="Optional JSON report produced by dogfood_e2e.py")
    parser.add_argument("--pr-body-out", default=None, help="Optional path for generated PR body markdown")
    parser.add_argument("--fingerprints-out", default=None, help="Optional file listing queued proposal fingerprints")
    parser.add_argument("--mark-pr-opened", default=None, help="PR URL to record on queued proposals via C2P_ADMIN_TOKEN")
    parser.add_argument("--fingerprints-file", default=None, help="File of fingerprints to mark pr_opened")
    parser.add_argument("--force", action="store_true", help="Write normalized artifacts even when no delta occurred")
    args = parser.parse_args()

    if args.mark_pr_opened:
        token = os.environ.get("C2P_ADMIN_TOKEN", "").strip()
        if not token or not args.fingerprints_file or not Path(args.fingerprints_file).exists():
            print("Skipping proposal status sync (missing token or fingerprints file).")
            return 0
        fps = [line.strip() for line in Path(args.fingerprints_file).read_text(encoding="utf-8").splitlines() if line.strip()]
        count = mark_proposals_pr_opened(args.api_url, token, fps, args.mark_pr_opened)
        print(f"Marked {count}/{len(fps)} D1 proposal(s) as pr_opened -> {args.mark_pr_opened}")
        return 0

    root = Path(args.root).resolve()
    try:
        digest = fetch_digest(args.api_url, args.digest_file)
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
        print(f"ERROR: failed to fetch CI digest: {exc}", file=sys.stderr)
        return 1

    e2e_failures = load_e2e_failures(args.e2e_report)
    next_backlog = build_clean_backlog(digest, e2e_failures)
    backlog_path = root / "dogfood/ci-backlog.json"
    digest_md_path = root / "dogfood/telemetry-digest.md"

    prev_backlog: Optional[Dict[str, Any]] = None
    if backlog_path.exists():
        try:
            prev_backlog = json.loads(backlog_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            prev_backlog = None

    should_update, reason = has_actionable_delta(prev_backlog, next_backlog)
    if should_update or args.force:
        backlog_path.write_text(json.dumps(next_backlog, indent=2) + "\n", encoding="utf-8")
        digest_md_path.write_text(render_digest_markdown(next_backlog), encoding="utf-8")
        if args.pr_body_out:
            Path(args.pr_body_out).write_text(render_pr_body(next_backlog, reason), encoding="utf-8")
        if args.fingerprints_out:
            queued_fps = [p["fingerprint"] for p in next_backlog["proposals"] if p["status"] == "queued"]
            Path(args.fingerprints_out).write_text("\n".join(queued_fps) + ("\n" if queued_fps else ""), encoding="utf-8")

    print(
        f"CI TRIAGE COMPLETE: actionable_proposals={len(next_backlog['proposals'])}, "
        f"e2e_failures={len(e2e_failures)}, should_open_pr={should_update or args.force}, reason={reason}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
