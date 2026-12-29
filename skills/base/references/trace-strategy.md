# trace_id + log_id 排查策略

两个 ID 看不同维度，配合用效率最高：

- **trace_id 看链路纵深**：一个请求跨服务、跨层的完整调用链。
- **log_id 看节点横向牵连**：同一处理节点上相关的多条日志。

顺序：先按业务号（单号 / 主键）宽查，从命中行原文里抽出两个 ID，再分别收窄。

## 前置：ID 形态按命中行原文查

不同 logstore / 数据源的 ID 形态可能不同：32 位 hex、带连字符 UUID、带前缀等。**按命中行原文精确查**——删连字符、截前缀、跨形态改都查不到。

同一 logstore 也可能混用多种形态，别假设单一格式。

## 步骤

1. **宽查业务号**：`slsb query "<业务号>" --profile <p> --logstore <l> --from ... --to ...`
2. **读命中行**：`--no-truncate` 取全文，从 message / 结构化字段里找出 `trace_id`、`log_id` 原文。
3. **trace_id 收窄链路**：用裸 token（或该层支持的 `content.trace_id: <原文>` 点号路径）查同一 trace 的完整调用序列。
4. **log_id 收窄节点**：用 log_id 查该节点的相关上下文。
5. **对齐归属**：命中行原文若不含业务号（判定 / 摘要行常见），用同一时刻带业务号的行对齐。

## 常见坑

- 顶层 `trace_id: xxx` 常报 `key (trace_id) is not config as key value config`——先试裸 token；`content.trace_id:` 是否可用按该 logstore 实测。
- 同一 trace 可能同时有 GET / POST 等多种方法，下结论前先区分 method。
- 跨 project 查 trace 必然空——先定环境再查。
- 分页截断时用 `--offset` 翻完再下结论，别只看第一页。
- 计数用 `| select count(1) as cnt` 看行内 `cnt`，别拿外层 `count` 当命中数（见 [query-syntax.md](query-syntax.md)）。
- 同一 trace 命中行很多时，加第二 token 分类，别把整条链路一次性拉回。第二 token 先单查有量再组合。
