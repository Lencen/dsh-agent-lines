# 反向证据：0.16.0 ④a 地基（line_status 字段 / recoverable 统一）

- 日期：2026-12-08（0.16.0 施工期，分支 p9/0.16.0）
- 判据文件：`test/w19-status-fields.test.js`（正向 J-ST-a-1 / J-ST-a-2 / J-ST-b；反向 3 模式）
- 反向开关：`DSH_STATUS_FIELDS_REVERSE=1|2|3`（在内存里变异 `lib/tools.js` 源码后以 data: URL 载入，不改树）

## 三模式与实测红集

| 模式 | 变异 | 目标判据 | 实测红（断言原文） |
|---|---|---|---|
| 1 | `recoverable: persisted` → `recoverable: false` | J-ST-b | `J-ST-b：line_status.recoverable 必须= persisted(=sessionExists)；反向 1 恒 false 即红` |
| 2 | `previousSessionIds` → 只取最后一次 rebind（退回 oldSessionId） | J-ST-a-2 | `J-ST-a：previousSessionIds 必须来自 store 链查询（≤5）` |
| 3 | `cwd` 改为回填调用方路径（不读持久化 header） | J-ST-a-2 | `J-ST-a：cwd 必须读持久化 header；反向 3 回填调用方路径即红` |

## 实测输出（2026-12-08 19:31 施工机）

```
正向：RC=0，ok 1 J-ST-a-1（链 [sess-c, sess-b, sess-a] 最近优先/去重，limit=2 生效）/ ok 2 J-ST-a-2 / ok 3 J-ST-b
反向 1：rc=1，pass 3 / fail 1（J-ST-b）
反向 2：rc=1，pass 3 / fail 1（J-ST-a-2）
反向 3：rc=1，pass 3 / fail 1（J-ST-a-2）
```

## 口径说明

1. 「实测」= 真改源码字符串、真跑判据、真解析 TAP 失败名，不是人工声称。
2. `recoverable` 语义变更属**行为变更（修缺陷）**：旧义「live ∨ 有 rebind 历史」→ 新义「sessionExists（进程内或持久层可解析）」；
   旧义会把「盘上可绑回的 Session」误报成不可恢复（小说事故形态），已在 CHANGELOG 中英「行为变更（修缺陷）」节写明。
3. `previousSessionIds` 由 `line_events` 的 rebind 链派生（去重、最近优先、≤5）；构造靠连续 3 次 `store.rebind`。
4. 施工坑：`line_events` 表**没有 seq 列**（只有 rowid），排序最初写 `seq DESC` 报 `no such column: seq`，改 `rowid DESC` 后正确。

## 引用

- 实现：`lib/store.js`（previousSessionIds）、`lib/tools.js`（line_status 行）、`lib/index.js`（line_wake recoverable）
- 台账：`criteria/mechanism-ledger.json` → `m-status-fields`
