@AGENTS.md

# Claude Code notes

- Claude Code does not read `.agents/skills/` directly; it finds the skills through the `.claude/skills` symlink.
- Hooks are registered in `.claude/settings.json` (direct `npx vitest` block, worktree location, force-push block, manual-launch check, worktree setup). They only apply to Claude Code.

<!-- role: implement -->
