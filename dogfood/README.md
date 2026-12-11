# Dogfooding & Actionable User-Powered CI Strategy

All three strategies run continuously on **Cloudflare Workers + D1** and **GitHub Actions**, and **every single improvement is submitted strictly as a Pull Request** for human review (never pushed directly to `main`).

## Live Architecture (Actionable-Only Triage)

```text
Creators & Agents (Studio / Pair / Projects / Share / CLI / Authenticated MCP)
  -> Anonymized, zero-leak signal (POST /api/signals or authenticated MCP report_signal)
  -> Daily-rotated HMAC-SHA256 rate limiting + edge PII/secret scrubbing in Cloudflare D1
  -> Deduplicated actionable CI proposals (GET /api/ci/digest + 6h Cloudflare Cron)
  -> GitHub Actions Dogfood Runner (.github/workflows/dogfood.yml)
     1. Runs E2E suite (scripts/dogfood_e2e.py --report /tmp/dogfood-report.json)
        against local CLI + live Worker v2.0 (including 401 auth-gate probes)
     2. Triages actionable deltas (scripts/ci_signal_triage.py, schema v2):
        routine `info` counter increments are skipped (zero PR churn)
     3. Enforces zero-leak scan + repo contract validation + Python regression suite
     4. Opens or updates PR `ci/user-signal-improvements` ONLY if actionable proposals
        or E2E failure status actually changed
     5. Calls `--mark-pr-opened <PR_URL>` using `C2P_ADMIN_TOKEN` so synced D1
        proposals transition from `queued` to `pr_opened`
     6. Exits non-zero if live E2E checks reported a regression
```

## 1. Meta-Recursive Self-Application
Use the pipeline on itself. `scripts/dogfood_e2e.py` feeds `README.md` + `PROCESS.md` through `scripts/pipeline_cli.py` and verifies zero-leak hygiene on every run.

## 2. Live Session Repair Loop
Actionable friction from Portal, Pair View (`pair_not_found`, `pair_stall`), Share View (`share_feedback_improve`), CLI (`cli_pipeline_run`), authenticated MCP (`mcp_tool_error`), and user suggestions (`user_suggestion`) is scrubbed at the edge, clustered in D1, and surfaced on `docs/ci-pulse.html`. When queued proposals change, they flow into `dogfood/ci-backlog.json` and `dogfood/telemetry-digest.md` via PR.

## 3. Continuous Agentic E2E Dogfood Runner
`.github/workflows/dogfood.yml` runs every 6 hours, on manual `workflow_dispatch`, and on `repository_dispatch` (`user-signal-threshold`), tagging actionable PRs with `ci-improvement` and `dogfood`.

> **Maintainer note on GitHub Actions bot PRs:** Because `dogfood.yml` creates PRs using the repository's default `GITHUB_TOKEN`, GitHub does not automatically auto-trigger downstream `CI` approval on bot-authored PRs (you may see an `action_required` gate until a maintainer approves/re-runs checks or switches the workflow to a dedicated App token). With actionable-only triage, no routine PRs are opened when `proposals` is empty and all E2E checks pass.
