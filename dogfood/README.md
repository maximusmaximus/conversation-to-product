# Dogfooding & User-Powered CI Strategy

All three strategies run continuously on **Cloudflare Workers + D1** and **GitHub Actions**, and **every single improvement is submitted strictly as a Pull Request** for human review (never pushed directly to `main`).

## Live Architecture

```text
Every User (Portal / Pair / History / Share / Telegram / CLI / MCP)
  -> Anonymized, zero-leak signal (POST /api/signals on Cloudflare Worker)
  -> Edge PII/secret scrubbing + deterministic fingerprinting in Cloudflare D1
  -> Deduplicated CI Improvement Proposals (GET /api/ci/digest + 6h Cloudflare Cron)
  -> GitHub Actions Dogfood Runner (.github/workflows/dogfood.yml)
     1. Runs E2E suite (scripts/dogfood_e2e.py) against local CLI + live Worker
     2. Triages live user signals (scripts/ci_signal_triage.py)
     3. Enforces zero-leak scan + repo contract validation + Python regression suite
     4. Opens / updates a Pull Request (ci/user-signal-improvements) for review!
```

## 1. Meta-Recursive Self-Application
Use the pipeline on itself. `scripts/dogfood_e2e.py` feeds `README.md` + `PROCESS.md` through the deterministic pipeline and verifies zero-leak hygiene on every run.

## 2. Live Session Repair Loop (Every User Helps CI)
Real usage and friction from Portal, Pair View (`pair_not_found`, `pair_stall`), Share View (`share_feedback_improve`), CLI (`cli_pipeline_run`), MCP (`mcp_tool_call`, `mcp_tool_error`), and explicit user suggestions (`user_suggestion`) are scrubbed at the Cloudflare edge, clustered in D1, and surfaced on `docs/ci-pulse.html` and in `dogfood/telemetry-digest.md`.

## 3. Continuous Agentic E2E Dogfood Runner
`.github/workflows/dogfood.yml` runs every 6 hours, on manual `workflow_dispatch`, and on `repository_dispatch` (`user-signal-threshold`), validating both local and live Cloudflare endpoints and opening review PRs labeled `ci-improvement` and `dogfood`.
