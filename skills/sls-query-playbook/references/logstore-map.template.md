# logstore 映射表（模板）

> 复制本文件为 `logstore-map.md`，把占位符换成你们环境的真实值。
> 这张表是路由层的核心资产：**场景 → profile / logstore** 的对照，查日志时先查这里。
> 填完在 SKILL.md 的 Related 和决策树里把链接指向 `logstore-map.md`。

## 环境与 project

**环境由 project 决定，不由 logstore 名决定。** 同名 logstore 可以出现在多个 project，数据不互通。

| 环境 | Project ID | 说明 |
|---|---|---|
| 生产 | `<project-id-prod>` | 例：含 `pro-*` 业务日志与网关 / 系统日志 |
| 非生产 | `<project-id-nonprod>` | 例：含 `sit-*` / `uat-*` / `dev-*` 多套 |

填表注意：

- 两个 project 可能共用同一 AK，但 endpoint 可能不同，记在 profile 里。
- 同名 logstore 在两个 project 都存在时，**数据不互通**，别按名字判环境。
- logstore 数量随新建 / 删除变化，**别把固定数量写进判断逻辑**。

## Profile → logstore 映射

生产：

| Profile | 默认 logstore | 用途 / 备注 |
|---|---|---|
| `<pro-web>` | `<pro-app-main>` | 业务主库日志（首选） |
| `<pro-service>` | `<pro-app-service>` | 服务 / 回调层 |
| `<pro-ingress>` | `<nginx-ingress>` | 入口网关访问日志 |

非生产 profile 命名建议 `<env>-<层>`，logstore 按前缀替换。逐环境实测，**别按对称猜**：

| 层级 | `<env1>` | `<env2>` | `<env3>` |
|---|---|---|---|
| 业务主库 | ✅ | ✅ | ✅ |
| service | ✅ | ✅ | ✅ |
| ingress | ✅ | ❌ | ✅ |

缺的层级不要硬查，会 `LogStoreNotExist`。

## 存在 ≠ 有数据（实测记录区）

> 记录哪些 logstore 存在但某时间窗内 0 行，避免反复空转。
> 每次复核更新"最近复核"日期，别拿旧快照当现状。

| logstore | 窗口 | 现象 | 替代目标 | 最近复核 |
|---|---|---|---|---|
| `<layer-a>` | `<window>` | `*` 浏览 count=0 | `<layer-b>` | `<date>` |
| `<layer-c>` | `<window>` | 0 行 | 业务日志实际在 `<layer-d>` | `<date>` |

判断有没有数据：用 `slsb query "*" --profile <p> --logstore <l> --from ... --to ...` 看返回 `count`。**别用 `count(1)` 聚合的 `count` 判断**（恒 1 行）。

## 场景 → profile / logstore（核心）

> 这是决策树的落地表。**每加一个新场景就加一行**，附已验证关键词。

| 用户问法 / 场景 | 环境判定 | Profile | Logstore | 已验证关键词 | 备注 |
|---|---|---|---|---|---|
| 查业务主库报错 | 生产 / 测试 | `<env>-web` | `<env>-app-main` | `<token1>`, `<token2>` | 中文日志用中文词 |
| 查入口请求 / host / 状态码 | 生产 / 测试 | `<env>-ingress` | `<nginx-ingress>` | `host:`, `status:` | 网关层可能开 key:value |
| 查某 trace 的链路 | 按单号判环境 | `<env>-web` | `<env>-app-main` | `<trace_id>` | 见 trace-strategy.md |
| 单号不确定在哪层 | 先宽查 | `<env>-web` | 多候选 | `<单号>` | 见"单号跨 logstore 定位" |

关键词填写要求：

- 只填**实测命中过**的裸 token，没验证过的标 `⚠️ 未验证`，用前先 `*` 探活。
- 业务话术 ≠ 日志 token，填之前从命中行原文抄。
- 大小写 / 下划线 / 连字符形态按原文，别猜。

## 无专属 profile 的 logstore

有些 logstore 没有专属 profile，用「任意同环境 profile 供端点凭证 + `--logstore` 覆盖」：

```bash
slsb query "keyword" --profile <同环境profile> --logstore <目标logstore>
```

列出候选：`slsb logstores --profile <env>-web`。

## 单号跨 logstore 定位优先级模板

单号不确定在哪层时，按下面顺序查，命中即停：

1. 业务主库 `<env>-app-main`（最常见）
2. 服务层 `<env>-app-service`
3. 入口网关 `<nginx-ingress>`
4. 其他候选层（`slsb logstores` 按名筛）

单号形如 `M<日期><序号>` 时，日期段就是最可能的窗口起点——先 `--from` 那天。查不到别拿泛词兜底，泛词命中定位不到该单。
