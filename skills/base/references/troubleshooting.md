# slsb Troubleshooting

## 先跑 doctor

```bash
slsb doctor --profile <name> --format json
```

按 `data.checks[].check/status/detail` 定位：

| check | fail/warn 时的常见原因 |
|---|---|
| config | 没有配置文件或 JSON 解析失败；`slsb config path` 确认。纯环境变量是正常值（`environment only`） |
| endpoint | 未配置 endpoint；`SLSB_ENDPOINT`/`SLS_ENDPOINT` 或 profile 的 `endpoint` |
| project | 未配置 project；`SLSB_PROJECT`/`SLS_PROJECT` 或 profile 的 `project` |
| auth | 当前认证模式：`ak` 或 `web` |
| session | 仅 `web`：RAM 网页会话缺失、过期或自动登录失败；查登录配置与 `SLSB_PASSWORD` / `SLSB_MFA_SECRET`，必要时 `slsb login` |
| default logstore | `warn` = 未配置默认 logstore（非错误）；query 时要显式 `--logstore` |
| connection | endpoint 不可达 / 凭据错误 / project 无权限 / 网页会话失败；`detail` 是原始错误，`healthy=false` 且 exit 1 |
| output | format/maxColWidth 配置异常（如 maxColWidth < 4） |

doctor 只验证"可访问"，**不代表任意 query 能命中**。命中问题按下面排查。

## 按错误码/退出码

### `USAGE` / `CONFIG` / exit 2

- **缺 profile**：数据命令要 `--profile <name>` 或 `SLSB_PROFILE`；`defaultProfile` 对 query/logstores/doctor 不生效。`slsb profile list` 看可用 profile。
- **缺 logstore**：没设 `--logstore` 且 profile 无 `defaultLogstore`（也无 `SLSB_DEFAULT_LOGSTORE`）。
- **缺配置字段**：endpoint / project 缺失会报 `CONFIG`。`ak` 模式下还要求 accessKeyId / accessKeySecret；`accessKeySecretEnv` 指向的变量未设置也会报 `CONFIG`。`web` 模式不要求 AK。
- **时间格式错误**：`invalid time "..."` —— 只支持 `yyyy-MM-dd`、`yyyy-MM-dd HH:mm:ss`、unix 秒；缺秒（`yyyy-MM-dd HH:mm`）要补成 `HH:mm:00`。
- **时间先后错误**：`from_time must be earlier than to_time` —— 只给 `--to` 且日期在过去（默认 from=今天）；同时给 `--from`。
- **`--line` 越界**：必须是 1–100；`--offset` 必须正整数；`--reverse` 必须是布尔值。
- **flag 用错命令**：`--file`/`--from`/`--to`/`--line`/`--offset`/`--reverse`/`--topic`/`--no-truncate` 只对 `query` 有效；`config`/`profile` 不接受 `--profile` 及这些 flag。
- **query 输入冲突**：`--file` 与位置参数同时给；文件为空。
- 注意：exit 2 且 `--format json` 时错误信封在 **stdout**；table 时在 **stderr**。

### `SLS` / exit 3

SLS API 返回的语法/服务错误。按报错文案归类，别一条条试。更完整的语法、关键词与 ID 规则见 [query-syntax.md](query-syntax.md)。

| 报错 / 现象 | 原因 | 正确写法 |
|---|---|---|
| `key (X) is not config as key value config` | 未建索引字段写了 key:value；从日志 JSON 整段复制同理 | 裸 token；拆分 `"k":"v"` 为裸 `v` |
| `syntax error, unexpected $end ... error near < : >` | 关键词尾带冒号 | 去掉尾冒号 |
| `syntax error, unexpected COLON ... error near < : >` | `Class::method` / `POST::/path` / 时间串单冒号 | 拆成不含冒号的裸 token；时间用 `--from`/`--to` |
| `syntax error, unexpected AND` | 保留词单独当 query | 别单查 `AND`/`OR`/`NOT`；组合显式 `AND` |
| `unexpected TERM ... error near < x >` | key:value 与裸 token 混用漏 AND | 补 `AND`，或全用裸 token |
| `syntax error, unexpected NUMBER_SIGN ... error near < # >` | query 里带了 `#` 注释 | 只留 `#` 前的关键词 |
| `Column 'message'/'log_id'/'level'/'file' cannot be resolved` | select 未索引列（`regexp_extract(message,...)` 也算） | 裸 token + `count(1) as cnt`；要取值读原始行 |
| `Function regexp_count not registered` | SLS SQL 没有该函数 | 裸 token + `count(1) as cnt`，或 `count(1) where regexp_like(<字段>,'<pattern>')` |
| `'date_format(...)' must be an aggregate expression or appear in GROUP BY` | 非聚合列漏 group by | 补 `group by d`，或只查 `count(1)` |
| `LogStoreNotExist` | profile 与 logstore 跨 project，或该环境无此层 | 换同环境已有层；**别换 profile 重试** |
| `SignatureNotMatch` / `AccessKeyId is disabled` | 走了 `ak` 路径，或 AK 不可用 | 看 doctor 的 `auth`；需要网页登录时改回 `web`，别改关键词 |
| 同一批查询（含 `*`）全部失败 | CLI / 认证 / 网络问题，不是 logstore 名错 | 先 `doctor`，再用 `*` 复核 |

**连续 2 条以上 400 就停手**，按上表归类一次改对。

### `CONNECTION` / exit 4

- `ECONN*`、`ENOTFOUND`、`ETIMEDOUT`：endpoint 不可达。确认网络/VPN 与 endpoint 正确，再 `doctor`。
- 不要因为连接失败就换 logstore 或 profile 重试——先确认端点。

### exit 1 / `UNKNOWN`

- 一般错误 / doctor 检查失败 / 未知错误。看信封 `reason`。

## 结果不符合预期

- **`count:0` 但预期有数据**：默认窗口是今天，查过去先拉 `--from`；空命中先怀疑关键词或时间窗，别原样重试。
- **聚合看着 ✅ 但其实没数据**：`query | select count(1) as cnt` 恒返回 1 行，外层 `count=1`，但行内 `cnt=0` 才是真相。存在性判据用 `slsb query '*' ...` 看 `count`。
- **多词命中但内容不相关**：多词是 AND 匹配，token 可能在不同字段凑出命中；看 `logs[].contents` 原文确认。反向判据：`A AND B` 与 `A` 同窗计数完全相同 = B 恒存在、没起收窄作用。
- **截断时可见结果是子集**：warning 在 stderr；用 `--offset` 翻页；需要全文用 `--no-truncate`。同一 trace 可能同时有 GET/POST，先区分 method 再下结论。
- **合并重定向后 JSON 解析失败**：warning 前缀带进文件首行；只重定向 stdout，或解析前定位首个 `{`。
- **`>5s` 响应慢**：扫描太宽；加第二 token、缩小时间窗、减小 `--line`。
- **中文查不到**：GBK 编码的 query 静默 0 行（要 UTF-8）；JSON 值里的中文常被 `\uXXXX` 转义，连续中文短语改用英文 token；中文不是子串匹配，用整句原文别截子串。
- **英文错误句查不到**：`not` 会被当 NOT 解析导致恒 0；只取不含保留词的 1–2 个 token。
- **ID 查不到**：SLS 整 token 匹配，前缀/去连字符/改大小写都查不到；纯数字 ID 命中可能是浮点数/数值字段的巧合。同一 ID 空命中别跨 ≥3 层重试，先确认来源与保留期。
- **`trace_id: xxx` 报错**：顶层 key:value 常报未建索引；先试裸 token，`content.trace_id:` 点号路径按该 logstore 实测。
- **稀有 token 定位**：`token | select count(1) as cnt` 看行内 `cnt>0`，再 `| select date_format(__time__,'%Y-%m-%d') as d, count(1) as cnt group by d` 定位到有数据的那天，别在当天窗口反复空命中。

## 凭据与配置

- 配置发现顺序：`--config` > `SLSB_CONFIG` > `./slsb.config.json` > 用户配置。
- 数据命令必须显式 `--profile` 或 `SLSB_PROFILE`；`defaultProfile` 不生效。
- 凭据环境变量优先于配置文件；`SLSB_*` 优先于旧别名 `SLS_*`。
- `.env` 自动加载且不覆盖已有环境变量。
- `web` 模式看登录配置与 `SLSB_PASSWORD` / `SLSB_MFA_SECRET`；`ak` 模式看 AccessKey。
- **不要读取/打印** accessKeyId/accessKeySecret/securityToken、密码、MFA 或 `.env` 内容；排查认证只看 `doctor` 的 checks 与 `profile list` 摘要。

## CLI 不可用

```bash
slsb --version
# command not found:
cd /d D:/workspace/tools/slsBuddy && npm link
# 或直接用绝对路径:
node D:/workspace/tools/slsBuddy/dist/cli.js --version
```

源码改动后重新构建：`cd /d D:/workspace/tools/slsBuddy && npm run build`。

上线前用 `slsb doctor --profile <name>` 验证端点与 project 可访问；但记住 doctor healthy 不代表任意 query 能命中。
