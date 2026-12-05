# Merged Process: Conversation → Product + Demos

Combines the structured planning of conversation-to-plan with the end-to-end shipping of conversation-to-ship.

## Steps

1. **Ingest Transcript**  
   Raw conversation, meeting notes, or voice dump.

2. **Generate Structured Plan** (conversation-to-plan)  
   - High-level summary  
   - Priority-ranked workstreams  
   - Day-by-day / phase agenda with concrete outputs  
   - Key quotes mapped to each section  
   - Ready-to-use agent prompts

3. **Scaffold Product Tooling**  
   From the plan, extract the tooling discussed (Hermes skills, Grokbot routines, MCP tools, CLI pieces, etc.) and create private repos for the actual implementation details.

4. **Generate Public Demos**  
   For every major component or repo created, produce a simple working GitHub Pages demo (interactive, visual, <3 buttons where possible) that showcases the idea without exposing private code.

5. **Output Package**  
   - Markdown plan  
   - List of private tooling repos  
   - Public demo links / GH Pages sites  
   - Updated Hermes skill + Grokbot prompts

## Design Principles

- Plan first, then ship  
- Private for tooling implementation, public for demos and process  
- Working demos over documentation  
- Agent-first (Hermes + Grokbot can run the full pipeline)  
- Recursive: demos and beta data feed back into the plan

This is the substantial merger of the two original systems.
