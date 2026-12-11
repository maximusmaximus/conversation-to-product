---
name: conversation-to-product
description: Private-by-default flagship pipeline that turns a conversation transcript (.txt, .md, .vtt, .srt) into a structured plan, tooling scaffold specs, and a sandboxed HTML demo via Cloudflare Workers + D1 + Workers AI, with authenticated MCP write tools and actionable PR-only CI evolution.
version: 2.0.0
author: Max Infeld
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [Planning, Product, GTM, Transcript, Demo, Cloudflare, WorkersAI, CI, Hermes, Grokbot]
---

# Conversation to Product

End-to-end: transcript -> redaction -> Workers AI plan (with deterministic fallback) -> private tooling blueprint -> sandboxed interactive demo -> optional dual-gate public showcase -> actionable PR-reviewed CI evolution.

## Live Services & Authentication
- **Portal (Studio)**: `https://maximusmaximus.github.io/conversation-to-product/`
- **Cloudflare API**: `https://conversation-to-product-api.maxinfeld-artshow.workers.dev`
- **Live MCP JSON-RPC**: `https://conversation-to-product-api.maxinfeld-artshow.workers.dev/mcp`
- **Access model**: Invite-only Google Sign-In approval queue (`pending` -> `approved` / `rejected` managed in `docs/admin.html`).
- **MCP auth**: Read-only tools (`list_history`, `get_ci_digest`) are open. ALL write tools (`create_plan`, `scaffold_private_repo`, `generate_demo`, `update_status`, `report_signal`) require `Authorization: Bearer <token>` (approved creator JWT scoped to owned projects, Admin JWT, or `OPERATOR_ADMIN_TOKEN`).

## Procedure
1. Run `create_plan` via authenticated MCP (or locally via `python scripts/pipeline_cli.py --input <transcript>`) to generate the sanitized private plan, `CTP-XXXXXX` pairing code, sandboxed HTML demo, and private Pair/Share links.
2. Call `scaffold_private_repo` (authenticated, owner-scoped) for each tooling component discussed (skills, routines, MCP tools, CLIs, SDKs).
3. Call `generate_demo` (authenticated, owner-scoped) for interactive demo specs (max 3 buttons, zero private code exposed).
4. Stream milestone progress with `update_status` (authenticated, owner-scoped) so the creator monitors `pair.html?code=CTP-XXXXXX`.
5. Projects stay **private by default**. To publish publicly, have the creator click **Request Public Showcase**, add the code to `config/public-visibility.json` via PR, and get verified Admin approval + surface master switch enablement (including `public_demos_enabled` for live demo iframes).
6. Call `report_signal` (authenticated) with anonymized actionable friction, errors, or suggestions so `.github/workflows/dogfood.yml` opens reviewable PRs when real proposals appear (without routine counter churn).
7. Submit any workflow, prompt, UI, or test improvement strictly as a Pull Request (never push directly to `main`).

## Quick Reference
- **Input**: `.txt`, `.md`, `.vtt`, or `.srt` transcript + optional title & deadline
- **Output**: private redacted plan (`PLAN.md` + JSON), `CTP-XXXXXX` pairing code, runnable `scaffold-<slug>.sh` bundle spec, sandboxed `demo.html`, and private Pair/Share links
