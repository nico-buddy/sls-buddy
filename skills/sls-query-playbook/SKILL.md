---
name: sls-query-playbook
description: "阿里云 SLS 日志查询的路由层，配合 slsb CLI 使用。查日志时决定走哪个环境 / project / profile / logstore、传什么关键词、避开哪些 SLS 语法坑。Use this skill when the user asks to check logs / troubleshoot an error / find a trace / verify whether an operation reached a service, on any environment. Triggers: 查日志, SLS, 日志排查, 查trace, 报错日志, 生产日志, 测试环境日志, 线上排查, 日志为空. Do NOT trigger for: 数据库实时值查询, 业务规则/流程/概念解释, 表结构与字段含义, 代码结构与调用链."
---

# SLS Query Playbook（通用基础版）

`slsb` CLI 的**路由层**：查日志时决定走哪个环境、哪个 project、哪个 profile / logstore、传什么关键词、踩什么坑。slsb 负责执行查询，本 skill 负责"别乱试 logstore、别乱拼关键词"。

> **这是基础版，不是成品。** 每个团队的 project、logstore、业务关键词都不同。按 [references/extending.md](references/extending.md) 填自己的映射、加自己的场景。基础版只提供通用骨架、SLS 语法坑和扩展方法。

## ⚠️ 强制前置（gate）

**任何 `slsb query` 前必须先加载本 skill**，再走决策流程。加载前不要直接跑查询。

- **必须显式指定 profile**：传 `--profile <name>` 或设 `SLSB_PROFILE`。两者都不给时 slsb 直接报 CONFIG 错——配置里的 `defaultProfile` 对 query / logstores / doctor **不生效**（防误查环境的安全设计，别绕）。
- **环境由 project 决定，不由 logstore 名决定。** 同名 logstore 可以出现在多个 project，数据不互通。把 A 环境的 logstore 配到 B 环境的 profile 必然 `LogStoreNotExist`；显式 `--logstore` 覆盖不受配置层保护，必须自己保证它属于该 profile 的 project。
- **命中场景 → 先过 [query-syntax.md](references/query-syntax.md) 的「写 query 前自检」→ 按裸 token 拼关键词 → 跑查询。**
- 未命中 → 先 `slsb logstores --profile <env>-<层>` 列候选，按名确认，补进 `logstore-map` 再查（见 extending.md）。
- 关键词或时间窗拿不准时**先宽后窄**；空命中先怀疑关键词或时间窗，别同 query 重试。

## 环境与 project

常见做法是**按环境拆 project**（生产一个、非生产一个），环境内再按应用/层级拆 logstore。

| 环境 | Project | 说明 |
|---|---|---|
| `<生产>` | `<project-id-prod>` | 填自己的，见 extending.md |
| `<非生产>` | `<project-id-nonprod>` | 可含 sit / uat / dev 等多套，按 project 或 logstore 前缀区分 |

规则：

1. **判断环境看 project，不看 logstore 名。** 不要因为 logstore 名带 `sit-` / `prod-` 就断言它属于某个 project——两种 project 里都可能存在同名 logstore。
2. **profile 绑定 project。** 一个 profile 的 endpoint + AK + project 是固定的，换环境先换 profile。
3. **没有专属 profile 的 logstore**：用「任意同环境 profile 供端点凭证 + `--logstore` 覆盖目标」：

```bash
slsb query "keyword" --profile <同环境profile> --logstore <目标logstore>
```

把你们的真实映射填进 [logstore-map.template.md](references/logstore-map.template.md)，复制为 `logstore-map.md` 后使用。

## 决策流程骨架

```
用户查什么日志?
├── 环境先定：用户说生产/线上 → <生产 profile>；说测试/SIT/UAT/dev → <对应非生产 profile>
│   没说 → 默认生产；但出现测试数据迹象或无法判断时先问，别默认查生产
├── 业务场景 → logstore：查 logstore-map 的「场景 → profile/logstore」表
│   └── 表里没有 → slsb logstores --profile <env>-<层> 列候选，确认后补表
├── 关键词：从场景条目取已验证 token；没有就按裸 token 规则拼（见 query-syntax.md）
└── 仍不确定 → 先宽窗宽词探活，再逐步收窄
```

**探活某 logstore 在窗口内有没有数据**：用 `slsb query "*" --profile <p> --logstore <l> --from ... --to ...` 看返回的 `count`（`0` = 该窗无数据）。**别用 `count(1)` 聚合的 `count` / rowCount 当存在性判据**——聚合恒返回 1 行，即使行内 `cnt=0`。**也别拿 logstore 名 / profile 名当 query**——它们不是日志 token。

## 核心原则（跨场景通用）

1. **存在 ≠ 有数据**：logstore 存在、profile healthy，都不代表任意 query 能命中。`slsb doctor` 只验证配置/端点/logstore 可访问。
2. **保留期限制**：日志有保留期，把 `--from` 拉得再早也看不到已滚出保留期的日志；空命中先确认时间窗是否早于保留期。
3. **先宽后窄**：单号/主键本身就是好的宽词；不确定第二 token 时先单查主键。
4. **空命中别原样重试**：SLS 空命中不是缓存问题。先按 query-syntax 自检，再换词/换窗/换层。
5. **命中 ≠ 相关**：多词 query 是 AND 匹配，各 token 可能在不同字段凑出"命中"。命中后看原文确认是不是目标。

## 查询策略：trace_id + log_id

详见 [trace-strategy.md](references/trace-strategy.md)。要点：trace_id 看链路纵深，log_id 看节点横向牵连；先按业务号宽查，再从命中行里抽出两个 ID 分别收窄。**ID 形态按命中行原文精确查**（大小写、连字符、前后缀都不能改），不同 logstore / 数据源的形态可能不同。

## 扩展本 playbook

基础版不覆盖你们的真实环境。按 [extending.md](references/extending.md) 做三件事：

1. **填映射**：`logstore-map.template.md` → `logstore-map.md`，填 project、profile、logstore 和场景→目标对照。
2. **加场景**：把你们的高频排查场景写成决策树条目，配已验证关键词模板。
3. **沉淀坑**：遇到新的 SLS 报错或假阳性，补进 `query-syntax.md`，附一条可复现证据。

改完跑 [trigger-cases.md](references/trigger-cases.md) 的边界用例回归。接口契约见 [interface.yaml](agents/interface.yaml)。

## 输出与错误码速查

- `--format auto`：TTY 出表格，管道出 JSON（agent 场景默认拿 JSON）。
- 截断 warning 走 **stderr**，stdout 始终可解析；需要全文用 `--no-truncate`。
- `count` 是页内行数不是命中总数；summary 最多前 5 条预览；判断"有没有数据"看 `| select count(1) as cnt` 的行内 `cnt`，或 `*` 浏览的 `count`。
- 退出码：`0` 成功 / `1` 错误（含 doctor 检查失败）/ `2` 用法或配置 / `3` SLS API 错误 / `4` 连接错误 / `130` 中断。

## Related

- [query-syntax.md](references/query-syntax.md) — SLS 查询语法坑、报错速查、参数规则（通用）。
- [logstore-map.template.md](references/logstore-map.template.md) — 填自己环境的映射模板。
- [trace-strategy.md](references/trace-strategy.md) — trace_id / log_id 组合排查策略。
- [trigger-cases.md](references/trigger-cases.md) — 路由边界用例模板，改触发词后回归用。
- [extending.md](references/extending.md) — 如何把基础版适配到自己的环境（**先读这个**）。
- [interface.yaml](agents/interface.yaml) — 机器可读接口契约。
- `slsb` CLI（`D:\workspace\tools\slsBuddy`，`npm link` 后全局可用）— 本 skill 是它的路由层。
