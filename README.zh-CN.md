# slsb

面向人和 AI agent 的只读阿里云 SLS（日志服务）查询 CLI。

`slsb` 把一次日志查询收敛成单条命令，并返回稳定的 JSON 信封，终端里的人和解析 stdout 的 agent 都能得到同样可预测的结果。不需要 MCP server，没有交互式翻页，没有隐藏状态。

```
slsb query "54K292" --profile pro-web --from 2026-10-01
```

## 为什么

手工查 SLS 是一串容易悄悄出错的事情：哪个 project、哪个 logstore、什么关键词形态、哪个时间窗口。`slsb` 把这些收敛到一条命令，并返回：

- 失败时带 **`ok` / `code` / `reason`**，失败也机器可读
- **有界输出** — 每个字符串字段限长、总 payload 限量，agent 不用为 5 MB 的日志行买单
- **审计轨迹** — 每次调用一条 JSONL，可选但推荐开启
- **明确退出码** — `0` 成功，`1` 错误，`2` 用法/配置，`3` SLS 错误，`4` 连接错误

## 作为 Plugin 安装（AI agent 推荐）

CLI `undefined` 随 plugin 包一起分发在插件根目录 `bin/`，插件启用后自动进入 PATH，无需 `npm link`。同时附带 `undefined` skill，让 agent 知道在什么场景用哪个命令。

发布包由 GitHub Actions 构建（tag `v*` 或手动触发 CI），四种格式同时产出：

| 目标 | Manifest 位置 |
|---|---|
| WorkBuddy / CodeBuddy | `.codebuddy-plugin/plugin.json` |
| Claude Code | `.claude-plugin/plugin.json` |
| Cursor | `.cursor-plugin/plugin.json` |
| Agent Plugins 开放标准 | 根目录 `plugin.json` |

CI 只上传构建产物 artifact（`buddy-plugin-packages`），不推送市场仓库。想随更新保留自己的场景，请用 buddy-kit 安装：

```bash
npm install -g github:nico-buddy/buddy-kit
buddy-kit catalog add gh https://github.com/nico-buddy --scan
buddy-kit install sls-query@gh
buddy-kit scenario path sls-query   # 查看可写的场景目录
```

skill 的 `scenarios/` 目录归使用者所有：新建 `xxx.md` 并在 `INDEX.md` 登记触发条件即可，无需改 `SKILL.md`，安装/更新也不会覆盖它。发布包只带空模板，你本地写的场景不会被打包出去。

## 安装

```bash
npm install -g sls-buddy    # 提供 `slsb` 命令
```

需要 Node.js >= 20.12。

开发模式：

```bash
npm install
npm run build
npm link          # 让 `slsb` 全局可用
```

## 认证

`slsb` 支持两种认证：

- `web`：用 RAM 账密登录后，走网页接口查日志。没有有效会话时会自动登录。
- `ak`：原来的 AccessKey SDK 路径。

认证方式由配置文件顶层的 `auth` 控制，取值 `ak` 或 `web`。未写时默认 `ak`。单次命令可用 `--auth web|ak` 覆盖。

登录配置查找顺序：

1. `$SLSB_LOGIN_CONFIG` / `$SLSW_CONFIG`
2. 当前目录的 `slsb.login.json` / `slsw.config.json`
3. `%APPDATA%\slsb\login.json`
4. `%APPDATA%\slsw\config.json`

把 `slsb.login.example.json` 复制为 `%APPDATA%\slsb\login.json`，填写 RAM 完整登录名。密码和 MFA 建议放环境变量 `SLSB_PASSWORD` / `SLSB_MFA_SECRET`，也兼容已有的 `SLSW_PASSWORD` / `SLSW_MFA_SECRET`。

```bash
slsb login
slsb doctor --profile pro-web
```

## 配置

`slsb` 读取找到的第一个配置文件：

1. `--config <path>`
2. `$SLSB_CONFIG`
3. `./slsb.config.json`（当前目录）
4. `%APPDATA%\slsb\config.json`（Windows）或 `~/.config/slsb/config.json`

把 `slsb.config.example.json` 复制为 `slsb.config.json`，填入自己的值。顶层 `auth` 取 `ak` 或 `web`。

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

### profile 字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `endpoint` | 是 | 裸主机或完整 URL；缺少 `https://` 会自动补 |
| `project` | 是 | SLS project 名称 |
| `accessKeyId` | `ak` 模式必填 | AK id；`web` 模式可省略 |
| `accessKeySecretEnv` | `ak` 模式二选一 | 存放密钥的环境变量名——**推荐** |
| `accessKeySecret` | `ak` 模式二选一 | 内联密钥；不推荐，会明文落盘 |
| `securityTokenEnv` / `securityToken` | 否 | STS 临时凭据 |
| `defaultLogstore` | 否 | 有了它可省略 `--logstore` |
| `defaultLine` | 否 | 1–100，默认 20 |
| `defaultQuery` | 否 | 默认 `*`（浏览模式） |

### profile 必须显式指定

**没有隐式默认 profile。** `query`、`logstores` 和 `doctor` 都需要 `--profile <name>` 或 `$SLSB_PROFILE`。两者都没给会报 `CONFIG` 错误。

这是刻意为之。把日志查询指向错误环境是代价高昂的错误，而静默默认值正是它发生的方式。配置文件里的 `defaultProfile` 因此被这些命令忽略——**不要依赖它**。

```bash
slsb query "GET" --profile sit-web
SLSB_PROFILE=sit-web slsb query "GET"     # 等价
```

### 每个环境一个 project

**环境由 `project` 决定，不是 logstore 名。** `sit-*` logstore 只存在于非生产 project。把 `sit-*` logstore 配到生产 project 会报 `LogStoreNotExist` —— 这是最常见的配置错误。

如果跑多个环境，给每个环境单独配 profile，并把 project 值区分开：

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

用之前先验证 profile：

```bash
slsb doctor --profile sit-web     # 检查配置、endpoint、project、logstore、连通性
```

### 没有专属 profile 的 logstore

任何 profile 都能通过 `--logstore` 指向别的 logstore；`--profile` 仍提供 endpoint 和凭据。

```bash
slsb query "keyword" --profile pro-web --logstore app-monitor-laravel
```

## 用法

```
slsb <command> [arguments] [options]

命令：
  query <keyword|->    查询 SLS 日志
  logstores            列出配置 project 下的 logstore
  doctor               检查配置、连通性和 logstore 访问权限
  profile list         列出已配置的 profile（不显示密钥）
  config path          打印生效的配置文件路径
  config remove-profile <name>
```

### 查询输入

```bash
slsb query "keyword" --profile pro-web     # 字面查询
slsb query --profile pro-web                # 浏览：用默认查询，通常是 *
slsb query -f query.txt --profile pro-web   # 从文件读取
echo "keyword" | slsb query - --profile pro-web
```

空查询不是错误——表示"用 profile 的默认查询浏览"。空**文件**是错误。

### 选项

| 选项 | 说明 |
|---|---|
| `-p, --profile <name>` | 使用的 profile（除非设了 `$SLSB_PROFILE`，否则必填） |
| `-c, --config <path>` | 配置文件 |
| `-l, --logstore <name>` | 目标 logstore，覆盖 `defaultLogstore` |
| `-f, --file <path>` | 从文件读取查询 |
| `--from <time>` | 起始时间：`yyyy-MM-dd`、`yyyy-MM-dd HH:mm:ss` 或 unix 秒 |
| `--to <time>` | 结束时间，格式同上 |
| `--line <n>` | 返回行数，1–100（默认取 profile 配置） |
| `--offset <n>` | 分页偏移 |
| `--reverse <bool>` | `true` 最新在前（默认），`false` 最早在前 |
| `--topic <string>` | SLS topic 过滤 |
| `--format <fmt>` | `auto` \| `table` \| `json`（默认 `auto`：TTY 表格，管道 JSON） |
| `--no-truncate` | 返回完整字段值，忽略体积上限 |
| `--audit-log <path>` | 追加一条 JSONL 审计记录 |
| `-v, --verbose` | 打印堆栈 |
| `-h, --help`, `-V, --version` | |

只精确到分钟的时间会被拒绝（`yyyy-MM-dd HH:mm` 缺秒）——补 `:00`。只有日期的 `--to` 覆盖整天。

### 输出

`--format auto` 在 stdout 是 TTY 时选 `table`，管道时选 `json`，脚本和 agent 不用显式要求就能拿到 JSON。

JSON 成功信封：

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

JSON 错误信封：

```json
{ "ok": false, "command": "query", "code": "SLS", "reason": "...", "durationMs": 81 }
```

`code` 取值之一：`CONFIG`、`USAGE`、`SLS`、`CONNECTION`、`UNKNOWN`。

### 输出体积限制

| 限制 | 值 | 行为 |
|---|---|---|
| 单个字符串字段 | 4000 字符 | 截断并标记 `…(truncated, N chars)` |
| 总 payload | 512 KB | 停止收集行，`truncated: true` |
| 嵌套深度 | 6 | 替换为 `[array:N]` / `[object]` |

截断信息写在 **stderr** 的 `warning:` 行，刻意不进 stdout，保证 `stdout | jq` 仍可解析。用 `--no-truncate` 关闭限制（注意：单条 SLS 日志行可能有数 MB）。

### doctor

`doctor` 会逐项运行并报告检查结果，而不只给一个结论：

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

任一检查失败，`doctor` 退出 `1`，打印 `Some checks failed.`，信封带 `"ok": false` 和 `"healthy": false`，审计记录也标 `"ok": false`。

### 审计日志

设置 `audit.path`（或 `--audit-log`）后，每条命令都能追加一行 JSONL：

```json
{"ts":"2026-11-04T06:43:59.242Z","profile":"sit-web","logstore":"sit-app-web","command":"doctor","ok":false,"durationMs":91}
```

审计失败不会影响命令，只在 stderr 报 warning。

### 环境变量

`SLSB_PROFILE`、`SLSB_CONFIG`、`SLSB_ENDPOINT`、`SLSB_PROJECT`、`SLSB_ACCESS_KEY_ID`、
`SLSB_ACCESS_KEY_SECRET`、`SLSB_SECURITY_TOKEN`、`SLSB_DEFAULT_LOGSTORE`、
`SLSB_DEFAULT_LINE`、`SLSB_DEFAULT_QUERY`、`SLSB_FORMAT`、`SLSB_MAX_COL_WIDTH`、
`SLSB_AUDIT_LOG`

`SLS_*` 作为旧别名仍可使用。

当前目录的 `.env` 会自动加载——方便把 `SLSB_SECRET` 留在 shell 历史之外。

## 退出码

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 一般错误（含 doctor 检查失败） |
| 2 | 用法或配置错误 |
| 3 | SLS API 错误 |
| 4 | 连接错误 |
| 130 | 中断 |

## 安全

`slsb` 是只读的：只调用 `GetLogs` 和 `ListLogStores`。除了可选审计日志，它不能写入、删除或修改 SLS 或本机上的任何东西。

## 开发

```bash
npm run build       # tsc -> dist/
npm test            # jest
npm run typecheck   # tsc --noEmit
```

## 许可证

ISC
