#!/usr/bin/env python3
"""
visibility_cli.py — Repo-controlled public visibility tooling for Conversation-to-Product.

Enforces the dual-gate visibility policy:
1. All projects default to PRIVATE (`default_project_visibility: "private"`).
2. Only this repository (`config/public-visibility.json`, merged via PR) can authorize
   projects to be made public (`allow` / `revoke`).
3. Projects only become publicly visible when ALSO explicitly switched ON in the Admin view.

Zero external dependencies (Python 3.7+ stdlib only).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List

ROOT = Path(__file__).resolve().parent.parent
POLICY_PATH = ROOT / "config/public-visibility.json"
DEFAULT_API_URL = "https://conversation-to-product-api.maxinfeld-artshow.workers.dev"


def normalize_identifier(raw: str) -> str:
    cleaned = raw.strip()
    upper = cleaned.upper()
    if upper.startswith("C2P-"):
        return "CTP-" + upper[4:]
    if upper.startswith("CTP-"):
        return upper
    return cleaned


def load_policy(path: Path = POLICY_PATH) -> Dict[str, Any]:
    if not path.exists():
        return {
            "schema_version": 1,
            "default_project_visibility": "private",
            "require_repo_approval": True,
            "public_surfaces": {
                "history": False,
                "pair": False,
                "share": False,
                "demos": False,
            },
            "public_projects": [],
        }
    data = json.loads(path.read_text(encoding="utf-8"))
    data["default_project_visibility"] = "private"
    data.setdefault("require_repo_approval", True)
    data.setdefault(
        "public_surfaces",
        {"history": False, "pair": False, "share": False, "demos": False},
    )
    data.setdefault("public_projects", [])
    return data


def save_policy(policy: Dict[str, Any], path: Path = POLICY_PATH) -> None:
    policy["default_project_visibility"] = "private"
    policy["public_projects"] = sorted(
        {normalize_identifier(x) for x in policy.get("public_projects", []) if str(x).strip()}
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(policy, indent=2) + "\n", encoding="utf-8")


def parse_bool_flag(val: str) -> bool:
    low = val.strip().lower()
    if low in {"1", "true", "on", "yes", "enable", "enabled"}:
        return True
    if low in {"0", "false", "off", "no", "disable", "disabled"}:
        return False
    raise ValueError(f"Expected on/off boolean flag, got: {val}")


def sync_policy_live(policy: Dict[str, Any], api_url: str, token: str) -> Dict[str, Any]:
    url = f"{api_url.rstrip('/')}/api/admin/visibility/sync-repo"
    body = json.dumps({"policy": policy}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {token}",
            "User-Agent": "conversation-to-product-visibility-cli/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_live_health(api_url: str) -> Dict[str, Any]:
    req = urllib.request.Request(
        f"{api_url.rstrip('/')}/api/health",
        headers={"Accept": "application/json", "User-Agent": "conversation-to-product-visibility-cli/1.0"},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Manage repo-governed public visibility settings.")
    parser.add_argument("--policy-file", default=str(POLICY_PATH), help="Path to public-visibility.json")
    parser.add_argument("--api-url", default=os.environ.get("C2P_API_URL", DEFAULT_API_URL))
    sub = parser.add_subparsers(dest="command", required=True)

    p_status = sub.add_parser("status", help="Show local repo policy and live Cloudflare Worker visibility state")
    p_status.add_argument("--api-url", dest="sub_api_url", default=None, help="Cloudflare Worker API URL")

    p_allow = sub.add_parser("allow", help="Authorize a project in the repo allowlist for public visibility")
    p_allow.add_argument("--code", required=True, help="Pairing code (CTP-XXXXXX) or share_id")

    p_revoke = sub.add_parser("revoke", help="Remove a project from the repo public allowlist (private only)")
    p_revoke.add_argument("--code", required=True, help="Pairing code (CTP-XXXXXX) or share_id")

    p_surf = sub.add_parser("set-surfaces", help="Toggle public surface settings in repo policy")
    p_surf.add_argument("--history", default=None, help="on|off")
    p_surf.add_argument("--pair", default=None, help="on|off")
    p_surf.add_argument("--share", default=None, help="on|off")
    p_surf.add_argument("--demos", default=None, help="on|off")
    p_surf.add_argument("--require-repo-approval", default=None, help="on|off")

    sub.add_parser("lockdown", help="Set all projects private and turn all public surfaces OFF")
    p_sync = sub.add_parser("sync", help="Push config/public-visibility.json to live Worker (requires C2P_ADMIN_TOKEN)")
    p_sync.add_argument("--api-url", dest="sub_api_url", default=None, help="Cloudflare Worker API URL")

    args = parser.parse_args(argv)
    effective_api_url = getattr(args, "sub_api_url", None) or args.api_url
    policy_path = Path(args.policy_file)
    policy = load_policy(policy_path)

    if args.command == "status":
        print("=== Repo Policy (config/public-visibility.json) ===")
        print(json.dumps(policy, indent=2))
        try:
            health = fetch_live_health(effective_api_url)
            print("=== Live Cloudflare Worker Policy ===")
            print(
                json.dumps(
                    {
                        "default_visibility": health.get("default_visibility"),
                        "visibility_policy": health.get("visibility_policy"),
                        "counts": health.get("counts"),
                    },
                    indent=2,
                )
            )
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            print(f"Live Worker unreachable: {exc}", file=sys.stderr)
        return 0

    if args.command == "allow":
        ident = normalize_identifier(args.code)
        items = list(policy.get("public_projects", []))
        if ident not in items:
            items.append(ident)
        policy["public_projects"] = items
        save_policy(policy, policy_path)
        print(f"Authorized '{ident}' in {policy_path}. Submit a PR and enable it in Admin View to publish.")
        return 0

    if args.command == "revoke":
        ident = normalize_identifier(args.code)
        policy["public_projects"] = [
            x for x in policy.get("public_projects", []) if normalize_identifier(x).lower() != ident.lower()
        ]
        save_policy(policy, policy_path)
        print(f"Revoked '{ident}' from {policy_path} (private only). Submit a PR and sync in Admin View.")
        return 0

    if args.command == "set-surfaces":
        surfaces = dict(policy.get("public_surfaces", {}))
        for key in ("history", "pair", "share", "demos"):
            val = getattr(args, key)
            if val is not None:
                surfaces[key] = parse_bool_flag(val)
        policy["public_surfaces"] = surfaces
        if args.require_repo_approval is not None:
            policy["require_repo_approval"] = parse_bool_flag(args.require_repo_approval)
        save_policy(policy, policy_path)
        print(f"Updated repo visibility policy in {policy_path}:")
        print(json.dumps(policy, indent=2))
        return 0

    if args.command == "lockdown":
        policy["require_repo_approval"] = True
        policy["public_surfaces"] = {"history": False, "pair": False, "share": False, "demos": False}
        policy["public_projects"] = []
        save_policy(policy, policy_path)
        print(f"LOCKDOWN APPLIED in {policy_path}: all projects private, all public surfaces OFF.")
        return 0

    if args.command == "sync":
        token = os.environ.get("C2P_ADMIN_TOKEN", "").strip()
        if not token:
            print(
                "ERROR: C2P_ADMIN_TOKEN env var is required for CLI sync (or click 'Sync Repo Policy' in the Admin View).",
                file=sys.stderr,
            )
            return 1
        result = sync_policy_live(policy, effective_api_url, token)
        print(json.dumps(result, indent=2))
        return 0

    return 0


if __name__ == "__main__":
    sys.exit(main())
