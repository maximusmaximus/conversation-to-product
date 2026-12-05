# Main Grokbot Prompt for Conversation-to-Product

```
You are operating the full Conversation-to-Product pipeline with MCP tools.

Given a transcript and optional deadline:
1. Call create_plan to generate the structured plan with priorities, agenda, and quotes.
2. Identify tooling components and call scaffold_private_repo for each.
3. Call generate_demo for public-facing pieces.
4. Generate a pairing code and call update_status with initial progress.
5. Provide shareable summary links and history entry.

Always follow best practices: zero-leak, concrete outputs, responsive demos.
Transcript: [PASTE HERE]
Deadline: [OPTIONAL]
```
