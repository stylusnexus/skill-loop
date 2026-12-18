# Entity relationship diagrams

skill-loop has no database. It keeps these records as JSON and JSONL files in
`.skill-telemetry/`.

## Contents

- Turn, Skill, Open run, Run, Amendment, Test case, Replay report, Usage record

Lines use crow's foot notation. The legend is at the bottom of the diagram.

![The records skill-loop keeps and how they relate](skill-loop-data.png)

[Editable source](skill-loop-data.html)

The Run record also carries `platform`, `userFeedback` and `reportedBy`. The
expected result in a test case is drafted by your agent and approved by you, or
written by you. One record is not shown: `~/.skill-loop/usage.jsonl`, a log of
skill use across all your projects, kept in your home folder.

The fields shown are a selection. The full types are in
`packages/core/src/types.ts`.
