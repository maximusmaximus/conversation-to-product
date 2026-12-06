# Conversation-to-Product

[![CI](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/ci.yml/badge.svg)](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/ci.yml)
[![Deploy GitHub Pages](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/pages.yml/badge.svg)](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/pages.yml)
[![Dogfood Runner](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/dogfood.yml/badge.svg)](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/dogfood.yml)

**Fully agentic pipeline** that turns conversations into structured plans, private tooling blueprints, and live public demos — backed by **Cloudflare Workers + D1**, live **HTTP MCP**, **Hermes agent**, **Grokbot**, and a **User-Powered PR-Only CI Strategy**.

## Live Services & Portal

- **[Live Portal (GitHub Pages)](https://maximusmaximus.github.io/conversation-to-product/)** — interactive Conversation-to-Product launcher + live CI stats
- **[Pair View](https://maximusmaximus.github.io/conversation-to-product/pair.html?code=CTP-1BIT01)** — paste your `CTP-XXXXXX` pairing code to watch real-time progress
- **[History](https://maximusmaximus.github.io/conversation-to-product/history.html)** — live searchable archive from Cloudflare D1
- **[Public Share View](https://maximusmaximus.github.io/conversation-to-product/share.html?id=1bit-audio-gtm)** — zero-leak public summary & demo showcase (visible only when enabled in Admin)
- **[CI Pulse & Workflow PRs](https://maximusmaximus.github.io/conversation-to-product/ci-pulse.html)** — live anonymized user signals, queued CI proposals, and workflow PRs
- **[Admin Visibility Control Plane](https://maximusmaximus.github.io/conversation-to-product/admin.html)** — revealed via the top-right **Admin** link when logged in as the repository owner; manages all global and per-project public visibility switches
- **Cloudflare Worker API**: `https://conversation-to-product-api.maxinfeld-artshow.workers.dev`
- **Live MCP JSON-RPC Endpoint**: `https://conversation-to-product-api.maxinfeld-artshow.workers.dev/mcp`

## Private-by-Default & Repo + Admin Visibility Governance

1. **Private by Default**: Every project created via Portal, Telegram, CLI, Hermes, or MCP is strictly **private** (`is_public = 0`, `visibility = "private"`), and all public surfaces (`history`, `pair`, `share`, `demos`) default to **OFF**.
2. **Repo-Only Public Authorization**: Only this repository (`config/public-visibility.json` updated via PR using `scripts/visibility_cli.py`) authorizes which projects may be set public.
3. **Explicit Admin View Activation**: Even after repo authorization, projects are only publicly visible when explicitly turned **ON** in the Admin view (accessible via the top-right **Admin** link once logged in).

```bash
python scripts/visibility_cli.py status
python scripts/visibility_cli.py allow --code CTP-1BIT01
python scripts/visibility_cli.py set-surfaces --history on --share on
python scripts/visibility_cli.py lockdown
```

## How Every User Strengthens Our CI Strategy (PR-Only Governance)

Every user interacting with the Portal, Pair View, History, Share View, CLI, Telegram, or MCP contributes **anonymized, zero-leak usage and friction signals** (never raw transcripts, secrets, personal emails, or raw IPs) to our Cloudflare Worker + D1 telemetry engine:

1. **Edge Capture & Redaction (`worker/`)**: `POST /api/signals` scrubs sensitive patterns at the edge, deduplicates recurring friction (`pair_not_found`, `pair_stall`, `mcp_tool_error`, `share_feedback_improve`, `user_suggestion`), and builds prioritized proposals in D1 (`GET /api/ci/digest`).
2. **Continuous E2E + Signal Triage (`.github/workflows/dogfood.yml`)**: Runs every 6 hours, on manual dispatch, or on `repository_dispatch` (`user-signal-threshold`) to run `scripts/dogfood_e2e.py` and `scripts/ci_signal_triage.py`.
3. **Strict PR-Only Workflow Development**: Automated improvements and human updates are **never pushed directly to `main`**. Every change opens a reviewable Pull Request passing zero-leak security scans, contract validation, Python tests, and Cloudflare Workers runtime tests.

## How to Use (Step by Step)

### 1. Start in the Live Browser Portal (Fastest)
1. Open the **[Live Portal](https://maximusmaximus.github.io/conversation-to-product/)**.
2. Paste your planning transcript (or click **Load 1-Bit Audio Example**).
3. Click **Generate Plan & Pairing Code** to get a live `CTP-XXXXXX` code, Pair View link, and public Share link.

### 2. Start from Telegram
1. Open Telegram and start the Conversation-to-Product bot.
2. Tap **New Project** and send your planning conversation / transcript.
3. The bot replies with a pairing code (example: `CTP-48219A`) and direct Pair/Share links.

### 3. Watch Progress in Pair View
1. Open **[Pair View](https://maximusmaximus.github.io/conversation-to-product/pair.html)**.
2. Paste your `CTP-XXXXXX` code (or click **Try CTP-1BIT01**).
3. Watch live D1 status transitions: Planning -> Priorities -> Private Tooling -> Public Demos -> Smoke Tests -> Complete.

### 4. Use Hermes Agent or Grokbot via Live MCP
- Load `hermes/soul.md` + `hermes/SKILL.md` + `hermes/skills/*.md`, or copy `grokbot/main-prompt.md`.
- Point your MCP client to `https://conversation-to-product-api.maxinfeld-artshow.workers.dev/mcp` (see `mcp/tools.json`).

### 5. Run Locally via CLI
```bash
python scripts/pipeline_cli.py --input examples/1bit-audio-merge.md --deadline 2026-12-19
python scripts/dogfood_e2e.py
python scripts/security_scan.py --root .
python scripts/validate_repo.py --root .
python -m unittest discover -s tests -p "test_*.py" -v
```

### 6. Develop & Test the Cloudflare Worker
```bash
cd worker
npm install
npm run types
npm run typecheck
npm test
```

---

MIT licensed. Merged from `conversation-to-plan` and `conversation-to-ship`. Self-improving via Cloudflare edge telemetry and PR-reviewed dogfooding.
