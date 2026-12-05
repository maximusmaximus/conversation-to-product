# Conversation-to-Product

**Merged pipeline** that turns a raw conversation or meeting transcript into:

1. A structured, prioritized execution plan (from [conversation-to-plan](https://github.com/maximusmaximus/conversation-to-plan))
2. Scaffolded product tooling and private implementation repos
3. Working public **GitHub Pages demos** for every major component (inspired by [conversation-to-ship](https://github.com/maximusmaximus/conversation-to-ship))

## Simple Explanation

You have a long planning conversation.  
This system produces:

- The full prioritized plan with timeline, key quotes, and ready-to-use agent prompts
- Private tooling repos (Hermes skills, Grokbot routines, implementation details discussed in the conversation)
- Public GitHub Pages demos so each piece has a live, interactive showcase

One meta-skill for Hermes. One prompt pack for Grokbot. Full end-to-end from talk to demo.

## Pipeline

```
Transcript
    ↓
Structured Plan (priorities, day-by-day, quotes, prompts)
    ↓
Product Scaffolding + Private Tooling Repos
    ↓
Public GitHub Pages Demos for each repo/component
```

## How to Use

### Hermes Skill
Load `hermes/SKILL.md` and say:  
> Turn this transcript into a product plan, scaffolding, and demos by [date].

### Grokbot
Use the prompts in `grokbot/prompts.md` for each stage.

### Manual
Follow `PROCESS.md`.

## Related Repos

- [conversation-to-plan](https://github.com/maximusmaximus/conversation-to-plan) — planning layer
- [conversation-to-ship](https://github.com/maximusmaximus/conversation-to-ship) — shipping & deploy layer

## Example

The 1-bit audio format conversation was the seed that created both original toolkits. This repo shows how they combine into a full product pipeline with demos.

## Live Demo Portal

Once GitHub Pages is enabled, the portal lives at:  
https://maximusmaximus.github.io/conversation-to-product/

MIT License.
