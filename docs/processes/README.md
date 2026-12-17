# Process diagrams

## The skill-loop cycle

A skill's runs are logged. A skill that fails or goes out of date gets a proposed
change. You can apply the change directly, which is not measured. Or you can test
it: with 3 or more failed runs behind it, skill-loop runs the old and new skill on
your test cases and accepts, rejects or gives no verdict.

![The skill-loop cycle](skill-loop-cycle.png)

[Editable source](skill-loop-cycle.html)

| Step | Read from |
|---|---|
| Log runs | `packages/core/src/detector.ts`, `packages/core/src/telemetry.ts` |
| Inspect | `packages/core/src/inspector.ts` (`inspect`) |
| Propose, branch | `packages/core/src/amender.ts` (`amend`) |
| Apply with backup, undo | `packages/core/src/amender.ts` (`applyFixes`, `rollback`) |
| Minimum failed runs, verdict | `packages/core/src/evaluator.ts` (`evaluate`) |
| Replay | `packages/core/src/replay.ts` |

## Not checked

- The diagram leaves out manual logging, sync plugins and pruning of old runs.
