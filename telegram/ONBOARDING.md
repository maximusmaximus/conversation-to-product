# Telegram Onboarding

Best UX with inline buttons backed by our live Cloudflare Workers + D1 API (`https://conversation-to-product-api.maxinfeld-artshow.workers.dev`):

- `/start` -> Welcome + buttons: `[New Project]` `[Paste Pairing Code]` `[History]` `[CI Pulse]` `[Help]`
- **New Project**: Asks for transcript (or file), calls `POST /api/projects` (with `source: "telegram"`), replies with `CTP-XXXXXX` pairing code + 1-click links to `pair.html?code=CTP-XXXXXX` and `share.html?id=<share_id>`.
- **Pairing Code button**: Lists active `CTP-XXXXXX` codes from `GET /api/projects`.
- **History**: Lists recent public-safe projects with Share View links.
- **User-Powered CI Signals**: Every completed or abandoned Telegram flow emits an anonymized signal to `POST /api/signals` (`surface: "telegram"`) so recurring friction automatically becomes a reviewable GitHub PR.

Pairing code format: `CTP-XXXXXX` (6 unambiguous uppercase alphanumeric characters; legacy `C2P-` codes are normalized automatically at the edge).
