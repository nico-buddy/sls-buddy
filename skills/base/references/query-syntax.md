# SLS 查询语法速查（通用）

阿里云 SLS 检索语法的通用坑，与具体业务无关。写 query 前先过下面的自检。CLI 参数、错误码与连通性排查见 [troubleshooting.md](troubleshooting.md)。

## 写 query 前 5 秒自检

1. **有 `:` 吗？** 未建索引字段写 `key:value` 会报 `key (X) is not config as key value config`。优先用裸 token。时间串（`10:30:52`）不能当 token——用 `--from` / `--to` 定位。
2. **是 `AND` / `OR` / `NOT` 吗？** 保留词别单查；组合必须显式写 `AND`。**要排除某个词只能用 `A NOT B`**——搜索 UI 的 `-B` / `+B` 语法在 SLS 里当字面 token，静默 0 命中（不报错）。
3. **`select` 了 `message` / `log_id` / `level` / `file` 吗？** 这些字段通常未建索引，`select` 会报 `Column 'X' cannot be resolved`。改成裸 token + `count(1) as cnt`；要取值就读原始行（`--line` + `--no-truncate`）。
4. **key:value 与裸 token 混用漏 `AND` 了吗？** `key: v token` 报 `unexpected TERM`。补 `AND`，或全用裸 token。
5. **profile 与 logstore 同 project 吗？** 跨 project 必 `LogStoreNotExist`，`query=*` 也一样。
6. **带了 `#` 吗？** 行尾注释不属于 query，会报 `unexpected NUMBER_SIGN`。只留 `#` 前的关键词。

**连续 2 条以上 400 就停手**，按上面几类归类一次改对，别一条条试。

## 报错速查

| 报错 / 现象 | 原因 | 正确写法 |
|---|---|---|
| `key (X) is not config as key value config` | 未建索引字段写了 key:value | 裸 token；从日志 JSON 片段整段复制同理——`"k":"v"` 会报此错，拆成裸 `v` |
| `syntax error, unexpected $end ... error near < : >` | 关键词尾带冒号 | 去掉尾冒号 |
| `syntax error, unexpected COLON ... error near < : >` | `Class::method` 或 URI 值里的 `POST::/path`，或时间串单冒号 | 拆成裸 token / 不含冒号的值片；时间用 `--from`/`--to` |
| `syntax error, unexpected AND` | 保留词单独当 query | 别单查；组合用显式 `AND` |
| `unexpected TERM ... error near < x >` | key:value 与裸 token 混用漏 AND | `key: v AND x` 或两个裸 token 空格分隔 |
| `syntax error, unexpected NUMBER_SIGN ... error near < # >` | query 里带了 `#` 注释 | 只留 `#` 前的关键词；自己拼词别加行尾备注 |
| `syntax error, unexpected TERM ... error near < , >` | 从 JSON 整段照抄逗号相连的两个 kv | 拆成 `AND` 连接的裸 token |
| `unexpected LEFTBRACKET` / query 里带 `()` | `()` 被当函数/分组；或漏了 `* \| select` 前缀 | 去掉括号取裸 token；聚合写成 `<token> \| select ...` |
| `ParameterInvalid: unclosed string quote` | 引号短语少了结尾 `"` | 补全成对引号 |
| `Column 'message'/'log_id'/'level'/'file' cannot be resolved` | select 未索引列（`regexp_extract(message,...)`、`where message like` 也算） | 裸 token + `count(1) as cnt`；要取值读原始行 |
| `Column '__tag__:...' cannot be resolved` | tag 列能否 select 因 logstore 而异 | 改裸 token + `count(1)`；别改成单引号，那会变成字符串字面量假成功 |
| `Function regexp_count not registered` | SLS SQL 没有 `regexp_count` | 裸 token + `count(1) as cnt`，或 `count(1) where regexp_like(<字段>,'<pattern>')` |
| `'date_format(...)' must be an aggregate expression or appear in GROUP BY` | 非聚合列漏 `group by` | 补 `group by d`，或只查 `count(1)` |
| `Column '%y-%m-%d' cannot be resolved` | `date_format` 格式串用了双引号 | 格式串改单引号 `'%Y-%m-%d'` |
| `LogStoreNotExist` | profile 与 logstore 跨 project，或该环境无此层 | 换同环境已有层；别换 profile 重试 |
| `USAGE` / `UNKNOWN`，durationMs≈2-10ms | 客户端参数错（`--line`>100 / `--reverse` 非布尔 / 只给 `--to` / 多余位置参数，query 只是回显） | 读 reason 改参数，别换词换层 |
| `invalid time "yyyy-MM-dd HH:mm"` | 时间缺秒 | 补成 `HH:mm:00` |
| `from_time must be earlier than to_time` | 只给 `--to` 且日期在过去（默认 from=今天） | 同时给 `--from` |
| `SignatureNotMatch` / `AccessKeyId is disabled` | 走了 `ak` 路径，或 AK 不可用 | 看 `doctor` 的 `auth`；需要网页登录时用 `--auth web` 或把配置改回 `web` |
| `session` fail / `No console session` | RAM 网页会话缺失或过期 | 查 `SLSB_PASSWORD` / `SLSB_MFA_SECRET`，必要时 `slsb login` |

## 语法类

1. **不写 key:value，不把含冒号的值当裸 token** — 时间串、尾冒号都报 400。字段出现在 sample `keys` 里，也不等于能写 `key:value`；白名单按 logstore 配置，不能跨层照抄。例外（均按该层实测）：网关类可能开了 `host:` / `req_id:` / `status:`；部分层支持 `content.trace_id:` / `content.log_id:` 点号路径；K8s 采集层可能支持 `__tag__:_container_name_:` 这类 tag key。`文件.php:行号` 也会被当成 key:value，要拆开。
2. **保留词别裸拼** — `not` / `AND` / `OR` 是操作符。英文错误句里的 `not` 会被当 NOT 解析导致恒 0——查英文原文只取不含保留词的 1-2 个 token。`-B` / `+B` 是搜索 UI 语法，SLS 当字面 token，静默 0 命中。以 `-` 开头的查询串要用 `--` 分隔，且 `--` 放在所有选项之后。
3. **key:value 与裸 token 混用必须显式 AND**。
4. **文件名 / 代码引用要拆** — `.` 常是分词符：`foo.php` → `foo`；`Class::method` → 拆 token；`方法名.$params` / `方法名.$return` 去掉 `.$` 后缀。**点号、斜杠是否分词按原文实测**：路由路径有时整段是一个 token，FQCN 有时必须整段抄。URL 的 `?` 之后不要整段照抄，拆成路径词 AND 参数值。**代码形态逐词实测**：`camelCase` 与 `UPPER_SNAKE` 互不通用，下划线可能是 token 内部字符。标点、反引号可能粘在 token 上，先看命中行原文。
5. **中文要 UTF-8** — GBK 编码的 query 静默返回 0 行。
6. **引号是短语语义** — 用裸 token，别从 UI 复制带引号的查询。**长句整段带引号几乎必空**：取最稳的 2-3 个 token 做 AND。部分 logstore 对含空格的引号短语会静默 0 行，优先裸 token。

## 参数类

7. **`--line` ≤ 100** — 超限报 USAGE，默认 20。
8. **时间格式** — `--from` / `--to` 支持 `yyyy-MM-dd`、`yyyy-MM-dd HH:mm:ss`、unix seconds；缺秒报 `invalid time`。**`--to` 左闭右开，不含所写那一秒**；只写日期时 `--from` 解析成 `00:00:00`、`--to` 解析成该日 `23:59:59`。**统计"单日"必须 `--from` / `--to` 写同一天**；要覆盖某日最后一秒又不含次日，写 `--to "次日 00:00:00"`。
9. **`--reverse`** — `true` 最新在前（默认），`false` 最旧在前。查"最早什么时候开始"用 `false`。

## 关键词类

10. **profile 必须显式指定**（`--profile` 或 `SLSB_PROFILE`）。
11. **先宽后窄** — 单号 / 主键本身是好的宽词；别拿通用英文词（如 `case`、`GET`、`POST`）当宽词或探针，噪声极大。Jira 单号通常不是日志 token。
12. **中文日志用中文词，反之亦然** — 但日志原文只有方法名时用方法名。
13. **JSON 值里的中文常被 `\uXXXX` 转义** — 连续中文短语查不到，改用英文 token。
14. **中文不是子串匹配** — 用整句原文，别截子串。
15. **多词 query 是 AND 匹配，命中 ≠ 内容相关** — 命中后看 message / url 原文确认。**反向判据：`A AND B` 与 `A` 同窗计数完全相同 = B 恒存在、没起收窄作用**，这不算查到了。
16. **业务概念词 ≠ 日志 token** — 用户说的是业务话术时别直查，先找业务主键，从命中行读真实 token。
17. **判定 / 摘要行常不含业务号** — 先看打印该行的代码里有没有这个号；结构化摘要行用裸 token + 紧窗口取行，再用同一时刻带业务号的行对齐。
18. **稀有 token 先宽窗确认「有」，再按天定位** — `token | select count(1) as cnt` 看行内 `cnt`>0，再 `| select date_format(__time__,'%Y-%m-%d') as d, count(1) as cnt group by d` 定位到有数据的那天。别在当天窗口空命中后换词换层。

## ID 类

19. **ID 必须完整且形态精确** — SLS 整 token 匹配。前缀、去连字符、大小写改动都查不到。
20. **纯数字 ID 命中可能是巧合** — 可能命中浮点数或 JSON 数值字段。纯数字全空时先找可查的业务主键。
21. **同一 ID 空命中别跨 ≥3 层重试** — 先怀疑 ID 不在日志原文或早于保留期，确认来源。
22. **trace_id / log_id 写法** — 顶层 `trace_id: xxx` 常报 `key (trace_id) is not config`，用裸 token；有的 logstore 支持 `content.trace_id: <原文>` 点号路径，按该层实测。链路排查步骤见 [trace-strategy.md](trace-strategy.md)。

## 结果类

23. **空命中别用相同 query 重试** — 默认窗口是今天，查过去先拉 `--from`。把 query 改成 `<同词> | select count(1) as cnt` 不算换写法（聚合恒返回 1 行，看着像 ✅ 但行内 `cnt=0`）。也可能是事件尚未发生、日志尚未到达，或该 token 已停写；先确认时间点和日志源，别急着换词换层。
24. **>5s 是扫描太宽** — 加第二 token、缩小时间窗、减小 `--line`。
25. **截断时可见结果是子集** — 用 `--offset` 翻页；同一 trace 可能同时有 GET 和 POST，先区分 method 再下结论。
26. **截断 warning 走 stderr** — 若把 stdout/stderr 合并落盘（`> out.json 2>&1`），文件首行带 `warning:` 前缀，`json.load` 会失败——只重定向 stdout，或解析前定位首个 `{`。

## 错误码

- `0` 成功 / `1` 一般错误（含 doctor 检查失败）/ `2` 用法或配置 / `3` SLS API 错误 / `4` 连接错误 / `130` 中断。
- 带 query 的 USAGE（durationMs 几毫秒）是参数错，不是 logstore 名错。
- 连通性探活用 `slsb query "*" --profile <p> --line 2` 或 `slsb logstores --profile <p>`，别用单字符或 `test` 当探针。
- 同一窗口内所有查询同时失败（含 `*`、空 query）→ 先怀疑 CLI / 认证 / 网络，跑 `doctor`，别改 logstore 名。
- 报错后别原样重试，重试前先改用法。
