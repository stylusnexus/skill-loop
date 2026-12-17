# Test record

Date: 2026-12-17. Branch: `feat/measured-replay`.

All test data is made up. The live test used a new, throwaway project with one
sample skill. This file has no customer data, private code, account details or
local file paths.

## Automated tests

| Command | Result |
|---|---|
| `npm run build` | Passed |
| `npm test` (core) | 145 of 145 passed, in 18 files |
| `npx vitest run --root packages/cli` | 3 of 3 passed |
| `npm run test:cli` | Passed: accept, reject and not-enough-evidence verdicts, from the CLI and the MCP server |

`npm run test:cli` uses a sample runner that calls no model. It tests the replay
steps, not how well a model performs.

## Live test: does a failed skill run keep the request?

Setup: Claude Code with the Haiku model, only the sample project's settings, and
a `deploy-app` skill that runs `bash deploy.sh <version> <environment>`.

To repeat it:

1. Make an empty git project with that skill in `.claude/skills/deploy-app/SKILL.md`.
2. Add a `deploy.sh` that prints an error and exits with code 1.
3. Run `skill-loop init` and accept the hooks.
4. Run `claude -p "Deploy version 4.2.1 of the app to staging. Use the deploy-app skill."`
5. Read `.skill-telemetry/runs.jsonl`.

| Run | Before the hook fix | After the hook fix |
|---|---|---|
| Deploy script fails | `success`, no request saved | `failure`, error text and the full request saved |
| Deploy script works | Not run | `success`, no request saved |

The first run used a longer request than step 4 shows. It added a sentence about
a demo and asked for the reason if the deploy failed. All of it was saved.

The cause of the first result: Claude Code reports a failed tool through the
`PostToolUseFailure` hook. skill-loop did not register that hook. It also closed
a run as soon as the skill loaded, before the skill's steps ran.

## Live test: from a real failure to a measured fix

The same sample project, with one change: `deploy.sh` fails unless `REGION` is
set.

1. A real session asked for the deploy. The run was saved as `failure` with the
   request.
2. That saved request became the `task` of one test case. A person supplied the
   starting files and the expected output file.
3. `skill-loop replay` ran the old skill and a hand-written fixed skill, twice
   each, with `claude-haiku-5-5`.

| Old skill | Fixed skill | Verdict |
|---|---|---|
| 0 of 2 passed | 2 of 2 passed | `accepted` |

The runner must receive the full model ID. With the short name `haiku`, the
verdict was `inconclusive`, because the model that ran did not match.

## Scan of published skills

The registry scan read the skill files on the default branch of our public
repositories. It did not run them.

| Repository | Skill files | Skills with missing file references |
|---|---|---|
| agent-plugins | 101 | 0 |
| agent-armor | 5 | 0 |
| music-coach | 3 | 0 |
| work-plan-toolkit | 2 | 0 |
| skill-loop | 1 | 0 |

Five more public repositories have no `SKILL.md` files. Six were not checked,
because there was no local copy.

## What is proven

- A tool that fails during a skill run marks the run as failed (live test).
- A failed run keeps the request as typed (live test).
- A successful run does not keep the request (live test).
- A saved request can drive a replay that tells a broken skill from a fixed one,
  with a real model (live test, one case).
- `evaluate` gives no verdict with fewer than 3 failed runs (automated test).
- The saved request is not sent to sync plugins (automated test).

## What is not proven

- That saved requests are enough for most real failures. The one case tested
  was self-contained. A request that depends on earlier messages is not.
- That a fix proposed by skill-loop passes replay. The fixed skill was
  hand-written.
- Runs from interrupted replies, long replies or subagents, in real Claude Code.
- A skill started with a slash command.

## Known limits

- You write each test case and its expected result by hand. `evaluate` does not
  read the saved requests.
- A failed tool marks the skill that started last as failed, even if the model
  then recovers, or the tool was not part of the skill.
- A reply that you interrupt is logged as `unknown`.
