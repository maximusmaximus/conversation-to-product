---
name: dogfood-repair
description: Process live anonymized Cloudflare friction signals into PR-reviewed workflow fixes
---

# Live Repair Loop

1. Call `get_ci_digest` (`GET https://conversation-to-product-api.maxinfeld-artshow.workers.dev/api/ci/digest`) to inspect queued friction proposals (`pair_not_found`, `pair_stall`, `mcp_tool_error`, `share_feedback_improve`, `user_suggestion`).
2. Run `python scripts/ci_signal_triage.py --root .` to refresh `dogfood/ci-backlog.json` and `dogfood/telemetry-digest.md`.
3. Add a regression test in `tests/test_signal_regressions.py` or `worker/test/worker.test.ts` reproducing the observed failure mode.
4. Implement the fix, verify `security_scan.py` + `validate_repo.py` + tests pass, and open a Pull Request for review (never push to `main`).
