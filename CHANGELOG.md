# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.2] - 2026-12-17

### Added
- `skill_loop_expected_result`: your agent drafts the expected result for a test case from a failed run. You see the draft and say yes before it is saved.

## [0.4.1] - 2026-12-17

### Fixed
- A skill typed as a slash command (`/sl review`) is now logged. Claude Code does not call the Skill tool for it, so no hook saw it. The prompt hook now opens the run. Run `skill-loop init` to add the prompt and stop hooks if you have not.
- Hooks now find the project from a subfolder or worktree. Before, a session that ran in `.claude/worktrees/...` or a subfolder dropped every run without a message, because the hooks looked for `.skill-telemetry` only in the folder Claude Code was in. They look upward, then at `CLAUDE_PROJECT_DIR`.

### Changed
- Dev tools: vitest 3 to 5. This clears all 7 open Dependabot alerts. They were in dev tools only, so published packages were not affected.

## [0.4.0] - 2026-12-17

### Added
- Hooks for Codex, Gemini CLI and Grok (`skill-loop-claude app-hook <app>`). `init` offers to add them. Gemini and Grok are not yet tested on real sessions.
- Replay runners for Codex and Gemini in `packages/cli/examples/runners/`.
- Apps without hooks: the MCP server asks the agent to report each run. Reports are marked `reportedBy: agent`, and a run the hooks already logged is not added again.
- Clients that cannot show a prompt get no failure data, and can save no fix, until the agent says you agreed.
- Skills in `.agents`, `.codex`, `.gemini` and `.grok` folders are scanned and listed. Gemini session history can be read.
- Corrections: `skill_loop_log` takes your correction of a skill's output. `skill_loop_usage` shows corrections beside tool errors, and `inspect` flags them.
- `skill_loop_usage`: which installed skills, plugin skills included, are used or unused over 30, 60 or 90 days. Optional counting hooks cover all projects, and past sessions can be read after you agree.
- A process diagram, a data model diagram and a test record in `docs/`.
- MCP tools `skill_loop_failures` and `skill_loop_propose`: your agent writes a fix from the failed runs. You are asked before it is drafted. After 3 failures the Claude Code Stop hook tells you.
- `SECURITY.md`. Snapshots skip common secret files.
- `skill-loop fixture <run-id>`: builds a test case from a failed run. Failed runs now save the earlier requests and a git snapshot of the files.
- Paired replay: `evaluate` and `replay` run the old and new skill on fixed test cases and compare pass rates.
- Failed and partial runs keep your request (`input` in `runs.jsonl`, up to 16,000 characters) so you can write test cases from it. It stays on your machine and is never synced.
- `thresholds.minFailedRuns` (default 3): with fewer failed runs, `evaluate` reports not enough data.

### Fixed
- Credential redaction now covers names such as `ANTHROPIC_API_KEY`, bearer headers and common token shapes, in every logged field. It cannot find every secret.
- A skill whose steps failed was logged as a success. The Claude Code hooks now record failed tools and close a run when the reply ends. Run `skill-loop init` again to add the new hooks.

### Changed
- Saved text stays out of git: the telemetry folder ignores itself, agent-written fixes may not quote requests or errors, `amend` no longer copies error text into the skill, and file copies are kept under `.skill-telemetry/` instead of your project's `.git`.
- Rate limits, network failures and tools you stopped no longer mark a skill run as failed.
- A failed tool marks the latest skill run in the reply as failed, even if Claude then recovers. An interrupted reply is logged as `unknown`.
- `evaluate` no longer estimates a score from the type of fix. It needs test cases and a runner.

## [0.3.5] - 2026-12-10

### Changed
- Publish both packages from GitHub Actions with npm trusted publishing. The packages themselves have no code changes.

## [0.3.4] - 2026-12-10

### Fixed
- Claude Code hooks no longer pay npx startup (~0.35s) on every tool call: the hook command runs an installed `skill-loop-claude` when one is on PATH and falls back to npx otherwise. Install it with `npm i -g @stylusnexus/skill-loop`.
- Re-running `skill-loop init` shows existing npx-only hook commands and offers to update them.

### Security
- Require zod 4.6.6 or later (GHSA-mrhx-c7xc-m3w5) and update locked dependencies.

## [0.3.3] - 2026-04-09

### Fixed
- `npx skill-loop-claude` E404 error for installed users — hook commands now use `--package=@stylusnexus/skill-loop` so npx resolves the scoped binary correctly

## [0.3.2] - 2026-04-06

### Added
- Discrete `apply_fixes` and `rollback` MCP tools for cross-client compatibility (#8)

## [0.3.0] - 2026-04-06

### Added
- Two-phase fix flow with in-place edits and rollback (#7)
  - `/sl fix` now shows a diagnosis first, then lets you pick which fixes to apply
  - Fixes are written directly to SKILL.md files with automatic backups
  - `/sl rollback <name>` undoes any applied fix

### Changed
- Updated all READMEs for two-phase fix flow and `/sl` commands

## [0.2.4] - 2026-04-06

### Fixed
- Claude Code hook format now uses correct `{ matcher, hooks: [{ type, command }] }` structure
- `init` auto-configures `.mcp.json` with version-pinned config

### Added
- Troubleshooting sections to all READMEs

## [0.2.1] - 2026-04-06

### Added
- `/sl` slash command with auto-install on `init` (#6)

## [0.2.0] - 2026-04-06

### Added
- Source (`local` / `installed`) and scope (`global` / `project`) fields on skill records (#5)
- Global skill scanning from `~/.claude/skills/` and `~/.claude/agents/`
- Deduplication of skills across project and global paths

## [0.1.6] - 2026-04-06

### Added
- Claude init example and hook setup examples to READMEs

## [0.1.5] - 2026-04-06

### Fixed
- MCP server auto-start detection for npx binary symlinks

## [0.1.3] - 2026-04-06

### Fixed
- MCP server args in READMEs corrected

## [0.1.2] - 2026-04-06

### Changed
- Improved package READMEs for npm clarity

## [0.1.1] - 2026-04-06

### Changed
- Consolidated from 6 packages down to 2 publishable packages (`core` + `cli`) (#4)
  - Adapters (Claude, Codex, Copilot) folded into core
  - MCP server moved into CLI package
- Added per-package READMEs for npm

## [0.1.0] - 2026-03-25

### Added
- Automatic skill usage detection via tiered confidence scoring (#3)
  - Explicit invocation (1.0), SKILL.md read (0.9), tool fingerprint (0.6)
  - Configurable confidence threshold and session window
- Content drift detection in the inspector
- `--help` and `-h` flags, bare `help` command (#1, #2)

## [0.0.1] - 2026-03-24

### Added
- Initial release
- Core engine: parser, registry, storage, telemetry
- Inspector with failure pattern detection and staleness scoring
- Amender with idempotent fix strategies on isolated git branches
- Evaluator for testing amendments against baseline
- GC for pruning old run data
- Sync runner with plugin loader
- Unified `skill_loop` MCP router tool for natural language actions
- CLI commands: init, status, log, inspect, amend, evaluate, rollback, gc, serve
- Claude Code adapter (PreToolUse/PostToolUse hooks)
