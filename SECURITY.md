# Security

## Report a vulnerability

Do not open a public issue. Use **Report a vulnerability** on the
[Security tab](https://github.com/stylusnexus/skill-loop/security).

## What skill-loop stores

All of it stays on your machine. skill-loop does not send it anywhere unless you
add a sync plugin.

| What | Where | When |
|---|---|---|
| Run records: skill, outcome, time | `.skill-telemetry/` | Every run |
| Your requests and the error text | `.skill-telemetry/` | Current session, and failed runs |
| A copy of your project files | git, under `refs/skill-loop/` | Failed runs |
| Skill name, time and project folder name | `~/.skill-loop/usage.jsonl` | Each skill use, only if you added the counting hooks |
| What you said was wrong with a skill's output, secrets replaced by pattern | `.skill-telemetry/corrections.jsonl` | When your agent records a correction |
| Test cases built from failed runs | `.skill-telemetry/fixtures/` | When you run `skill-loop fixture` |

## What can reach git

- The telemetry folder ignores itself, so its files are not committed.
- A fix written by your agent is refused if it quotes 40 or more characters of a
  saved request or error, or holds something that looks like a token. A
  paraphrase or a short private word can pass: read the diff before you merge.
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
  `secrets.{json,yml,yaml,toml,env}`, `service-account*.json`,
  `*recovery-codes*`, `.aws/` and `.ssh/`.
- A secret in any other file that git does not ignore is copied. Add such files
  to `.gitignore`.
- The copies are not pushed by a normal `git push`. `git push --mirror` uploads
  them.

## Delete the copies

```sh
git for-each-ref --format='delete %(refname)' refs/skill-loop | git update-ref --stdin
```

`skill-loop gc` deletes the copies for runs older than the retention period.
