# slsb Command Reference

顶层命令（6 个）：`query`、`logstores`、`doctor`、`login`、`config`、`profile`。查询类命令只读；`login` 只在本机保存 RAM 网页会话，不写 SLS。

## 配置与凭据

- 配置发现顺序：`--config` > `$SLSB_CONFIG` > `./slsb.config.json` > 用户配置（Windows `%APPDATA%\slsb\config.json`，其他 `~/.config/slsb/config.json`）。`--config`/`SLSB_CONFIG` 指向不存在的文件报 `CONFIG`。
- 当前工作目录 `.env` 自动加载（不覆盖已有环境变量）。
- **数据命令必须显式 profile**：`--profile <name>` 或 `SLSB_PROFILE`（也兼容 `SLS_PROFILE`）。配置里的 `defaultProfile` 对 query/logstores/doctor **不生效**，只用于 `config`/`profile` 辅助命令展示。
- 顶层 `auth`：`ak` 或 `web`。未写时默认 `ak`。单次命令可用 `--auth ak|web` 覆盖。`web` 模式用 RAM 账密登录，不要求 AK。
- 登录配置发现顺序：`$SLSB_LOGIN_CONFIG` / `$SLSW_CONFIG` > `./slsb.login.json` / `./slsw.config.json` > `%APPDATA%\slsb\login.json` > `%APPDATA%\slsw\config.json`。密码和 MFA 优先 `SLSB_PASSWORD` / `SLSB_MFA_SECRET`（兼容 `SLSW_PASSWORD` / `SLSW_MFA_SECRET`）。
- profile 字段：`endpoint`、`project`、`accessKeyId`、`accessKeySecret`（或 `accessKeySecretEnv`）、`securityToken`（或 `securityTokenEnv`）、`defaultLogstore`、`defaultLine`、`defaultQuery`。
- 凭据发现顺序（环境变量优先）：`endpoint` = `SLSB_ENDPOINT` > `SLS_ENDPOINT` > 配置；`project` = `SLSB_PROJECT` > `SLS_PROJECT` > 配置；`accessKeyId` = `SLSB_ACCESS_KEY_ID` > `SLS_ACCESS_KEY_ID` > 配置；`accessKeySecret` = `accessKeySecretEnv` 指向的变量 > `SLSB_ACCESS_KEY_SECRET` > `SLS_ACCESS_KEY_SECRET` > 内联值。
- `endpoint` 未带 `http(s)://` 时自动补 `https://`。缺 endpoint / project 报 `CONFIG`。`ak` 模式还要求 accessKeyId / accessKeySecret；`web` 模式不要求 AK。
- `defaultLine` 默认 20，范围 1–100；`defaultQuery` 默认 `*`。
- 输出：`output.format` = `auto|table|json`（默认 auto），`output.maxColWidth` 默认 60（>=4）。`SLSB_FORMAT` 可覆盖 format。
- 审计：`audit.enabled` + `audit.path`；`--audit-log <path>` 可覆盖。审计失败只报 warning，不影响结果。
- `profile list` 只显示 profile 名、endpoint、project、defaultLogstore、defaultLine（不显示密钥），可安全贴进文档。

配置样例（脱敏）：

```json
{
  "auth": "ak",
  "profiles": {
    "<profile-name>": {
      "endpoint": "<sls-endpoint>",
      "project": "<project-id>",
      "accessKeyId": "<KEY>",
      "accessKeySecretEnv": "<SECRET_ENV>",
      "defaultLogstore": "<logstore>",
      "defaultLine": 20
    }
  },
  "output": { "format": "auto", "maxColWidth": 60 },
  "audit": { "enabled": true, "path": "./logs/calls.jsonl" }
}
```

环境变量：`SLSB_PROFILE`、`SLSB_CONFIG`、`SLSB_ENDPOINT`、`SLSB_ACCESS_KEY_ID`、`SLSB_ACCESS_KEY_SECRET`、`SLSB_PROJECT`、`SLSB_DEFAULT_LOGSTORE`、`SLSB_DEFAULT_LINE`、`SLSB_FORMAT`、`SLSB_SECURITY_TOKEN`、`SLSB_AUDIT_LOG`、`SLSB_MAX_COL_WIDTH`、`SLSB_DEFAULT_QUERY`；兼容旧别名 `SLS_ENDPOINT`、`SLS_ACCESS_KEY_ID`、`SLS_ACCESS_KEY_SECRET`、`SLS_PROJECT`、`SLS_SECURITY_TOKEN`、`SLS_DEFAULT_LOGSTORE`、`SLS_DEFAULT_LINE`、`SLS_DEFAULT_QUERY`。

## 命令

### `slsb query '<keyword>|-' [options]`

- 只读。query 来源三选一：位置参数（关键词）、`-`（stdin）、`-f/--file <path>`（文件）。`--file` 与位置参数互斥；文件为空报 `USAGE`，空 query 参数不报错（用 profile 的 `defaultQuery`）。
- 选项：
  - `--logstore <name>` / `-l`：覆盖 profile 的 `defaultLogstore`；两者都没有报 `USAGE`。
  - `--from <time>` / `--to <time>`：`yyyy-MM-dd`、`yyyy-MM-dd HH:mm:ss`、unix 秒。默认窗口是今天。只给 `--from` 且为纯日期时窗口覆盖当天 00:00:00–23:59:59。`--to` 左闭右开。
  - `--line <n>`：1–100，默认 profile 的 `defaultLine`（默认 20）。
  - `--offset <n>`：正整数，翻页用。
  - `--reverse <bool>`：`true`（默认，最新在前）/`false`（最旧在前），接受 1/true/yes/on 与 0/false/no/off。
  - `--topic <string>`：SLS topic 过滤。
  - `--no-truncate`：关闭输出截断（可能很大）。
- `data` 展开在信封里：`query`（`{ project, logstore, keyword, from, to, line, offset, reverse, count }`）、`summary`（最多前 5 条）、`logs`（`{ time, timestamp, contents }[]`）、`truncated`、`warnings`。
- `count` 是**页内行数**，不是命中总数。聚合查询 `| select count(1) as cnt` 恒返回 1 行，行内 `cnt` 才是命中数。
- 输出截断：单字段 >4000 字符打标记（`…(truncated, N chars)`），整体 >512KB 停止追加行并给 warning；warning 走 stderr。

### `slsb logstores --profile <name>`

- 只读。列出 profile 的 project 下所有 logstore（`data.logstores[]`，已排序）。
- 用于查日志前确认候选 logstore；logstore 数量随新建/删除变化，别写死判断逻辑。

### `slsb doctor --profile <name>`

- 只读。`data`：`{ healthy, checks, ... }`，`checks[]` 含 `{ check, status, detail }`：`config`、`endpoint`、`project`、`auth`、`session`（仅 `web`）、`default logstore`、`connection`、`output`。
- `default logstore` 未配置时为 `warn`（非错误）；`session` 或 `connection` 失败时 `status=fail`、`healthy=false`、`exitCode=1`。
- doctor 只验证可访问性，不代表任意 query 能命中。

### `slsb login`

- 用登录配置里的 RAM 用户登录，并保存网页会话。`web` 模式下 query/logstores/doctor 在会话缺失时也会自动登录。
- 不接受查询类 flag。

### `slsb config <action>`

- 无需 profile。`action`：`path` 打印配置文件路径；`remove-profile <profile>` 删除某个 profile。
- 不接受 `--profile`/`--logstore`/`--from`/`--to`/`--line`/`--offset`/`--reverse`/`--topic`/`--file`/`--audit-log`。
- JSON 输出 `{ ok:true, command, action, configPath, ... }`。

### `slsb profile list`

- 无需 profile。列出 profile 摘要（不含密钥）与 `defaultProfile`。

## 输出与退出码

成功（query）：

```json
{
  "ok": true,
  "command": "query",
  "profile": "<name>",
  "query": { "project": "<project-id>", "logstore": "<logstore>", "keyword": "<keyword>", "from": "...", "to": "...", "line": 20, "offset": 0, "reverse": true, "count": 2 },
  "summary": [ { "time": "...", "preview": "...", "keys": ["..."] } ],
  "logs": [ { "time": "...", "timestamp": 0, "contents": { "...": "..." } } ],
  "durationMs": 42
}
```

失败：

```json
{ "ok": false, "command": "query", "code": "SLS", "reason": "...", "durationMs": 30 }
```

| 退出码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 一般错误 / `UNKNOWN` / doctor 检查失败 |
| 2 | 用法或配置错误（`USAGE`/`CONFIG`） |
| 3 | SLS API 错误（`SLS`） |
| 4 | 连接错误（`CONNECTION`：`ECONN*`/`ENOTFOUND`/`ETIMEDOUT`） |
| 130 | 中断 |

`--format`：`auto|table|json`；`auto` 在 TTY 下为 table，管道为 json。`--format json` 时错误信封走 stdout，table 时走 stderr。

## 常用组合

```bash
# 登录（web）→ 自检 → 列 logstore → 探活
slsb login
slsb doctor --profile <name> --format json
slsb logstores --profile <name> --format json
slsb query '*' --profile <name> --logstore <logstore> --line 2 --format json

# 宽窗宽词 → 读原文 → 收窄
slsb query '<业务号>' --profile <name> --from '<窗口>' --format json
slsb query '<业务号>' --profile <name> --from '<窗口>' --no-truncate --format json

# 存在性判据：看行内 cnt，不看外层 count
slsb query '<关键词> | select count(1) as cnt' --profile <name> --from '<窗口>' --format json

# 翻页
slsb query '<关键词>' --profile <name> --from '<窗口>' --line 20 --offset 20 --format json
```
