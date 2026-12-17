# Process diagrams

## The skill-loop cycle

A skill's runs are logged. When a skill has 3 or more failed runs, you are asked
whether to draft a fix. If you say yes, your agent writes one on a separate git
branch. Replay runs the old and new skill on test cases and accepts, rejects or
gives no verdict. You supply the expected results and you merge.

The diagram shows this path only. `skill-loop amend` and `apply_fixes` also make
template changes, which did not pass replay in our tests.

![The skill-loop cycle](skill-loop-cycle.png)

[Editable source](skill-loop-cycle.html)

| Step | Read from |
|---|---|
| Log runs, keep request and files | `packages/core/src/detector.ts`, `packages/core/src/snapshot.ts` |
| Ask you | `packages/core/src/adapters/claude/turn-hooks.ts`, `packages/cli/src/mcp-server.ts` (`userWantsFix`) |
| Agent writes a fix | `packages/core/src/amender.ts` (`failureData`, `propose`) |
| Test cases | `packages/core/src/fixture.ts` |
| Minimum failed runs, verdict | `packages/core/src/evaluator.ts` (`evaluate`) |
| Replay | `packages/core/src/replay.ts` |

## Not checked

- The diagram leaves out manual logging, sync plugins and pruning of old runs.
