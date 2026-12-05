---
name: dogfood-continuous
description: Scheduled full end-to-end dogfood run against local CLI and live Cloudflare Worker that opens PRs only
---

# Continuous E2E Dogfood

1. Execute `python scripts/dogfood_e2e.py` against local transcripts and `https://conversation-to-product-api.maxinfeld-artshow.workers.dev`.
2. Verify health, seeded pairing (`CTP-1BIT01`), public Share View (`1bit-audio-gtm`), MCP JSON-RPC (`tools/list`, `list_history`), and CI digest.
3. Run `python scripts/ci_signal_triage.py --root .` to sync new user-signal proposals.
4. Confirm zero-leak scan (`scripts/security_scan.py`) and contract checks (`scripts/validate_repo.py`) pass.
5. Open or update a Pull Request via `.github/workflows/dogfood.yml` (`ci/user-signal-improvements`) for human review.
