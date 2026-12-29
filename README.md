# slsb

Read-only Aliyun SLS (Log Service) query CLI for humans and AI agents.

`slsb` turns a log lookup into a single command with a stable JSON envelope, so both
a person in a terminal and an agent parsing stdout get the same predictable result.
No MCP server, no interactive paging, no hidden state.

```
slsb query "54K292" --profile pro-web --from 2026-10-01
```

## Why

Querying SLS by hand is a stack of things that quietly go wrong: which project, which
logstore, which keyword shape, which time window. `slsb` collapses that into one
command and returns:

- **`ok` / `code` / `reason`** on failure, so failures are machine-readable
- **bounded output** — every string field capped, total payload capped, so an agent
  does not pay for a 5 MB log row
- **an audit trail** — one JSONL line per call, optional but recommended
- **explicit exit codes** — `0` ok, `1` error, `2` usage/config, `3` SLS error, `4` connection

## Install

```bash
npm install -g sls-buddy    # provides the `slsb` binary
```

Requires Node.js >= 20.12.

For development:

```bash
npm install
npm run build
npm link          # makes `slsb` available globally
```

## Auth

`slsb` supports two auth modes:

- `web`: RAM username/password login, then query through the SLS web APIs. Query/logstores/doctor log in automatically when the session is missing.
- `ak`: the original AccessKey SDK path.

Auth mode is controlled by top-level `auth` in the config file: `ak` or `web`. If omitted, the default is `ak`. A single command can override it with `--auth web|ak`.

Login config discovery:

1. `$SLSB_LOGIN_CONFIG` / `$SLSW_CONFIG`
2. `./slsb.login.json` / `./slsw.config.json`
3. `%APPDATA%\slsb\login.json`
4. `%APPDATA%\slsw\config.json`

Copy `slsb.login.example.json` to `%APPDATA%\slsb\login.json` and fill in the full RAM username. Prefer `SLSB_PASSWORD` / `SLSB_MFA_SECRET` (or the existing `SLSW_PASSWORD` / `SLSW_MFA_SECRET`) over writing secrets into the file.

```bash
slsb login
slsb doctor --profile pro-web
```

## Configure

`slsb` reads the first config file it finds:

1. `--config <path>`
2. `$SLSB_CONFIG`
3. `./slsb.config.json` (current directory)
4. `%APPDATA%\slsb\config.json` (Windows) or `~/.config/slsb/config.json`

Copy `slsb.config.example.json` to `slsb.config.json` and fill in your own values. Top-level `auth` is `ak` or `web`.

```json
{
  "auth": "ak",
  "profiles": {
    "pro-web": {
      "endpoint": "https://cn-shanghai.log.aliyuncs.com",
      "project": "k8s-log-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
      "accessKeyId": "LTAI...",
      "accessKeySecretEnv": "SLSB_SECRET",
      "defaultLogstore": "app-web",
      "defaultLine": 20
    }
  },
  "output": { "format": "auto", "maxColWidth": 60 },
  "audit": { "enabled": true, "path": "./logs/calls.jsonl" }
}
```

### Profile fields

| Field | Required | Notes |
|---|---|---|
| `endpoint` | yes | Bare host or full URL; `https://` is added if missing |
| `project` | yes | SLS project name |
| `accessKeyId` | required in `ak` mode | AK id; optional in `web` mode |
| `accessKeySecretEnv` | one of these in `ak` mode | Name of an env var holding the secret — **preferred** |
| `accessKeySecret` | one of these in `ak` mode | Inline secret; avoid, it ends up in plaintext |
| `securityTokenEnv` / `securityToken` | no | For STS temporary credentials |
| `defaultLogstore` | no | Lets you omit `--logstore` |
| `defaultLine` | no | 1–100, default 20 |
| `defaultQuery` | no | Defaults to `*` (browse mode) |

### Profiles are always explicit

**There is no implicit default profile.** `query`, `logstores` and `doctor` require
`--profile <name>` or `$SLSB_PROFILE`. If neither is given you get a `CONFIG` error.

This is deliberate. Pointing a log query at the wrong environment is the expensive
mistake, and a silent default is exactly how it happens. `defaultProfile` in the
config file is ignored by these commands for that reason — **do not rely on it**.

```bash
slsb query "GET" --profile sit-web
SLSB_PROFILE=sit-web slsb query "GET"     # equivalent
```

### One project per environment

**The environment is determined by `project`, not by the logstore name.** A `sit-*`
logstore only exists inside the non-production project. Pairing a `sit-*` logstore
with a production project fails with `LogStoreNotExist` — this is the single most
common misconfiguration.

If you run several environments, give each its own profiles and keep the project
values apart:

```json
{
  "profiles": {
    "pro-web": {
      "project": "k8s-log-aaaa...",
      "defaultLogstore": "app-web"
    },
    "sit-web": {
      "project": "k8s-log-bbbb...",
      "defaultLogstore": "sit-app-web"
    }
  }
}
```

Verify a profile before trusting it:

```bash
slsb doctor --profile sit-web     # checks config, endpoint, project, logstore, connectivity
```

### Logstores without a dedicated profile

Any profile can point at a different logstore via `--logstore`; `--profile` still
supplies the endpoint and credentials.

```bash
slsb query "keyword" --profile pro-web --logstore app-monitor-laravel
```

## Usage

```
slsb <command> [arguments] [options]

Commands:
  query <keyword|->    Query SLS logs
  logstores            List logstores in the configured project
  doctor               Check config, connectivity and logstore access
  profile list         List configured profiles (no secrets shown)
  config path          Print the config file path in use
  config remove-profile <name>
```

### Query input

```bash
slsb query "keyword" --profile pro-web     # literal query
slsb query --profile pro-web                # browse: default query, usually *
slsb query -f query.txt --profile pro-web   # read from file
echo "keyword" | slsb query - --profile pro-web
```

An empty query is not an error — it means "browse with the profile's default query".
An empty *file* is an error.

### Options

| Option | Description |
|---|---|
| `-p, --profile <name>` | Profile to use (required unless `$SLSB_PROFILE`) |
| `-c, --config <path>` | Config file |
| `-l, --logstore <name>` | Target logstore, overriding `defaultLogstore` |
| `-f, --file <path>` | Read the query from a file |
| `--from <time>` | Start time: `yyyy-MM-dd`, `yyyy-MM-dd HH:mm:ss`, or unix seconds |
| `--to <time>` | End time, same formats |
| `--line <n>` | Rows to return, 1–100 (default from profile) |
| `--offset <n>` | Pagination offset |
| `--reverse <bool>` | `true` newest first (default), `false` oldest first |
| `--topic <string>` | SLS topic filter |
| `--format <fmt>` | `auto` \| `table` \| `json` (default `auto`: table on a TTY, JSON when piped) |
| `--no-truncate` | Return full field values, ignoring the size caps |
| `--audit-log <path>` | Append a JSONL audit record |
| `-v, --verbose` | Print stack traces |
| `-h, --help`, `-V, --version` | |

Time-only-to-the-minute is rejected (`yyyy-MM-dd HH:mm` without seconds) — add `:00`.
A date-only `--to` covers that whole day.

### Output

`--format auto` picks `table` when stdout is a TTY and `json` when piped, so scripts
and agents get JSON without asking.

JSON success envelope:

```json
{
  "ok": true,
  "command": "query",
  "profile": "pro-web",
  "query": {
    "project": "...", "logstore": "app-web", "keyword": "54K292",
    "from": "2026-11-04 00:00:00", "to": "2026-11-04 23:59:59",
    "line": 20, "offset": 0, "reverse": true, "count": 3
  },
  "summary": [{ "time": "...", "preview": "...", "keys": ["..."] }],
  "logs": [{ "time": "...", "timestamp": 1793761199, "contents": { } }],
  "durationMs": 42
}
```

JSON error envelope:

```json
{ "ok": false, "command": "query", "code": "SLS", "reason": "...", "durationMs": 81 }
```

`code` is one of `CONFIG`, `USAGE`, `SLS`, `CONNECTION`, `UNKNOWN`.

### Output size limits

| Limit | Value | Behaviour |
|---|---|---|
| Per string field | 4000 chars | Truncated with a `…(truncated, N chars)` marker |
| Total payload | 512 KB | Row collection stops; `truncated: true` |
| Nesting depth | 6 | Replaced with `[array:N]` / `[object]` |

Truncation is reported on **stderr** as a `warning:` line, deliberately kept out of
stdout so `stdout | jq` still parses. Use `--no-truncate` to opt out (careful: a
single SLS row can hold megabytes).

### doctor

`doctor` runs and reports the individual checks rather than just a verdict:

```
CHECK             STATUS  DETAIL
----------------  ------  --------------------------------------------
config            ok      /path/to/slsb.config.json
endpoint          ok      https://cn-shanghai.log.aliyuncs.com
project           ok      k8s-log-...
default logstore  ok      app-web
connection        ok      connected, N logstores visible
output            ok      format=table, maxColWidth=60

All checks passed.
```

When any check fails, `doctor` exits `1`, prints `Some checks failed.`, reports
`"ok": false` and `"healthy": false`, and marks the audit entry `"ok": false`.

### Audit log

Every command can append one JSONL line when `audit.path` (or `--audit-log`) is set:

```json
{"ts":"2026-11-04T06:43:59.242Z","profile":"sit-web","logstore":"sit-app-web","command":"doctor","ok":false,"durationMs":91}
```

Audit failures never break a command; they surface as a warning on stderr.

### Environment variables

`SLSB_PROFILE`, `SLSB_CONFIG`, `SLSB_ENDPOINT`, `SLSB_PROJECT`, `SLSB_ACCESS_KEY_ID`,
`SLSB_ACCESS_KEY_SECRET`, `SLSB_SECURITY_TOKEN`, `SLSB_DEFAULT_LOGSTORE`,
`SLSB_DEFAULT_LINE`, `SLSB_DEFAULT_QUERY`, `SLSB_FORMAT`, `SLSB_MAX_COL_WIDTH`,
`SLSB_AUDIT_LOG`

`SLS_*` names are accepted as legacy aliases.

A `.env` file in the current directory is loaded automatically — useful for keeping
`SLSB_SECRET` out of your shell history.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Error (including a `doctor` run that found problems) |
| 2 | Usage or config error |
| 3 | SLS API error |
| 4 | Connection error |
| 130 | Interrupted |

## Safety

`slsb` is read-only: it only calls `GetLogs` and `ListLogStores`. It cannot write,
delete, or modify anything in SLS or on your machine beyond the optional audit log.

## Development

```bash
npm run build       # tsc -> dist/
npm test            # jest
npm run typecheck   # tsc --noEmit
```

## License

ISC

## Install as a Plugin (for AI agents)

The `undefined` CLI ships inside the plugin's root `bin/` directory and is added to PATH automatically when the plugin is enabled — no `npm link` needed. The `undefined` skill is bundled too, so the agent knows which command to use for each scenario.

Plugin packages are built by GitHub Actions (on `v*` tags or manual dispatch) in four formats:

| Target | Manifest |
|---|---|
| WorkBuddy / CodeBuddy | `.codebuddy-plugin/plugin.json` |
| Claude Code | `.claude-plugin/plugin.json` |
| Cursor | `.cursor-plugin/plugin.json` |
| Agent Plugins open standard | `plugin.json` at root |

CI only uploads build artifacts (`buddy-plugin-packages`); it does not push to a marketplace repo. To keep your own scenarios across updates, install via buddy-kit:

```bash
npm install -g github:nico-buddy/buddy-kit
buddy-kit catalog add gh https://github.com/nico-buddy --scan
buddy-kit install sls-query@gh
buddy-kit scenario path sls-query   # locate the writable scenarios directory
```

The skill's `scenarios/` directory belongs to you: add `xxx.md` files and register trigger conditions in `INDEX.md`. No need to edit `SKILL.md`, and installs/updates never overwrite it. Release packages only carry empty templates, so your local scenarios are never published.

