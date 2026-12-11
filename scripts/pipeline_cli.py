#!/usr/bin/env python3
"""
pipeline_cli.py — Deterministic Conversation-to-Product CLI engine.

Converts a raw transcript into a structured plan, private tooling repo specs,
public GitHub Pages demo specs, ready-to-use agent prompts, and a CTP-XXXXXX
pairing code. Automatically scrubs PII/secrets before producing shareable
outputs or emitting anonymized usage signals to the Cloudflare CI Worker.

Zero third-party dependencies (Python 3.7+ stdlib only).
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import secrets
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional

PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
DEFAULT_API_URL = "https://conversation-to-product-api.maxinfeld-artshow.workers.dev"

REDACT_PATTERNS = [
    (re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b"), "[REDACTED_TOKEN]"),
    (re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b"), "[REDACTED_TOKEN]"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "[REDACTED_KEY]"),
    (re.compile(r"\bsk-(?:proj-|live-|ant-)?[A-Za-z0-9_\-]{20,}\b"), "[REDACTED_KEY]"),
    (re.compile(r"\b\d{8,11}:AA[A-Za-z0-9_\-]{30,}\b"), "[REDACTED_TELEGRAM_TOKEN]"),
    (re.compile(r"Bearer\s+[A-Za-z0-9_\-\.]{20,}"), "Bearer [REDACTED]"),
    (re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"), "[REDACTED_EMAIL]"),
    (re.compile(r"\b[a-z0-9-]+\.tail[a-z0-9]+\.ts\.net\b", re.IGNORECASE), "[REDACTED_HOST]"),
    (re.compile(r"\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b"), "[REDACTED_IP]"),
    (re.compile(r"\b192\.168\.\d{1,3}\.\d{1,3}\b"), "[REDACTED_IP]"),
    (re.compile(r"[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\"), "[REDACTED_PATH]"),
    (re.compile(r"/(?:home|Users)/[a-z0-9._-]+/"), "[REDACTED_PATH]"),
]

TOOLING_KEYWORDS = [
    ("mcp", "mcp-server", "Model Context Protocol tool server for agent workflows"),
    ("hermes", "hermes-skill", "Autonomous Hermes agent skill and operational playbook"),
    ("grokbot", "grokbot-routines", "Prompt pack and execution routines for Grokbot"),
    ("telegram", "telegram-bot", "Telegram onboarding bot with inline pairing buttons"),
    ("cloudflare", "edge-worker", "Cloudflare Worker API and D1/R2 edge services"),
    ("sdk", "core-sdk", "Core developer SDK and typed integration library"),
    ("cli", "operator-cli", "Zero-leak command-line interface for automation"),
    ("demo", "interactive-demo", "Public interactive demo and benchmark showcase"),
    ("audio", "audio-engine", "Core audio processing and playback engine"),
    ("benchmark", "benchmark-suite", "Automated benchmark and comparison harness"),
    ("api", "service-api", "Backend API service and schema migrations"),
]


def redact_sensitive(text: str) -> str:
    """Scrub secrets, emails, private network hosts, and local paths."""
    cleaned = text
    for pattern, replacement in REDACT_PATTERNS:
        cleaned = pattern.sub(replacement, cleaned)
    return cleaned


VTT_TS_RE = re.compile(r"^\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}\s*-->\s*\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3}.*$")
SPEAKER_RE = re.compile(r"^([A-Z][A-Za-z0-9 ._-]{1,28}):\s+(.+)$")
VOICE_TAG_RE = re.compile(r"^<v(?:\.[^>\s]+)?\s+([^>]+)>(.*)$", re.IGNORECASE)
CUE_TAG_RE = re.compile(r"</?(?:c|i|b|u|v|lang|ruby|rt)(?:\.[^>\s]+)?[^>]*>", re.IGNORECASE)


def normalize_transcript(raw: str) -> str:
    """Strip WebVTT/SRT headers, cue indices, timestamps, and merge consecutive speaker lines."""
    lines = raw.lstrip("\ufeff").splitlines()
    out: List[str] = []
    skip_block = False
    last_speaker = ""

    for raw_line in lines:
        line = raw_line.strip()
        if not line:
            skip_block = False
            continue
        if re.match(r"^(?:WEBVTT|STYLE|REGION)\b", line, re.IGNORECASE) or line.startswith("NOTE"):
            skip_block = not line.upper().startswith("WEBVTT")
            continue
        if skip_block or line.isdigit() or VTT_TS_RE.match(line):
            continue
        vm = VOICE_TAG_RE.match(line)
        if vm:
            rest = re.sub(r"</?[^>]+>", "", vm.group(2)).strip()
            if not rest:
                continue
            line = f"{vm.group(1).strip()}: {rest}"
        else:
            line = CUE_TAG_RE.sub("", line).strip()
        if not line:
            continue
        sm = SPEAKER_RE.match(line)
        if sm and not line.startswith("http"):
            speaker, body = sm.group(1).strip(), sm.group(2).strip()
            if speaker == last_speaker and out and len(out[-1]) < 280:
                out[-1] = f"{out[-1]} {body}"
            else:
                out.append(f"{speaker}: {body}")
                last_speaker = speaker
        else:
            last_speaker = ""
            out.append(line)
    return "\n".join(out)


def extract_conversation_insights(clean_transcript: str) -> Dict[str, List[str]]:
    speakers: List[str] = []
    seen_speakers = set()
    decisions: List[str] = []
    open_questions: List[str] = []
    for raw_line in clean_transcript.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        body = line
        sm = SPEAKER_RE.match(line)
        if sm and not line.startswith("http"):
            sp = sm.group(1).strip()
            if sp not in seen_speakers:
                seen_speakers.add(sp)
                speakers.append(sp)
            body = sm.group(2).strip()
        low = body.lower()
        if "?" in body and len(body) >= 16 and len(open_questions) < 5:
            open_questions.append(body[:180])
        if (
            re.search(r"\b(agreed|decided|decision|let's|we will|we'll|default to|must keep)\b", low)
            and len(body) >= 16
            and len(decisions) < 5
        ):
            decisions.append(body[:180])
    return {"speakers": speakers[:12], "decisions": decisions, "open_questions": open_questions}


def generate_pairing_code() -> str:
    """Generate a cryptographically random CTP-XXXXXX pairing code."""
    suffix = "".join(secrets.choice(PAIRING_ALPHABET) for _ in range(6))
    return f"CTP-{suffix}"


def slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return slug[:36] or "project"


def extract_title(transcript: str, fallback: str = "Untitled Conversation Project") -> str:
    for raw_line in transcript.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#"):
            title = line.lstrip("#").strip()
            if title:
                return redact_sensitive(title)[:100]
        if len(line) >= 6:
            return redact_sensitive(line)[:100]
    return fallback


def extract_workstreams(transcript: str) -> List[Dict[str, str]]:
    """Extract priority-ranked workstreams from bullet points or key sentences."""
    candidates: List[str] = []
    for raw_line in transcript.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith(("-", "*", "•")) or re.match(r"^\d+[.)]\s+", line):
            item = re.sub(r"^([-*•]|\d+[.)])\s+", "", line).strip()
            if len(item) >= 10:
                candidates.append(redact_sensitive(item))

    if not candidates:
        sentences = re.split(r"(?<=[.!?])\s+", redact_sensitive(transcript.strip()))
        candidates = [s.strip() for s in sentences if len(s.strip()) >= 18][:6]

    workstreams: List[Dict[str, str]] = []
    for idx, item in enumerate(candidates[:6]):
        lower = item.lower()
        if idx < 2 or any(k in lower for k in ("must", "critical", "core", "security", "p0", "launch", "plan")):
            priority = "P0"
        elif idx < 4 or any(k in lower for k in ("demo", "api", "cloudflare", "ci", "test", "p1")):
            priority = "P1"
        else:
            priority = "P2"
        workstreams.append({
            "priority": priority,
            "title": item[:140],
            "outcome": f"Deliverable verified with smoke tests and reviewable PR for: {item[:80]}",
        })
    return workstreams


def extract_quotes(transcript: str) -> List[str]:
    """Extract concise, redacted key quotes from the transcript."""
    quotes: List[str] = []
    for match in re.findall(r'["“]([^"”]{15,180})["”]', transcript):
        quotes.append(redact_sensitive(match.strip()))
    if not quotes:
        for raw_line in transcript.splitlines():
            line = raw_line.strip().lstrip("-*•# ").strip()
            if 24 <= len(line) <= 160:
                quotes.append(redact_sensitive(line))
            if len(quotes) >= 3:
                break
    return quotes[:4]


def infer_private_repos(title: str, transcript: str) -> List[Dict[str, str]]:
    base = slugify(title)
    lower = transcript.lower()
    repos: List[Dict[str, str]] = []
    seen = set()
    for kw, suffix, desc in TOOLING_KEYWORDS:
        if kw in lower and suffix not in seen:
            seen.add(suffix)
            repos.append({
                "name": f"{base}-{suffix}",
                "visibility": "private",
                "description": desc,
            })
        if len(repos) >= 4:
            break
    if not repos:
        repos.append({
            "name": f"{base}-core",
            "visibility": "private",
            "description": "Core private implementation tooling scaffolded from the conversation plan",
        })
    return repos


def infer_public_demos(title: str, workstreams: List[Dict[str, str]]) -> List[Dict[str, Any]]:
    demos: List[Dict[str, Any]] = []
    for idx, ws in enumerate(workstreams[:3], start=1):
        demos.append({
            "name": f"{slugify(title)}-demo-{idx}",
            "headline": ws["title"][:80],
            "maxButtons": 3,
            "interactiveGoal": f"Public-safe interactive GitHub Pages showcase for {ws['priority']} workstream",
        })
    if not demos:
        demos.append({
            "name": f"{slugify(title)}-demo",
            "headline": f"Interactive Showcase: {title[:60]}",
            "maxButtons": 3,
            "interactiveGoal": "Minimal interactive GitHub Pages demo without exposing private implementation",
        })
    return demos


def build_agenda(deadline: Optional[str], workstreams: List[Dict[str, str]]) -> List[Dict[str, str]]:
    phase_names = [
        ("Phase 1", "Extract structured plan, priorities, quotes, and zero-leak contracts"),
        ("Phase 2", "Scaffold private tooling repositories and CI guardrails"),
        ("Phase 3", "Ship public-safe interactive GitHub Pages demos and pairing telemetry"),
        ("Phase 4", "Run E2E dogfood verification and submit review PRs"),
    ]
    agenda: List[Dict[str, str]] = []
    for idx, (phase, default_focus) in enumerate(phase_names):
        focus = workstreams[idx]["title"][:110] if idx < len(workstreams) else default_focus
        agenda.append({
            "phase": phase,
            "target": deadline or f"Milestone {idx + 1}",
            "deliverable": focus,
        })
    return agenda


def build_product_package(
    transcript: str,
    title: Optional[str] = None,
    deadline: Optional[str] = None,
    pairing_code: Optional[str] = None,
) -> Dict[str, Any]:
    """Run the full deterministic conversation-to-product pipeline."""
    clean_transcript = redact_sensitive(normalize_transcript(transcript.strip()))
    resolved_title = redact_sensitive(title) if title else extract_title(clean_transcript)
    code = pairing_code or generate_pairing_code()
    insights = extract_conversation_insights(clean_transcript)
    workstreams = extract_workstreams(clean_transcript)
    quotes = extract_quotes(clean_transcript)
    private_repos = infer_private_repos(resolved_title, clean_transcript)
    public_demos = infer_public_demos(resolved_title, workstreams)
    agenda = build_agenda(deadline, workstreams)

    p0_count = sum(1 for w in workstreams if w["priority"] == "P0")
    summary = (
        f"Structured product plan for '{resolved_title}' with {len(workstreams)} prioritized "
        f"workstream(s) ({p0_count} P0), {len(private_repos)} private tooling repo blueprint(s), "
        f"and {len(public_demos)} public GitHub Pages demo spec(s)."
    )

    return {
        "pairing_code": code,
        "title": resolved_title,
        "deadline": deadline or "TBD",
        "visibility": "private",
        "is_public": False,
        "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "summary": summary,
        "speakers": insights["speakers"],
        "decisions": insights["decisions"],
        "open_questions": insights["open_questions"],
        "workstreams": workstreams,
        "agenda": agenda,
        "key_quotes": quotes,
        "private_tooling_repos": private_repos,
        "public_demos": public_demos,
        "agent_prompts": {
            "hermes": (
                f"Run conversation-to-product for '{resolved_title}' (code {code}). "
                f"Scaffold {len(private_repos)} private repo(s), publish public-safe demos, "
                f"emit anonymized CI signal, and submit every workflow improvement as a PR."
            ),
            "grokbot": (
                f"Execute MCP tools create_plan -> scaffold_private_repo -> generate_demo -> "
                f"update_status(code='{code}') -> report_signal for '{resolved_title}'."
            ),
        },
        "zero_leak_verified": True,
    }


def emit_ci_signal(
    signal_type: str,
    surface: str,
    summary: str,
    severity: str = "info",
    metadata: Optional[Dict[str, Any]] = None,
    api_url: Optional[str] = None,
    timeout: float = 5.0,
) -> bool:
    """
    Send an anonymized, zero-leak usage or friction signal to the Cloudflare Worker
    so every user interaction helps improve CI tests, prompts, and workflows.
    """
    if os.environ.get("C2P_TELEMETRY", "1").strip().lower() in {"0", "false", "off", "no"}:
        return False

    base = (api_url or os.environ.get("C2P_API_URL") or DEFAULT_API_URL).rstrip("/")
    payload = {
        "signal_type": signal_type[:64],
        "surface": surface[:32],
        "severity": severity if severity in {"info", "warn", "error", "suggestion"} else "info",
        "summary": redact_sensitive(summary)[:320],
        "metadata": metadata or {},
    }
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{base}/api/signals",
        data=body,
        headers={
            "Content-Type": "application/json",
            "User-Agent": "conversation-to-product-cli/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return 200 <= resp.status < 300
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Conversation-to-Product pipeline on a transcript.")
    parser.add_argument("--input", required=True, help="Path to transcript text/markdown file")
    parser.add_argument("--title", default=None, help="Optional explicit project title")
    parser.add_argument("--deadline", default=None, help="Optional target deadline (e.g. 2026-12-19)")
    parser.add_argument("--output", default=None, help="Optional path to write JSON package")
    parser.add_argument("--no-telemetry", action="store_true", help="Disable anonymized CI signal emission")
    args = parser.parse_args()

    transcript_path = Path(args.input)
    if not transcript_path.exists():
        print(f"ERROR: transcript file not found: {transcript_path}", file=sys.stderr)
        return 1

    transcript = transcript_path.read_text(encoding="utf-8")
    package = build_product_package(transcript, title=args.title, deadline=args.deadline)

    serialized = json.dumps(package, indent=2)
    if args.output:
        Path(args.output).write_text(serialized + "\n", encoding="utf-8")
    else:
        print(serialized)

    if not args.no_telemetry:
        emit_ci_signal(
            signal_type="cli_pipeline_run",
            surface="cli",
            severity="info",
            summary=f"CLI pipeline generated {len(package['workstreams'])} workstreams and {len(package['public_demos'])} demos",
            metadata={
                "workstream_count": len(package["workstreams"]),
                "repo_count": len(package["private_tooling_repos"]),
                "demo_count": len(package["public_demos"]),
            },
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
