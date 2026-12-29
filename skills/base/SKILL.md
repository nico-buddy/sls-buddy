---
name: sls-query-playbook
description: "阿里云 SLS 日志查询的路由层，配合 slsb CLI 使用。查日志时决定走哪个环境 / project / profile / logstore、传什么关键词、避开哪些 SLS 语法坑。Use this skill when the user asks to check logs / troubleshoot an error / find a trace / verify whether an operation reached a service, on any environment. Triggers: 查日志, SLS, 日志排查, 查trace, 报错日志, 生产日志, 测试环境日志, 线上排查, 日志为空. Do NOT trigger for: 数据库实时值查询, 业务规则/流程/概念解释, 表结构与字段含义, 代码结构与调用链."
agent_created: true
---

# SLS Query Playbook（通用基线）

`slsb` CLI 的**路由层**：查日志时决定走哪个环境、哪个 project、哪个 profile / logstore、传什么关键词、踩什么坑。slsb 负责执行查询，本 skill 负责"别乱试 logstore、别乱拼关键词"。

> 这是随工具分发的通用说明书，不要在里面写自己的 project ID、logstore、单号、实测计数等私有数据。各团队的映射与高频场景写在同目录的 `scenarios/` 里（见文末「本地场景」）。

## ⚠️ 强制前置（gate）

**任何 `slsb query` 前必须先加载本 skill，再走决策流程。加载前不要直接跑查询。**

- 先确认 CLI 可用：`slsb --version`。插件方式安装时 `slsb` 随包分发在插件的 `bin/`，插件启用后自动进 PATH，无需 npm link。若命令丢失，说明插件未启用或 PATH 未刷新；从源码安装时才需要 `npm run build && npm link`。
- 认证方式由配置顶层 `auth` 控制：`ak` 或 `web`，未写时默认 `ak`。`web` 用 RAM 账密登录后走网页接口；没有有效会话时 query/logstores/doctor 会自动登录。单次命令可用 `--auth web|ak` 覆盖。登录：`slsb login`。密码和 MFA 优先环境变量 `SLSB_PASSWORD` / `SLSB_MFA_SECRET`。
- 首次使用或环境可疑：`slsb doctor --profile <name> --format json`，确认 `data.healthy=true`，并看 `data.checks[]`（config/endpoint/project/auth/session/default logstore/connection/output）。doctor 只验证配置、端点与 logstore 可访问，不代表任意 query 能命中。同一批查询（含 `*` / 空 query）全部失败时，先 doctor，别改 logstore 名或关键词。
- **必须显式指定 profile**：`--profile <name>` 或 `SLSB_PROFILE`。两者都不给时 slsb 直接报 CONFIG 错——配置里的 `defaultProfile` 对 query / logstores / doctor **不生效**（防误查环境的安全设计，别绕）。
- **环境由 project 决定，不由 logstore 名决定。** 同名 logstore 可以出现在多个 project，数据不互通。把 A 环境的 logstore 配到 B 环境的 profile 必然 `LogStoreNotExist`；`--logstore` 覆盖不受配置层保护，必须自己保证它属于该 profile 的 project。
- **命中场景 → 先过「写 query 前自检」（细则见 `references/query-syntax.md`）→ 按裸 token 拼关键词 → 跑查询。** 未命中 → 先 `slsb logstores --profile <name>` 列候选，按名确认再查。
- 关键词或时间窗拿不准时**先宽后窄**；空命中先怀疑关键词或时间窗，别原样重试。
- 本 CLI **只读**（查询日志、列 logstore、自检），没有写操作；不要把日志查询当成数据修改通道。

## slsb 调用约定

| 用途 | 命令 |
|---|---|
| 查日志 | `slsb query '<keyword>' --profile <name> [--logstore <name>] [--from ... --to ...] [--line n] --format json` |
| 从 stdin/文件读 query | `slsb query - --profile <name>` / `slsb query -f q.txt --profile <name>` |
| 列 logstore | `slsb logstores --profile <name> --format json` |
| 环境自检 | `slsb doctor --profile <name> --format json` |
| RAM 登录 | `slsb login` |
| 列 profile | `slsb profile list` |
| 配置文件位置 | `slsb config path` |

通用 flag：`-p/--profile <name>`、`-c/--config <path>`、`-l/--logstore <name>`（覆盖 profile 的 defaultLogstore）、`-f/--file <path>`、`--format auto|table|json`、`--from` / `--to`、`--line <n>`、`--offset <n>`、`--reverse <bool>`、`--topic <string>`、`--no-truncate`、`--audit-log <path>`、`--auth ak|web`、`-v/--verbose`、`-h/--help`、`-V/--version`。

- `--line` 默认取 profile 的 `defaultLine`（默认 20），范围 1–100。
- `--reverse` 默认 `true`（最新在前）；`false` 最旧在前。
- `--from`/`--to` 支持 `yyyy-MM-dd`、`yyyy-MM-dd HH:mm:ss`、unix 秒；只给 `--from` 且为纯日期时覆盖当天；默认窗口是"今天"。
- `--file`/`--from`/`--to`/`--line`/`--offset`/`--reverse`/`--topic`/`--no-truncate` 只对 `query` 有效。

## 决策树

```
用户查什么日志?
├── 连通性 / 配置 / 权限问题      → doctor
├── 不知道有哪些 logstore         → logstores --profile <name>
├── 环境先定
│   ├── 生产 / 线上               → <生产 profile>
│   ├── 测试 / SIT / UAT / dev    → <对应非生产 profile>
│   └── 没说但像测试数据 / 无法判断 → 先问，别默认查生产
├── 业务场景 → logstore
│   ├── 有场景 → 按「场景 → profile/logstore」映射取目标
│   └── 没有 → logstores 列候选，按名确认后再查
├── 关键词
│   ├── 有已验证 token            → 用它
│   └── 没有 → 按裸 token 规则拼（见下）
└── 仍不确定 → 先宽窗宽词探活，再逐步收窄
```

**探活某 logstore 在窗口内有没有数据**：用 `slsb query "*" --profile <p> --logstore <l> --from ... --to ...` 看返回的 `count`（`0` = 该窗无数据）。**别用 `count(1)` 聚合的 `count` / rowCount 当存在性判据**——聚合恒返回 1 行，即使行内 `cnt=0`。**也别拿 logstore 名 / profile 名当 query**——它们不是日志 token。

## 写 query 前 5 秒自检

1. **有 `:` 吗？** 未建索引字段写 `key:value` 会报 `key (X) is not config as key value config`。优先用裸 token。时间串（`10:30:52`）不能当 token——用 `--from`/`--to` 定位。
2. **是 `AND` / `OR` / `NOT` 吗？** 保留词别单查；组合必须显式写 `AND`。**要排除某词只能用 `A NOT B`**——搜索 UI 的 `-B`/`+B` 在 SLS 里当字面 token，静默 0 命中。
3. **`select` 了 `message`/`log_id`/`level`/`file` 吗？** 这些字段通常未建索引，`select` 会报 `Column 'X' cannot be resolved`。改成裸 token + `count(1) as cnt`；要取值就读原始行（`--line` + `--no-truncate`）。
4. **key:value 与裸 token 混用漏 `AND` 了吗？** 补 `AND`，或全用裸 token。
5. **profile 与 logstore 同 project 吗？** 跨 project 必 `LogStoreNotExist`，`query=*` 也一样。
6. **带了 `#` 吗？** 行尾注释不属于 query，会报 `unexpected NUMBER_SIGN`。只留 `#` 前的关键词。

**连续 2 条以上 400 就停手**，按上面几类归类一次改对，别一条条试。

## 核心原则（跨场景通用）

1. **存在 ≠ 有数据**：logstore 存在、profile healthy，都不代表任意 query 能命中。
2. **保留期限制**：日志有保留期，`--from` 拉得再早也看不到已滚出保留期的日志；空命中先确认时间窗是否早于保留期。
3. **先宽后窄**：单号/主键本身是好的宽词；不确定第二 token 时先单查主键。
4. **空命中别原样重试**：SLS 空命中不是缓存问题。先自检，再换词/换窗/换层。
5. **命中 ≠ 相关**：多词 query 是 AND 匹配，各 token 可能在不同字段凑出"命中"。命中后看原文确认。
6. **trace_id + log_id**：trace_id 看链路纵深，log_id 看节点横向牵连。先按业务号宽查，再从命中行原文抽出两个 ID 分别收窄；ID 形态按原文精确查（大小写、连字符、前后缀都不能改）。步骤见 `references/trace-strategy.md`。

## 输出约定

- 成功 JSON：`{ ok, command, profile, query?, summary?, logs?, logstores?, healthy?, checks?, truncated?, warnings?, durationMs }`。
  - `query`：`{ project, logstore, keyword, from, to, line, offset, reverse, count }`；`count` 是**页内行数**，不是命中总数。
  - `logs[]`：`{ time, timestamp, contents }`；`summary[]` 最多前 5 条预览。
- 失败 JSON：`{ ok:false, command, code, reason, durationMs }`。
- 错误码：`CONFIG`（2）、`USAGE`（2）、`CONNECTION`（4）、`SLS`（3）、`UNKNOWN`（1）。
- 退出码：`0` 成功、`1` 一般错误（含 doctor 检查失败）、`2` 用法/配置、`3` SLS API 错误、`4` 连接错误、`130` 中断。
- `--format auto`：TTY 出表格，管道出 JSON（agent 场景默认拿 JSON）。
- 截断 warning 走 **stderr**，stdout 始终可解析；需要全文用 `--no-truncate`。
- 判断"有没有数据"看 `| select count(1) as cnt` 的行内 `cnt`，或 `*` 浏览的 `count`；不要把外层 `count` 当命中总数。

## Common Pitfalls

1. **必须显式 `--profile`** — `defaultProfile` 对 query/logstores/doctor 不生效。
2. **环境看 project，不看 logstore 名** — 同名 logstore 跨 project 数据不互通；`--logstore` 覆盖要自己保证同 project。
3. **别把 logstore 名 / profile 名当 query** — 它们不是日志 token；探活用 `*` 或单号。
4. **未建索引字段别写 `key:value`** — 优先裸 token；时间串用 `--from`/`--to`。
5. **`A NOT B`，不是 `-B`** — 保留词 `AND`/`OR`/`NOT` 别单查；组合显式写 `AND`。
6. **中文要 UTF-8** — GBK 编码的 query 静默返回 0 行；JSON 值里的中文常被 `\uXXXX` 转义，连续中文短语查不到，改用英文 token。中文不是子串匹配，用整句原文别截子串。
7. **引号是短语语义** — 别从 UI 复制带引号的查询；长句整段带引号几乎必空，取最稳的 2–3 个 token 做 AND。
8. **文件名 / 代码引用要拆** — `.` 是分词符（`foo.php` → `foo`）；`Class::method` 拆 token；代码形态（`camelCase` vs `UPPER_SNAKE`）按原文实测。
9. **业务概念词 ≠ 日志 token** — 用户说业务话术时先找业务主键，从命中行原文抄 token。
10. **多词命中 ≠ 相关** — 反向判据：`A AND B` 与 `A` 同窗计数完全相同 = B 恒存在、没起收窄作用，不算查到了。
11. **`--line` ≤ 100**，默认 20；超限报 USAGE。
12. **`--to` 左闭右开** — 不含所写那一秒；只写日期时 `--from` 解析成 `00:00:00`、`--to` 解析成 `23:59:59`。统计"单日"必须 `--from`/`--to` 写同一天；要覆盖某日最后一秒又不含次日，写次日 `--to "00:00:00"`。
13. **ID 要完整精确** — SLS 整 token 匹配，删连字符/截前缀/改大小写都查不到；纯数字 ID 命中可能是巧合。
14. **截断 warning 在 stderr** — 合并重定向落盘时首行带 `warning:` 前缀，`json.load` 会失败；只重定向 stdout，或解析前定位首个 `{`。
15. **ID 空命中别跨 ≥3 层重试** — 先怀疑 ID 不在日志原文或早于保留期，确认来源。
16. **>5s 是扫描太宽** — 加第二 token、缩小时间窗、减小 `--line`。
17. **同一批查询全失败先查环境** — 含 `*` / 空 query 也失败时，是 CLI、认证或网络问题，不是 logstore 名错。`web` 模式看 session；误走 `ak` 常见 `SignatureNotMatch` / `AccessKeyId is disabled`。

## Examples

```bash
slsb --version
slsb login
slsb profile list
slsb doctor --profile <name> --format json
slsb logstores --profile <name> --format json
slsb query '*' --profile <name> --line 2 --format json
slsb query '<关键词>' --profile <name> --from '2026-11-01' --to '2026-11-02' --format json
slsb query '<单号>' --profile <name> --from '<窗口>' --format json
slsb query '<关键词> | select count(1) as cnt' --profile <name> --from '<窗口>' --format json
slsb query '<关键词>' --profile <name> --logstore <logstore> --reverse false --line 50 --format json
echo '<关键词>' | slsb query - --profile <name>
slsb query -f q.txt --profile <name> --format json
slsb config path
```

## Related

- 完整命令参数、默认值与数据结构见同目录 `references/commands.md`。
- SLS 查询语法坑、关键词与 ID 规则见 `references/query-syntax.md`。
- `trace_id` / `log_id` 组合排查见 `references/trace-strategy.md`。
- 连通性/权限/空命中/语法报错的排查见 `references/troubleshooting.md`。
- 改 description / 触发词后的边界回归见 `references/trigger-cases.md`。
- 其他数据源（DB、Kafka、Jira）走各自对应的 playbook。

## 本地场景（可选）

本 skill 的 `scenarios/` 目录用于存放使用者自己的场景，安装和更新都不会覆盖它。

处理请求前：

1. 若 `scenarios/INDEX.md` 存在，读取它并按「触发条件」匹配当前问题；
2. 读取匹配到的场景文件（场景里可含你们自己的 project / profile / logstore 映射、已验证关键词与高频排查场景），按其中的约定执行；
3. 目录不存在、索引为空或无匹配时，忽略本节，按上面的通用流程处理。

场景文件与通用说明不一致时，以场景文件为准——它更贴近使用者的实际环境。

维护场景目录（不需要任何额外工具）：

在本 skill 所在目录新建 `scenarios/`，写 `INDEX.md` 登记触发条件与场景文件，再写对应场景文件即可。目录不存在时忽略本节。把私有数据（真实 project ID、logstore、单号、实测计数）留在场景文件里，不要回写进本说明书。

注意：从官方 marketplace 安装的插件，其目录由工具托管，插件更新会整体替换。若需要定制内容跨更新保留，请将整个 skill 目录复制到你自己的位置，用 buddy-kit 管理（场景目录在 build/update 时原样保留）。如果你已有一份积累多年的本地完整版，不要把两者互相覆盖：只把通用化后的经验回流到项目版，私有数据留在本地版。
