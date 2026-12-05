---
name: dogfood-meta
description: Run the pipeline on conversation-to-product itself and submit improvements strictly via Pull Request
---

# Meta-Recursive Dogfood

1. Collect `README.md`, `PROCESS.md`, and live CI telemetry from `get_ci_digest` (`GET /api/ci/digest`).
2. Run `python scripts/dogfood_e2e.py` and `create_plan` on the self-transcript.
3. Propose concrete improvements to `hermes/skills`, `grokbot/`, `docs/`, `worker/`, or `tests/`.
4. Run `python scripts/security_scan.py --root .`, `python scripts/validate_repo.py --root .`, and test suites.
5. Open a GitHub Pull Request on a dedicated branch for human review — NEVER commit directly to `main`.
