# Security

## Report a vulnerability

Do not open a public issue. [Report it privately](https://github.com/stylusnexus/skill-loop/security/advisories/new)
on GitHub, or use **Report a vulnerability** on the
[Security tab](https://github.com/stylusnexus/skill-loop/security).

We acknowledge a report within 7 days and assess it within 14.

## What skill-loop stores

All of it is stored on your machine. skill-loop sends none of it over the network
unless you add a sync plugin. One exception: when you agree to a fix, your agent
reads the saved requests and errors, so its model provider receives them.

| What | Where | When |
|---|---|---|
| Run records: skill, outcome, time | `.skill-telemetry/` | Every run |
| Your requests and the error text | `.skill-telemetry/` | Current session, and failed runs |
| A copy of the files you changed or added | `.skill-telemetry/snapshots/` | Failed runs, and up to 24 hours for other replies |
| The same run records, from Codex, Gemini or Grok | `.skill-telemetry/` | Only if you added that app's hooks. With Codex, its session log is read to find failed commands |
| Skill name, time and project folder name | `~/.skill-loop/usage.jsonl` | Each skill use, only if you added the counting hooks |
| What you said was wrong with a skill's output, secrets replaced by pattern | `.skill-telemetry/corrections.jsonl` | When your agent records a correction |
| Test cases built from failed runs | `.skill-telemetry/fixtures/` | When you run `skill-loop fixture` |

## What can reach git

- The telemetry folder ignores itself, so its files are not committed.
- A fix written by your agent is refused if it repeats 5 words in a row from a
  saved request, error or correction, names a home folder, or holds something
  that looks like a secret. A paraphrase or a few private words can pass: read
  the diff before you merge.
- File copies never enter your project's `.git`, so no push can upload them.
- If git already tracked the telemetry folder before this version, ignoring it is
  not enough. `skill-loop doctor` shows the command that removes it.
- The built-in `amend` fix says how many runs failed, not what the errors said.
- Sync plugins never get saved requests, earlier requests or file copies.

## Past sessions

`skill_loop_usage` reads your session files only when you ask and agree. It keeps
skill names, times and project folder names in memory for the report. It does not
save them.

## Secrets

- Requests and errors: text that looks like a token or password is replaced
  before it is saved. The match is by pattern, so some secrets can get through.
- File copies: the contents are **not** scrubbed. Files are skipped by name only:
  `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`,
  `id_rsa*`, `id_dsa*`, `id_ecdsa*`, `id_ed25519*`, `.npmrc`, `.netrc`,
  `.pypirc`, `.git-credentials`, `credentials`, `credentials.*`,
  `secrets.{json,yml,yaml,toml,env}`, `service-account*.json`, `*.tfvars`,
  `*.tfstate*`, `settings.local.json`, `kubeconfig`,
  `*recovery-codes*`, `.aws/` and `.ssh/`.
- A secret in any other file that git does not ignore is copied. Add such files
  to `.gitignore`.
- A backup or cloud folder that includes your project includes the copies.
- Each failed run keeps a compressed copy of all the project files that git does
  not ignore. In a large project this uses disk space until `gc` prunes the run.

## Delete the copies

```sh
rm -rf .skill-telemetry/snapshots
```

`skill-loop gc` deletes the copies for runs older than the retention period.
