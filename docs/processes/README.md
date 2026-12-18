# Process diagrams

## The skill-loop cycle

A skill's runs are logged, including a skill you type as a slash command and
runs that start in a worktree or subfolder. When a skill has 3 or more failed
runs, you are asked whether to draft a fix. If you say yes, your agent writes one
on a separate git branch. It also drafts the expected result for each test case.
You see your original request and the whole draft, and you approve it before it is
saved. Replay runs the old and new skill on the test cases and accepts, rejects or
gives no verdict. You merge.

The same agent may write the fix and the test answer, so your approval of the
answer is the only independent check. Read it against your request, not against
the fix.

The diagram shows this path only. `skill-loop amend` and `apply_fixes` also make
template changes, which did not pass replay in our tests.

![The skill-loop cycle](skill-loop-cycle.png)

[Editable source](skill-loop-cycle.html)

| Step | Read from |
|---|---|
| Log runs, keep request and files | `packages/core/src/detector.ts` (`handlePromptEvent` for typed slash skills), `packages/core/src/snapshot.ts`, `packages/core/src/project-root.ts` |
| Ask you | `packages/core/src/adapters/claude/turn-hooks.ts`, `packages/cli/src/mcp-server.ts` (`userWantsFix`) |
| Agent writes a fix | `packages/core/src/amender.ts` (`failureData`, `propose`) |
| Test cases and drafted expected results | `packages/core/src/fixture.ts`, `packages/cli/src/mcp-server.ts` (`skill_loop_expected_result`) |
| Minimum failed runs, verdict | `packages/core/src/evaluator.ts` (`evaluate`) |
| Replay | `packages/core/src/replay.ts` |

## Not checked

- The diagram leaves out manual logging, sync plugins and pruning of old runs.
