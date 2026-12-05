# Dogfood Prompts (PR-Only Review Policy)

Live Cloudflare CI Digest: `GET https://conversation-to-product-api.maxinfeld-artshow.workers.dev/api/ci/digest`
Live MCP Endpoint: `POST https://conversation-to-product-api.maxinfeld-artshow.workers.dev/mcp`

## Meta Self-Application
```
You are dogfooding the conversation-to-product system. Call get_ci_digest and treat README.md, PROCESS.md, and recent proposals as a planning transcript. Run create_plan to generate an improvement plan, implement validated updates on a feature branch, run security_scan.py + tests, and submit a GitHub Pull Request for review (never commit directly to main).
```

## Repair Loop
```
Call get_ci_digest to inspect anonymized friction signals from Portal, Pair View, Share View, Telegram, CLI, and MCP sessions. Reproduce top queued proposals with regression tests in tests/test_signal_regressions.py or worker/test/worker.test.ts, fix the root cause, verify zero-leak hygiene, and open a Pull Request for review.
```

## Continuous Runner
```
Run `python scripts/dogfood_e2e.py` and `python scripts/ci_signal_triage.py --root .`. Confirm local CLI and live Cloudflare Worker health, Pair View lookup, Share View, and MCP tools pass. Submit any updated telemetry digest or regression hardening strictly as a Pull Request.
```
