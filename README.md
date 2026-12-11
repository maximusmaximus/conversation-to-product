# Conversation to Product

[![CI](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/ci.yml/badge.svg)](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/ci.yml)
[![Deploy GitHub Pages](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/pages.yml/badge.svg)](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/pages.yml)
[![Dogfood Runner (PR-Only CI Strategy)](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/dogfood.yml/badge.svg)](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/dogfood.yml)
[![Sync Repo Visibility Policy](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/sync-visibility.yml/badge.svg)](https://github.com/maximusmaximus/conversation-to-product/actions/workflows/sync-visibility.yml)

Turn planning transcripts (`.txt`, `.md`, `.vtt`, `.srt`) into **zero-leak structured plans, runnable scaffold bundles, and sandboxed live HTML demos** — private by default, gated by invite-only Google approval, powered by **Cloudflare Workers + D1 + Workers AI**, and evolved strictly through **actionable Pull Requests**.

`conversation-to-product` is the unified flagship successor combining the structured planning pipeline of `conversation-to-plan` with the end-to-end shipping runtime of `conversation-to-ship`.

## Live Surfaces

| Surface | URL | Access |
| --- | --- | --- |
| **Studio (Portal)** | https://maximusmaximus.github.io/conversation-to-product/ | Client-side sample preview open; live AI workspace requires approved Google account |
| **Pair View** | https://maximusmaximus.github.io/conversation-to-product/pair.html | Owner & Admin private access; public only when dual-gated ON |
| **Projects** | https://maximusmaximus.github.io/conversation-to-product/history.html | Private per-creator projects when signed in; public showcase only when dual-gated ON |
| **Share View** | https://maximusmaximus.github.io/conversation-to-product/share.html | Owner & Admin private access; public + demo iframe gated independently |
| **CI Pulse** | https://maximusmaximus.github.io/conversation-to-product/ci-pulse.html | Public anonymized telemetry digest & proposal status |
| **Admin Control Plane** | https://maximusmaximus.github.io/conversation-to-product/admin.html | Verified Admin only (top-right `Admin` link stays hidden for all other visitors) |
| **Cloudflare Worker API** | https://conversation-to-product-api.maxinfeld-artshow.workers.dev | Health: `/api/health` · Public config: `/api/public/config` |
| **MCP Endpoint (JSON-RPC 2.0)** | https://conversation-to-product-api.maxinfeld-artshow.workers.dev/mcp | Read-only discovery open; all write tools require `Authorization: Bearer ...` |

## Architecture

```mermaid
flowchart LR
    U["Creator or Agent (Browser / CLI / MCP)"] -->|"Paste or drop .txt .md .vtt .srt"| P["Dark-Studio Portal (GitHub Pages)"]
    U -.->|"Try Sample Preview (0 API writes)"| P
    P -->|"Google Sign-In + Bearer JWT"| W["Cloudflare Worker v2.0 (API + MCP)"]
    W -->|"Daily HMAC-SHA256 rate limit"| RL["Cloudflare D1 (Rate Limits & Audit)"]
    W -->|"Pre-redacted transcript"| AI["Workers AI (Llama 3.1 8B Fast)"]
    AI -.->|"Auto fallback"| DET["Speaker-Aware Deterministic Planner"]
    W -->|"Private-by-default records"| DB["Cloudflare D1 (Users, Projects, Signals)"]
    A["Verified Admin (admin.html)"] -->|"Approve users, publish queue & master switches"| W
    R["Repo Policy (config/public-visibility.json)"] -->|"Merged PR -> sync-visibility.yml"| W
    DB -->|"GET /api/ci/digest (anonymized)"| DF["Dogfood Runner (.github/workflows/dogfood.yml)"]
    DF -->|"Only on actionable proposals or E2E failures"| PR["Pull Request -> Protected main"]
```

## Live Now vs. Roadmap

| Capability | Status | Notes |
| --- | --- | --- |
| Dark-studio portal with 100% client-side sample preview | **Live Now** | Zero API, D1, or AI writes before sign-in (`docs/assets/transcript-tools.js`) |
| Google Sign-In + Admin approval queue (`pending` / `approved` / `rejected`) | **Live Now** | Managed in `docs/admin.html`; private ownership enforced in D1 |
| Drag-and-drop transcript upload (`.txt`, `.md`, `.vtt`, `.srt`, up to 512 KB) | **Live Now** | Cue stripping and speaker turn merging in browser, Worker, and Python CLI |
| Workers AI synthesis with pre-inference secret/PII redaction + deterministic fallback | **Live Now** | Extracts summary, speakers, decisions, open questions, `P0`/`P1`/`P2` workstreams, tooling blueprints, and prompts |
| Sandboxed interactive HTML demo preview (`iframe sandbox="allow-scripts"`) | **Live Now** | Plus 1-click downloads for `PLAN.md`, `demo.html`, `scaffold-<slug>.sh`, and JSON |
| Private-by-default dual-gate publishing & creator `"Request Public Showcase"` | **Live Now** | Requires repo allowlist + Admin approval + Admin master switches (`history`, `pair`, `share`, `public_demos_enabled`) |
| Authenticated MCP JSON-RPC server & daily-rotated HMAC IP rate limiting | **Live Now** | Zero raw IPs stored; all 5 MCP write tools fail closed with `401`/`403` |
| Actionable-only PR Dogfood Runner with D1 `pr_opened` status write-back | **Live Now** | Skips routine `info` counter bumps; opens/updates PRs only on proposals or E2E regressions |
| Telegram bot webhook deployment | **Roadmap** | UX and command contract specified in `telegram/ONBOARDING.md` (not yet deployed) |
| Google Calendar / Meet / Read.ai transcript sync + R2 archival | **Roadmap** | Automated meeting ingestion connectors planned after invite-only rollout |
| Direct automated GitHub repository creation from `scaffold_private_repo` | **Roadmap** | Currently records blueprints and generates downloadable `scaffold-<slug>.sh` + `gh` CLI commands |
| Automated Cloudflare Worker deploy workflow (`worker/` CD on push to `main`) | **Roadmap** | Worker currently deploys cleanly via `npx wrangler deploy` from `worker/` |
| Local Google JWKS cryptographic JWT verification in Worker | **Roadmap** | Currently exchanges Google ID tokens via Worker auth verification before issuing HMAC session JWTs |

## Access Model & Dual-Gate Privacy

1. **Invite-only workspace:** Every new Google sign-in enters the `pending` queue until approved by the verified Admin in `admin.html` (or shown as `Declined` if rejected). First-time and pending visitors can still explore the complete 4-tab studio via **Try Sample Preview** with zero backend writes.
2. **Private by default:** Created plans (`CTP-XXXXXX`), transcripts (redacted before inference/storage), scaffold specs, and interactive demos are strictly private to their owner and the Admin. Unauthenticated `GET /api/health` and `GET /api/ci/digest` exclude private project totals.
3. **Dual-gate public showcase:**
   - A creator clicks **Request Public Showcase** on an owned project (`POST /api/projects/:code/request-public`).
   - A repo maintainer allowlists the project code in `config/public-visibility.json` via Pull Request (`python scripts/visibility_cli.py allow CTP-XXXXXX`). Merging triggers `.github/workflows/sync-visibility.yml` using `C2P_ADMIN_TOKEN`.
   - The verified Admin turns on the desired live master switches (`history`, `pair`, `share`, and independently `public_demos_enabled`) and approves the project in `admin.html`.
   - _Note:_ The `public_surfaces` booleans inside `config/public-visibility.json` document the conservative repo baseline and are advisory; the Admin Control Plane holds the live runtime master switches in D1.

## MCP Server (Hermes, Grokbot & Tooling Clients)

- **Open (read-only):** `initialize`, `notifications/initialized`, `ping`, `tools/list`, `get_ci_digest`, and `list_history` (returns publicly dual-gated entries only unless authenticated).
- **Bearer auth required (`Authorization: Bearer <token>`):** `create_plan`, `scaffold_private_repo`, `generate_demo`, `update_status`, and `report_signal`. Accepts a verified Admin session JWT, an approved creator session JWT (strictly scoped to owned projects), or the operator secret `OPERATOR_ADMIN_TOKEN`.

```bash
curl -sS -X POST "https://conversation-to-product-api.maxinfeld-artshow.workers.dev/mcp" \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $C2P_TOKEN" \
  -d '{"jsonrpc":"2.0","id":"1","method":"tools/call","params":{"name":"create_plan","arguments":{"title":"Launch Checklist","transcript":"Alex: Ship MVP with CI gate by Friday.\nSam: Build CLI skill and interactive demo."}}}'
```

Full schemas live in [mcp/tools.json](mcp/tools.json). Agent personas and prompts live in `hermes/` and `grokbot/`.

## Local CLI & Development

Use Python 3.12+ (on Windows, substitute `py -3.12` for `python`) and Node 24+ for Worker checks:

```bash
# 1. Generate a zero-leak product package locally (.txt, .md, .vtt, or .srt)
python scripts/pipeline_cli.py --input examples/1bit-audio-merge.md --deadline 2026-12-19

# 2. Manage the repo public showcase allowlist (commit via PR)
python scripts/visibility_cli.py allow CTP-XXXXXX
python scripts/visibility_cli.py revoke CTP-XXXXXX
python scripts/visibility_cli.py status

# 3. Run security scan, contract validation, smoke tests, and regression suite
python scripts/security_scan.py --root .
python scripts/validate_repo.py --root .
python tests/smoke_test.py
python -m unittest discover -s tests -p "test_*.py" -v
python scripts/dogfood_e2e.py --skip-live

# 4. Run Cloudflare Worker typegen, checks, and hermetic Vitest runtime suite
cd worker && npm test
```

## Key Documents

- [docs/PRODUCT_DECISIONS.md](docs/PRODUCT_DECISIONS.md) — The 10 locked-in v2.0 product design decisions
- [PROCESS.md](PROCESS.md) — End-to-end transcript-to-product operating process
- [dogfood/README.md](dogfood/README.md) — Actionable-only user-driven CI & PR strategy
- [dogfood/telemetry-digest.md](dogfood/telemetry-digest.md) — Current actionable CI backlog snapshot
- [telegram/ONBOARDING.md](telegram/ONBOARDING.md) — Planned Telegram bot onboarding specification (roadmap)
