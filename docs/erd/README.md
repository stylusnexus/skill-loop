# Entity relationship diagrams

skill-loop has no database. It keeps these records as JSON and JSONL files in
`.skill-telemetry/`.

## Contents

- Turn, Skill, Open run, Run, Amendment, Test case, Replay report

Lines use crow's foot notation. The legend is at the bottom of the diagram.

![The records skill-loop keeps and how they relate](skill-loop-data.png)

[Editable source](skill-loop-data.html)

The fields shown are a selection. The full types are in
`packages/core/src/types.ts`.
