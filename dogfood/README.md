# Dogfooding Strategies

All three strategies are implemented to create iterative value from usage of the conversation-to-product system.

## 1. Meta-Recursive Self-Application
Use the pipeline on itself. Feed current README, PROCESS, recent History, and open issues as a transcript. Generates improvement plans and scaffolds updates to skills/prompts.

**How to run:** Use the main Grokbot prompt or Hermes skill with the self-transcript.

## 2. Live Session Repair Loop
Capture friction from Pair view and Telegram (abandoned sessions, repeated polls, interventions). Feed anonymized signals into an improvement skill that proposes prompt/MCP/UI fixes.

**How to run:** Enabled via MCP update_status and scheduled review.

## 3. Continuous Agentic E2E Dogfood Runner
Scheduled agent runs full pipelines on sample transcripts, uses Telegram + Pair flow, and opens issues/PRs on failures.

**How to run:** See `.github/workflows/dogfood.yml` (stub) and Hermes continuous skill.
