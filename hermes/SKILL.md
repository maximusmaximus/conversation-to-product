---
name: conversation-to-product
description: Full pipeline that turns a conversation transcript into a structured plan, private tooling blueprints, and public GitHub Pages demos via live Cloudflare Workers + D1, emitting anonymized CI signals and submitting all workflow improvements as Pull Requests.
version: 2.0.0
author: Max Infeld
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [Planning, Product, GTM, Transcript, Demo, Cloudflare, CI, Hermes, Grokbot]
---

# Conversation to Product

End-to-end: transcript -> prioritized plan -> private tooling -> public demos -> anonymized CI signal -> PR-reviewed workflow evolution.

## Live Services
- **Portal**: `https://maximusmaximus.github.io/conversation-to-product/`
- **Cloudflare API**: `https://conversation-to-product-api.maxinfeld-artshow.workers.dev`
- **Live MCP JSON-RPC**: `https://conversation-to-product-api.maxinfeld-artshow.workers.dev/mcp`

## Procedure
1. Run `create_plan` via live MCP (or `python scripts/pipeline_cli.py --input <transcript>`) to generate the sanitized plan, `CTP-XXXXXX` pairing code, and public-safe Share link.
2. Call `scaffold_private_repo` for each tooling component discussed (skills, routines, MCP, CLIs, SDKs).
3. Call `generate_demo` for public-facing interactive demos (max 3 buttons, zero private code exposed).
4. Stream milestone progress with `update_status` so the user can monitor `pair.html?code=CTP-XXXXXX`.
5. Call `report_signal` with anonymized outcome or friction telemetry so every user run strengthens the CI strategy.
6. Submit any workflow, prompt, UI, or test improvement strictly as a Pull Request (never push directly to `main`).

## Quick Reference
- **Input**: transcript + optional deadline
- **Output**: sanitized plan + `CTP-XXXXXX` pairing code + public Share link + private repo specs + CI telemetry signal
