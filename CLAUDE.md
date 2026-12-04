# Closebook — Claude Code Entry Point

@AGENTS.md

## Claude Code notes
- `AGENTS.md` is the constitution. Its 6-step loop, HARD STOPs, Option A vs Option B comparisons, Cycle Summary and learning sections apply unchanged.
- Subagents live in `.claude/agents/` (wherever `AGENTS.md` says `.agents/agents/`, use this).
- You (the main session) are the Orchestrator. Running the 6-step loop is explicit permission to delegate to these 5 subagents. Run builders one at a time.
- Subagents cannot ask the user; the Orchestrator presents blueprints and waits for approval.
- Explain things to the user in simple Roman Urdu + English.
