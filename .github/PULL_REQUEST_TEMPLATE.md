## Summary
<!-- Describe what workflow, pipeline, Cloudflare service, UI, or CI improvement this PR introduces. -->

## User Signal & Dogfood Evidence
<!-- Link to Cloudflare CI digest findings, friction signal IDs, or dogfood run results that motivated this change. -->
- Signal / Proposal Reference:
- Affected Surface (`portal` | `pair` | `history` | `share` | `worker` | `mcp` | `cli` | `hermes` | `grokbot` | `ci`):

## Verification Checklist
- [ ] `python scripts/security_scan.py --root .` passes with 0 findings (zero-leak hygiene)
- [ ] `python scripts/validate_repo.py --root .` passes
- [ ] Automated tests pass (`python tests/smoke_test.py` and `python -m unittest discover -s tests -v`)
- [ ] If `worker/` changed: `npm run typecheck` and `npm test` pass in `worker/`
- [ ] No raw transcripts, secrets, PII, or private repo internals included
- [ ] Submitted as a PR for workflow review (never pushed directly to `main`)
