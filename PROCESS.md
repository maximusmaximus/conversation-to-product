# Flagship Process: Conversation -> Product + Demos (v2.0)

`conversation-to-product` is the unified flagship successor combining the structured planning pipeline of `conversation-to-plan` with the end-to-end Cloudflare shipping runtime of `conversation-to-ship`.

## Access & Privacy Baseline

- **Invite-only workspace:** Creators sign in with Google and wait in the `pending` queue until approved by the verified Admin in `docs/admin.html`. First-time and pending visitors can run the 100% client-side **Try Sample Preview** in `docs/index.html` with zero backend writes.
- **Private by default:** Every generated project (`CTP-XXXXXX`), normalized redacted transcript, scaffold bundle blueprint, and live HTML demo belongs strictly to its creator and Admin.
- **Dual-gate publishing:** To showcase a project publicly, (1) the creator submits **Request Public Showcase**, (2) a maintainer allowlists the code in `config/public-visibility.json` via Pull Request (synced to Cloudflare via `.github/workflows/sync-visibility.yml`), and (3) the verified Admin enables the target live master switch (`history`, `pair`, `share`, and independently `public_demos_enabled`) and approves the item in `docs/admin.html`. Note that `public_surfaces` in `config/public-visibility.json` represents the advisory repo baseline while D1 / Admin UI owns live master switches.

## Steps

1. **Ingest & Normalize Transcript**
   Paste raw notes or drag-and-drop `.txt`, `.md`, `.vtt`, or `.srt` files (up to 512 KB) in the dark-studio Portal, pass files to `scripts/pipeline_cli.py`, or invoke authenticated MCP `create_plan`. Cue timestamps are stripped, consecutive speaker turns are merged, and secrets/PII/local paths are redacted before AI inference or storage. (Telegram bot webhooks and Calendar/Meet/Read.ai sync connectors are planned roadmap items.)

2. **Generate Structured Plan (Workers AI + Deterministic Fallback)**
   - High-level summary
   - Extracted `speakers`, `decisions`, and `open_questions`
   - Priority-ranked workstreams (`P0` / `P1` / `P2`)
   - Phased agenda with concrete outputs
   - Redacted key quotes
   - Ready-to-use `gh`, Hermes, and Grokbot launch commands
   - Live `CTP-XXXXXX` pairing code + Share ID (private until dual-gated public)

3. **Export & Scaffold Private Tooling**
   Download `PLAN.md`, JSON, or the runnable `scaffold-<slug>.sh` bundle directly from the 4-tab studio, and record tooling specs (Hermes skills, Grokbot routines, MCP tools, Cloudflare Workers, CLIs, SDKs) with authenticated MCP `scaffold_private_repo`.

4. **Preview & Gate Interactive Demos**
   Inspect the synthesized interactive prototype (max 3 buttons, zero private code exposed) inside a sandboxed `iframe sandbox="allow-scripts"` or download `demo.html`. Public demo rendering stays independently gated behind `public_demos_enabled`.

5. **Actionable User-Powered CI Feedback Loop (Cloudflare -> GitHub PRs)**
   - Edge traffic is rate-limited with daily-rotated HMAC-SHA256 hashes of `CF-Connecting-IP` (zero raw IPs stored).
   - Anonymized, zero-leak signals flow to Cloudflare D1 and deduplicate into actionable proposals (`GET /api/ci/digest`).
   - `.github/workflows/dogfood.yml` runs E2E checks (including `401` auth-gate probes), skips routine `info` counter churn, opens/updates `ci/user-signal-improvements` strictly on actionable proposal deltas or E2E failures, and transitions synced proposals to `pr_opened` via `C2P_ADMIN_TOKEN`.

## Design Principles

- Plan first, then ship
- Private by default, dual-gated for public showcase and interactive demos
- Fail-closed edge security on project creation and all MCP write tools
- Working sandboxed previews and downloadable bundles over passive text
- Actionable, PR-governed CI against protected `main` (see `docs/PRODUCT_DECISIONS.md`)
