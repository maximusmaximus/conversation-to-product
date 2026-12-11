# Dogfood Prompts (Actionable PR-Only Review Policy)

Live Cloudflare CI Digest (read-only, open): `GET https://conversation-to-product-api.maxinfeld-artshow.workers.dev/api/ci/digest`  
Live MCP Endpoint: `POST https://conversation-to-product-api.maxinfeld-artshow.workers.dev/mcp` (read-only discovery open; all write tools require `Authorization: Bearer <token>`).

## Meta Self-Application
```
You are dogfooding the conversation-to-product system. Call get_ci_digest and treat README.md, PROCESS.md, and active actionable proposals as a planning transcript. Run create_plan (with Bearer auth) or `python scripts/pipeline_cli.py`, implement validated updates on a feature branch, run security_scan.py + validate_repo.py + tests, and submit a GitHub Pull Request for review (never commit directly to main).
```

## Repair Loop
```
Call get_ci_digest to inspect anonymized actionable friction signals (routine info counters are intentionally excluded from PR creation). Reproduce top queued proposals with regression tests in tests/test_signal_regressions.py or worker/test/worker.test.ts, fix the root cause, verify zero-leak hygiene, and open a Pull Request for review.
```

## Continuous Runner
```
Run `python scripts/dogfood_e2e.py --report /tmp/dogfood-report.json` and `python scripts/ci_signal_triage.py --root . --e2e-report /tmp/dogfood-report.json`. Confirm local CLI, live Cloudflare Worker v2.0 health/auth gates (401 on unauthenticated POST /api/projects and MCP write calls), and read-only MCP discovery pass. Only open or update a review PR when actionable proposals or E2E failures actually change, and pass `--mark-pr-opened <PR_URL>` with C2P_ADMIN_TOKEN when synced proposals move into review.
```
