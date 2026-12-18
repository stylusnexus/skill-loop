# Measured replay

Replay compares exact baseline and candidate definition bytes on the same frozen
fixtures. It supports skills and agent definitions. No backend runs unless a
caller explicitly supplies a trusted runner. The included deterministic example
checks the protocol, not an LLM's capabilities.

## Try the local example

Build this checkout with `npm run build`. From its root:

```sh
node packages/cli/dist/index.js replay \
  --baseline packages/cli/examples/replay/baseline.md \
  --candidate packages/cli/examples/replay/candidate.md \
  --fixtures packages/cli/examples/replay/fixtures \
  --runner node --runner-arg "$PWD/packages/cli/examples/replay/runner.mjs" \
  --model deterministic-example --reps 2
```

The example runner actually reads the supplied definition. The echo baseline
passes the digits fixture and fails capitalization; the uppercase candidate
passes both. This demonstrates evidence transport and acceptance, not improved
agent intelligence. No model API is called.

CLI output is JSON. Exit codes: 0 accepted, 1 rejected or invalid invocation,
2 inconclusive. Reports are written to `.skill-telemetry/evaluations/` (or the
configured telemetry directory). Neither command merges, installs, or deletes
branches.

```sh
skill-loop evaluate <full-amendment-id> --fixtures /absolute/suite \
  --runner /absolute/adapter --runner-arg /absolute/config --model <native-id>
skill-loop replay --baseline /absolute/old.md --candidate /absolute/new.md \
  --skill-path .claude/agents/reviewer.md --fixtures /absolute/suite \
  --runner /absolute/adapter --model <native-id>
```

Use `--runner-arg` repeatedly for literal arguments; no shell interpolation occurs.
Runner argument file paths should be absolute because trials have fresh working
directories. `--skill-path` is the relative injection location for standalone
replay; it defaults to the baseline filename. Choose the actual host discovery
path for routing tests. Amendment evaluation uses the snapshotted original path.
`--reps` defaults to 2 (maximum 5); `--timeout-ms` defaults to 60000 (100–120000).
The configured `thresholds.amendmentImprovementMin` applies to both commands.

`evaluate` also needs at least `thresholds.minFailedRuns` (default 3) failed runs
behind the amendment. With fewer, it reports not enough data and leaves the
proposal unchanged. `replay` has no such minimum.

## Test cases from failed runs

```sh
skill-loop fixture <run-id>
```

This writes one test case to `.skill-telemetry/fixtures/`, from a failed run that
the Claude Code hooks logged:

- `task`: up to 5 earlier requests from the same session, then the request.
- `workspace`: the files as they were when you sent the request, including new
  files that git does not ignore.
- `oracle`: a placeholder. Replace it with the expected result. Until you do,
  replay gives no verdict.

The project must be a git repository. Symlinks and submodules are left out. Use
`--include <path>` (repeatable) if the project is over the replay limit of 500
files or 10 MB. `--out <dir>` must be outside the project or ignored by git.

No snapshot is taken when more than 500 files or 10 MB are changed or new.
`skill-loop gc` deletes the snapshots of the runs it prunes.

Files whose names usually mean secrets, such as `.env`, `*.pem` and
`credentials.json`, are left out. See [SECURITY.md](../SECURITY.md).

State outside the files is not saved. The snapshot is kept under
`.skill-telemetry/snapshots/`, not in your project's `.git`. It can contain
secrets from files that git does not ignore.

## Fixes written by your agent

After a skill has 3 failed runs, the Claude Code Stop hook tells you and asks
whether you want a fix. Nothing is drafted until you say so.

1. `skill_loop_failures` asks you first, in clients that support MCP elicitation.
   In other clients the agent is told to ask. Then it returns the skill file and
   its failed runs.
2. Your agent writes a new skill file.
3. `skill_loop_propose` commits it on a separate branch. The frontmatter must not
   change. The skill file must be tracked by git and not reached through a
   symlink. In clients that can ask, it is refused unless you said yes in step 1.
4. Measure it with `skill_loop_evaluate`. You decide whether to merge.

## Expected results written by your agent

A test case needs the result a correct run would give. Your agent can draft it
from the failed run, your corrections and the files.

1. The agent calls `skill_loop_expected_result` with a `runId` from
   `skill_loop_failures`, and either `expectedOutput` (the exact final text) or
   `files` (exact contents of files the run should leave).
2. The tool checks the draft first: it must not be empty. File paths must follow
   replay's rules (relative, "/" only, no "." or ".." parts) and not repeat when
   case is ignored. The draft must be short enough to show you in full (about
   6,000 characters), because you must see all of what you approve. The run must
   exist and have a saved request.
3. In clients that support MCP elicitation, the tool shows you the draft and asks.
   In other clients the agent must show you the draft and pass `userAgreed: true`
   only after you say yes. If you say no, nothing is saved.
4. The tool writes the test case to `.skill-telemetry/fixtures/` with the expected
   result in place. Replay and `skill_loop_evaluate` can then measure a fix.

A draft that you accept becomes the standard a fix is measured against. If it is
wrong, a wrong fix can pass and a right fix can fail. The same agent may have
written the fix, and it could draft an answer that matches its own fix. Your yes
is the only independent check. The prompt shows your original request. Say yes
only if the draft is what you asked for and wanted, not because it matches the fix.
Call this "agent-drafted, user-confirmed" testing, not independent testing.

## Fixture suite

A fixture directory contains `suite.json`:

```json
{
  "schemaVersion": 1,
  "fixtures": [
    {
      "id": "uppercase",
      "task": "Return HELLO in uppercase.",
      "oracle": {"kind": "exact-output", "expectedOutput": "HELLO"}
    },
    {
      "id": "write-result",
      "task": "Write exactly hello followed by a newline to result.txt.",
      "workspace": "seed",
      "oracle": {"kind": "exact-files", "files": [{"path": "result.txt", "content": "hello\n"}]}
    }
  ]
}
```

`workspace` is an optional relative directory inside the fixture directory. Both
arms start with the same copied files; the injected definition must not already
exist there. Paths cannot escape or use symlinks. Suite size, fixture count,
workspace size, traversal, subprocess output, repetitions, and timeout are bounded.

The core checks exact output or actual file bytes independently of the runner's
success claim. These oracles prove only their stated properties. They do not
prove code semantics, live database writes, host discovery, or subjective quality.
Freeze fixtures and expected answers before proposing changes. Include existing
successful cases and a holdout; never infer full tasks from truncated run logs.

## Trusted runner protocol

Core invokes the executable with its configured arguments followed by absolute
`request.json` and `result.json` paths, using `shell: false` in a fresh workspace.
The request contains:

```json
{
  "schemaVersion": 1, "fixtureId": "uppercase", "arm": "baseline", "repetition": 1,
  "task": "Return HELLO in uppercase.", "workspaceDir": "/trial/workspace",
  "skillFile": "/trial/workspace/agent.md", "expectedSkillSha256": "<sha256>",
  "requestedModel": "<native-id-or-null>"
}
```

The adapter must load and use `skillFile`, run the task under the same model,
permissions, tools, effort, and resource settings for both arms, and write:

```json
{
  "schemaVersion": 1, "fixtureId": "uppercase", "arm": "baseline", "repetition": 1,
  "loadedSkillSha256": "<hash-of-bytes-actually-loaded>", "actualModel": "<observed-id>",
  "succeeded": true, "output": "HELLO", "interventions": null, "usage": null
}
```

Usage, if observed, is `{ "inputTokens": 123, "outputTokens": 45,
"source": "provider-response" }`; each count and source can be null when unknown.
Do not turn missing usage into zero or label requested settings as observed.
The core measures wall time. The adapter must fail if it cannot attest what model
and definition were used; copying the file is not evidence of automatic triggering.
Attestation is a trusted adapter contract, not proof against a dishonest runner.
No turnkey Codex, Claude, or honest-bench adapter is bundled in this version.

Fresh directories separate trial state; they are **not an execution sandbox**.
A runner inherits host permissions and environment. Use trusted fixtures/runners,
least-privilege execution, no production credentials, and an explicitly authorized
backend/resource budget. The core does not enforce provider token or dollar limits;
its timeout is not a billing cap. POSIX timeout cleanup targets the process group;
Windows process-tree termination has weaker guarantees.

## Decision and provenance

A complete paired replay must improve the pass rate beyond the configured minimum
without a fixture regression, and improve independent oracle correctness somewhere
in the suite. A pass needs both completed execution and independent
oracle correctness. Inconsistent repetitions, missing/malformed results, model/hash
mismatch, or infrastructure failure are inconclusive. Duration, interventions, and
usage are observations, not automatic cost or performance acceptance criteria.

New amendment proposals store baseline/candidate content and hashes at proposal
time. Old amendments without snapshots remain inconclusive; today's file is not a
substitute baseline. Direct in-place fixes are `applied_unmeasured` changes with backups, not
replay-verified improvements. Older accepted records without a report are legacy
labels, not measured acceptance.

Each replay writes a new report containing definition hashes, suite digest,
runner argv, requested/attested model, every completed arm, metrics, and verdict.
Accepted/rejected amendment records link the report and its SHA-256. An
inconclusive replay leaves the proposal unchanged. Reports use unique filenames
and are not overwritten; filesystem owners can still modify them, so verify hashes
when consuming evidence. Do not put credentials in runner arguments or fixture
outputs: reports contain those values. Review and promotion remain separate steps.

Amendment writes share `.skill-telemetry/amendments.jsonl.lock`. A crashed writer
can leave it behind. Inspect its recorded PID and confirm that process has exited
before removing that lock; the tool never removes a possibly active writer's lock.
Branch proposals require a clean, attached Git branch. In-place rollback restores
the saved backup through `/sl rollback <skill-name>`; CLI `rollback <amendment-id>`
records branch rollback metadata and does not run a Git revert.
