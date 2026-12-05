---
name: conversation-to-product
description: Full pipeline that turns a conversation transcript into a structured plan, private tooling repos, and public GitHub Pages demos. Merges conversation-to-plan and conversation-to-ship.
version: 1.0.0
author: Max Infeld
license: MIT
platforms: [linux, macos, windows]
metadata:
  hermes:
    tags: [Planning, Product, GTM, Transcript, Demo, Hermes, Grokbot]
---

# Conversation to Product

End-to-end: transcript → prioritized plan → private tooling → public demos.

## When to Use

When the user provides a transcript and wants both the executable plan *and* the actual product scaffolding with live demos.

## Procedure

1. Run the conversation-to-plan extraction (summary, priorities, timeline, quotes, prompts).
2. From the plan, identify all tooling discussed (skills, routines, MCP, CLIs, etc.).
3. Scaffold private repos for the implementation details of that tooling.
4. Generate simple public GitHub Pages demos for each major component.
5. Output the full package: plan document, list of private repos, public demo links, and updated prompts.
6. Optionally trigger the conversation-to-ship deploy path for the public pieces.

## Quick Reference

- **Input**: transcript + deadline
- **Output**: plan + private tooling repos + public GH Pages demos
