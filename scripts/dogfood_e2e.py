#!/usr/bin/env python3
"""
dogfood_e2e.py — Continuous Agentic E2E Dogfood Runner.

Validates:
1. Local deterministic pipeline on canonical & meta-recursive self-transcripts
2. Live Cloudflare Worker health, pairing lookup, public share view, MCP JSON-RPC,
   and CI digest endpoints
3. Zero-leak scan on all synthesized outputs
4. Emits an anonymized `dogfood_e2e` signal back to Cloudflare so CI health is tracked
   alongside real user telemetry.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Tuple

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import pipeline_cli  # noqa: E402
import security_scan  # noqa: E402

DEFAULT_API_URL = "https://conversation-to-product-api.maxinfeld-artshow.workers.dev"


def http_json(
    url: str,
    method: str = "GET",
    payload: Dict[str, Any] | None = None,
    timeout: float = 12.0,
) -> Tuple[int, Dict[str, Any]]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "Accept": "application/json",
        "User-Agent": "conversation-to-product-dogfood-e2e/1.0",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8")
            return resp.status, json.loads(body)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            parsed = {"raw_error": raw[:200]}
        return exc.code, parsed


def run_local_dogfood() -> List[Dict[str, Any]]:
    checks: List[Dict[str, Any]] = []

    # 1. Canonical worked example transcript
    sample = (ROOT / "examples/1bit-audio-merge.md").read_text(encoding="utf-8")
    pkg = pipeline_cli.build_product_package(sample, deadline="2026-12-19")
    findings = security_scan.scan_text(json.dumps(pkg), "dogfood-1bit-output.json")
    checks.append({
        "name": "local_canonical_pipeline",
        "ok": (
            pkg["pairing_code"].startswith("CTP-")
            and len(pkg["workstreams"]) >= 2
            and len(pkg["private_tooling_repos"]) >= 1
            and len(pkg["public_demos"]) >= 1
            and len(findings) == 0
        ),
        "details": f"{len(pkg['workstreams'])} workstreams, {len(findings)} leak findings",
    })

    # 2. Meta-recursive self-application (README + PROCESS as transcript)
    self_transcript = (
        (ROOT / "README.md").read_text(encoding="utf-8")
        + "\n\n"
        + (ROOT / "PROCESS.md").read_text(encoding="utf-8")
    )
    meta_pkg = pipeline_cli.build_product_package(
        self_transcript, title="Conversation-to-Product Meta Self-Improvement"
    )
    meta_findings = security_scan.scan_text(json.dumps(meta_pkg), "dogfood-meta-output.json")
    checks.append({
        "name": "meta_recursive_self_application",
        "ok": (
            len(meta_pkg["workstreams"]) >= 3
            and len(meta_pkg["private_tooling_repos"]) >= 2
            and len(meta_findings) == 0
        ),
        "details": f"{len(meta_pkg['workstreams'])} self-workstreams, {len(meta_findings)} leak findings",
    })

    return checks


def run_live_worker_dogfood(api_url: str) -> List[Dict[str, Any]]:
    base = api_url.rstrip("/")
    checks: List[Dict[str, Any]] = []

    # 1. Health check (must enforce private-by-default, invite-only access, and omit private project total)
    status, health = http_json(f"{base}/api/health")
    counts = health.get("counts") or {}
    checks.append({
        "name": "worker_health",
        "ok": (
            status == 200
            and health.get("ok") is True
            and health.get("pr_policy") == "pr-only-review-required"
            and health.get("default_visibility") == "private"
            and health.get("access_mode") == "invite-only-approval-queue"
            and "projects" not in counts
        ),
        "details": (
            f"HTTP {status}, version={health.get('version')}, "
            f"ai={health.get('workers_ai_enabled')}, access={health.get('access_mode')}"
        ),
    })

    # 2. Public config & Google auth discovery
    status, pub_cfg = http_json(f"{base}/api/public/config")
    checks.append({
        "name": "worker_public_config",
        "ok": (
            status == 200
            and pub_cfg.get("defaultProjectVisibility") == "private"
            and pub_cfg.get("accessMode") == "invite-only-approval-queue"
        ),
        "details": (
            f"HTTP {status}, googleAuthEnabled={pub_cfg.get('googleAuthEnabled')}, "
            f"workersAiEnabled={pub_cfg.get('workersAiEnabled')}"
        ),
    })

    # 3. Unauthenticated project creation & MCP write tools must fail closed with 401
    status_create, _ = http_json(
        f"{base}/api/projects",
        method="POST",
        payload={"transcript": "- Unauthenticated probe must return 401"},
    )
    checks.append({
        "name": "worker_create_auth_gate",
        "ok": status_create == 401,
        "details": f"HTTP {status_create} (unauthenticated POST /api/projects blocked)",
    })

    status_mcp_write, _ = http_json(
        f"{base}/mcp",
        method="POST",
        payload={
            "jsonrpc": "2.0",
            "id": "dogfood-unauth-write",
            "method": "tools/call",
            "params": {
                "name": "update_status",
                "arguments": {"pairing_code": "CTP-1BIT01", "status": "complete", "progress": 100},
            },
        },
    )
    checks.append({
        "name": "worker_mcp_write_auth_gate",
        "ok": status_mcp_write == 401,
        "details": f"HTTP {status_mcp_write} (unauthenticated MCP write blocked)",
    })

    # 3. Fail-closed private-by-default check on Pair & Share endpoints
    vis_policy = health.get("visibility_policy") or {}
    status_pair, proj = http_json(f"{base}/api/projects/CTP-1BIT01")
    pair_ok = (
        (status_pair == 403 and proj.get("private") is True)
        if not vis_policy.get("public_pair_enabled")
        else status_pair in {200, 403}
    )
    checks.append({
        "name": "worker_pair_visibility_gate",
        "ok": pair_ok,
        "details": f"HTTP {status_pair}, public_pair_enabled={vis_policy.get('public_pair_enabled')}",
    })

    status_share, share = http_json(f"{base}/api/share/1bit-audio-gtm")
    share_ok = (
        (status_share == 403 and share.get("private") is True)
        if not vis_policy.get("public_share_enabled")
        else status_share in {200, 403}
    )
    checks.append({
        "name": "worker_share_visibility_gate",
        "ok": share_ok,
        "details": f"HTTP {status_share}, public_share_enabled={vis_policy.get('public_share_enabled')}",
    })

    # 4. Admin route must fail closed for unauthenticated requests
    status_admin, _ = http_json(f"{base}/api/admin/overview")
    checks.append({
        "name": "worker_admin_auth_gate",
        "ok": status_admin == 401,
        "details": f"HTTP {status_admin} (unauthenticated blocked)",
    })

    # 5. MCP JSON-RPC tools/list + list_history call
    status, mcp_list = http_json(
        f"{base}/mcp",
        method="POST",
        payload={"jsonrpc": "2.0", "id": "dogfood-list", "method": "tools/list"},
    )
    tool_names = [t.get("name") for t in mcp_list.get("result", {}).get("tools", [])]
    required_tools = {"create_plan", "update_status", "list_history", "report_signal", "get_ci_digest"}
    checks.append({
        "name": "worker_mcp_tools_list",
        "ok": status == 200 and required_tools.issubset(set(tool_names)),
        "details": f"HTTP {status}, tools={len(tool_names)}",
    })

    status, mcp_call = http_json(
        f"{base}/mcp",
        method="POST",
        payload={
            "jsonrpc": "2.0",
            "id": "dogfood-call",
            "method": "tools/call",
            "params": {"name": "list_history", "arguments": {"limit": 5}},
        },
    )
    checks.append({
        "name": "worker_mcp_list_history",
        "ok": status == 200 and mcp_call.get("result", {}).get("isError") is False,
        "details": f"HTTP {status}, isError={mcp_call.get('result', {}).get('isError')}",
    })

    # 6. CI Digest endpoint
    status, digest = http_json(f"{base}/api/ci/digest")
    checks.append({
        "name": "worker_ci_digest",
        "ok": status == 200 and digest.get("ok") is True and "metrics" in digest,
        "details": f"HTTP {status}, total_signals={digest.get('metrics', {}).get('total_signals')}",
    })

    return checks


def main() -> int:
    parser = argparse.ArgumentParser(description="Run E2E dogfood suite for Conversation-to-Product.")
    parser.add_argument("--api-url", default=DEFAULT_API_URL, help="Live Cloudflare Worker API base URL")
    parser.add_argument("--skip-live", action="store_true", help="Run local pipeline checks only")
    parser.add_argument("--report", default=None, help="Optional path to write JSON report")
    args = parser.parse_args()

    started = time.time()
    checks = run_local_dogfood()
    if not args.skip_live:
        try:
            checks.extend(run_live_worker_dogfood(args.api_url))
        except Exception as exc:  # noqa: BLE001
            checks.append({"name": "worker_connectivity", "ok": False, "details": str(exc)})

    duration_ms = int((time.time() - started) * 1000)
    passed = sum(1 for c in checks if c["ok"])
    failed = [c for c in checks if not c["ok"]]

    report = {
        "ok": len(failed) == 0,
        "passed": passed,
        "total": len(checks),
        "duration_ms": duration_ms,
        "checks": checks,
    }

    if not args.skip_live:
        pipeline_cli.emit_ci_signal(
            signal_type="dogfood_e2e" if not failed else "dogfood_failure",
            surface="dogfood",
            severity="info" if not failed else "error",
            summary=(
                f"Continuous dogfood E2E passed ({passed}/{len(checks)}) in {duration_ms}ms"
                if not failed
                else f"Continuous dogfood E2E failed ({len(failed)} failure(s)): {failed[0]['name']}"
            ),
            metadata={"passed": passed, "total": len(checks), "duration_ms": duration_ms},
            api_url=args.api_url,
        )

    if args.report:
        Path(args.report).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")

    for item in checks:
        mark = "PASS" if item["ok"] else "FAIL"
        print(f"[{mark}] {item['name']}: {item['details']}")

    if failed:
        print(f"DOGFOOD E2E FAILED: {len(failed)} check(s) failed.", file=sys.stderr)
        return 1

    print(f"DOGFOOD E2E PASSED: {passed}/{len(checks)} checks in {duration_ms}ms.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
