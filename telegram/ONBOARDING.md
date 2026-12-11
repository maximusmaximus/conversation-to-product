# Telegram Onboarding (Planned Roadmap Specification)

> **Status: Roadmap — Not Yet Deployed.**  
> This repository does not currently deploy a live Telegram bot webhook. Until the Telegram connector ships, use the live [Dark-Studio Portal](https://maximusmaximus.github.io/conversation-to-product/), `scripts/pipeline_cli.py`, or the authenticated MCP JSON-RPC endpoint (`https://conversation-to-product-api.maxinfeld-artshow.workers.dev/mcp`).

## Planned Bot Contract

Inline-button UX backed by the Cloudflare Workers + D1 + Workers AI API (`https://conversation-to-product-api.maxinfeld-artshow.workers.dev`):

- `/start` -> Welcome + identity pairing prompt (links the chat user to an **approved** Google creator account before enabling write actions) + buttons: `[New Project]` `[My Projects]` `[Paste Pairing Code]` `[CI Pulse]` `[Help]`
- **New Project**: Accepts a pasted transcript or `.txt` / `.md` / `.vtt` / `.srt` document, calls `POST /api/projects` with creator Bearer authorization (`source: "telegram"`), and replies with the private `CTP-XXXXXX` pairing code plus links to `pair.html?code=CTP-XXXXXX` and `share.html?id=<share_id>`.
- **My Projects**: Lists only the authenticated creator's private projects via `GET /api/my/projects` (plus an optional button to call `POST /api/projects/:code/request-public`).
- **Pairing Code button**: Opens status lookup for an owned `CTP-XXXXXX` code (or a dual-gated public code when enabled in `config/public-visibility.json` and `admin.html`).
- **Actionable CI Signals**: Submits scrubbed friction or explicit `/suggest` entries with Bearer auth so recurring UX gaps become actionable GitHub Pull Requests without routine counter noise.

Pairing code format: `CTP-XXXXXX` (6 unambiguous uppercase alphanumeric characters; legacy prefixes are normalized at the edge).
