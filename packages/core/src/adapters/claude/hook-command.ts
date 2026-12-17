export type ClaudeHookEvent = 'pre-hook' | 'post-hook' | 'prompt-hook' | 'stop-hook' | 'usage-hook';

/** Every Claude Code hook skill-loop needs. Claude reports failed tools only to PostToolUseFailure. */
export const CLAUDE_HOOKS: ReadonlyArray<{ name: string; event: ClaudeHookEvent; matcher?: string }> = [
  { name: 'PreToolUse', event: 'pre-hook', matcher: '.*' },
  { name: 'PostToolUse', event: 'post-hook', matcher: '.*' },
  { name: 'PostToolUseFailure', event: 'post-hook', matcher: '.*' },
  { name: 'UserPromptSubmit', event: 'prompt-hook' },
  { name: 'Stop', event: 'stop-hook' },
];

/** Added to the user's own settings, so they count skill use in every project. */
export const USAGE_HOOKS: typeof CLAUDE_HOOKS = [
  { name: 'PreToolUse', event: 'usage-hook', matcher: 'Skill' },
  { name: 'UserPromptSubmit', event: 'usage-hook' },
];

// Hooks fire on every tool call, and npx spends ~0.35s resolving the package
// each time. A globally installed binary starts in ~0.05s, so prefer it and
// keep npx only for machines without one. if/else rather than `a || b`: a
// pre-hook that blocks a tool exits non-zero, and `||` would rerun it via npx.
export function claudeHookCommand(event: ClaudeHookEvent): string {
  return `if command -v skill-loop-claude >/dev/null 2>&1; then skill-loop-claude ${event}; else npx --package=@stylusnexus/skill-loop skill-loop-claude ${event}; fi`;
}
