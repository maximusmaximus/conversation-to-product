# Merged Process: Conversation -> Product + Demos

Combines the structured planning of `conversation-to-plan` with the end-to-end shipping and Cloudflare runtime of `conversation-to-ship`.

## Steps

1. **Ingest Transcript**
   Raw conversation, meeting notes, or voice dump via Portal, Telegram, CLI, Hermes, or Grokbot MCP. All PII, tokens, personal emails, and local paths are scrubbed before persistence.

2. **Generate Structured Plan** (`conversation-to-plan`)
   - High-level summary
   - Priority-ranked workstreams (`P0` / `P1` / `P2`)
   - Phased agenda with concrete outputs
   - Redacted key quotes
   - Ready-to-use Hermes & Grokbot prompts
   - Live `CTP-XXXXXX` pairing code + public-safe Share ID

3. **Scaffold Product Tooling**
   From the plan, extract the tooling discussed (Hermes skills, Grokbot routines, MCP tools, Cloudflare Workers, CLIs, SDKs) and create private repos for implementation details.

4. **Generate Public Demos**
   For every major component or repo created, produce a simple working GitHub Pages demo (interactive, visual, max 3 buttons where possible) without exposing private code.

5. **User-Powered CI Feedback Loop (Cloudflare -> GitHub PRs)**
   - Every user session emits anonymized, zero-leak usage and friction signals to Cloudflare Workers + D1 (`POST /api/signals`).
   - Actionable signals cluster into deduplicated CI proposals (`GET /api/ci/digest`).
   - `.github/workflows/dogfood.yml` runs continuous E2E checks and submits every proposed workflow, prompt, UI, or test improvement **strictly as a Pull Request** for review.

## Design Principles

- Plan first, then ship
- Private for tooling implementation, public for demos and process
- Working demos over documentation
- Agent-first (Hermes + Grokbot + live Cloudflare MCP can run the full pipeline)
- Recursive & PR-governed: every user helps evolve CI, and every improvement lands via reviewed PRs
