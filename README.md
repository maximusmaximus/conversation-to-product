# Conversation-to-Product

**Fully agentic pipeline** that turns conversations into plans, private tooling, and public demos — with MCP, Hermes agent, Telegram onboarding, and live Pair/History views.

**Live Portal:** https://maximusmaximus.github.io/conversation-to-product/  
**Pair View:** https://maximusmaximus.github.io/conversation-to-product/pair.html  
**History:** https://maximusmaximus.github.io/conversation-to-product/history.html

## Simple Explanation

Start in Telegram or with a transcript. Get a pairing code. Paste it into the Pair view to watch your project build in real time. Browse history, share summaries, and run everything with Hermes or Grokbot.

## How to Use (Step by Step)

### 1. Start a New Project (Recommended: Telegram)
1. Open Telegram and start the Conversation-to-Product bot.
2. Tap **New Project**.
3. Send or forward your planning conversation / transcript (or paste it).
4. The bot replies with a pairing code (example: `C2P-4821`).

### 2. Watch Progress in the Pair View
1. Open the Pair view: https://maximusmaximus.github.io/conversation-to-product/pair.html
2. Paste the pairing code into the field.
3. Click **Connect**.
4. You will see live status updates: Planning → Extracting priorities → Scaffolding private tooling → Generating demos → Smoke tests → Complete.

### 3. Review and Share
1. Go to the History view: https://maximusmaximus.github.io/conversation-to-product/history.html
2. Select your project to see the summary and files.
3. Use the Share view to generate a public-safe link (plan summary + public demos only).

### 4. Alternative: Use Hermes Agent Directly
1. Load the agent from the `hermes/` folder (`soul.md` + skills).
2. Say: “Run the full conversation-to-product pipeline on this transcript by [date].”
3. Paste the transcript.
4. The agent will produce the plan, scaffolding steps, and status updates.

### 5. Alternative: Use Grok Bot
1. Open `grokbot/main-prompt.md`.
2. Copy the main prompt.
3. Paste your transcript (and optional pairing code) and run it.
4. The prompt drives the MCP tools end-to-end.

### 6. Enable the Live Portal (one-time setup)
1. In the GitHub repo settings, enable GitHub Pages.
2. Set source to the `main` branch and `/docs` folder.
3. The portal, Pair view, and History view will be live at the links above.

## Features

- Full MCP tool support
- Custom Hermes agent (soul + skills) ready to run
- Telegram onboarding with buttons
- Pairing code → Pair view with live status
- History of all projects
- Mobile + desktop responsive UI
- Shareable plans, summaries, and files
- Smoke + e2e tests and best practices

## Main Grokbot Prompt

See `grokbot/main-prompt.md`.

## Hermes Agent

Load from `hermes/` (soul.md + skills).

## Live Views

- [Pair View](https://maximusmaximus.github.io/conversation-to-product/pair.html)
- [History](https://maximusmaximus.github.io/conversation-to-product/history.html)
- [Portal](https://maximusmaximus.github.io/conversation-to-product/)

Enable GitHub Pages on the `docs/` folder.

---

MIT licensed. Built with the best practices from conversation-to-ship and conversation-to-plan.
