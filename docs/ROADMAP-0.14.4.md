# 0.14.4 范围（Lead 定，2026-11-26）

> 本文件是 **0.14.4 的范围事实源**；批次闸门状态见 `docs/BATCH-STATE.json`（P5 / P6）。
> 本文件只列范围与验收判据，不含实现方案 —— 实现由 dev 决定，判据由 QA 独立复核。

## 0. 背景（一句话）

0.14.3 收尾期间做了一次消息机制盘点。结论：**插件内不需要上事件机制**，理由与证据见 `§3 不做的事`。
本版本只做两件**零架构改动**、可直接改善体感的事。

## 1. P5 —— 「会话忙」单独用短的退避上限

### 现状（现取，2026-11-26）

```text
lib/delivery.js:24   backoffMs(attempts) = Math.min(60_000, 1_000 * 2 ** max(0, attempts - 1))
lib/delivery.js:100  nextAttemptAt = Date.now() + backoffMs(row.attempts)
lib/delivery.js:10-14 RETRYABLE = { session/agent-busy, session/conflict, LINE_LEASE_LOST, SQLITE_BUSY }
lib/store.js:455      claim 的 WHERE 含 next_attempt_at <= now   -> 退避期内不会被取到
```

### 问题

`session/agent-busy`（对方会话正忙）和 `session/conflict` / `SQLITE_BUSY` / `LINE_LEASE_LOST`
共用同一条指数退避，最长 60 秒。**「对方只是在忙」与「可能真出问题了」被当成同一件事对待**，
导致一条本可在几秒内送达的消息，最坏要等 60 秒才再试一次。

调小 `pollMs` 治不了它：`next_attempt_at` 门禁在，到点前 claim 取不到。

### 范围

```text
· 只有 session/agent-busy 走独立的上限（建议 5s）；其余可重试错误保持 60s 不变。
· 不得改动 maxAttempts 语义（默认 8）、不得改动 claim 的 next_attempt_at 门禁。
· 不得改动 TTL 过期、幂等、环路防护的既有语义。
```

### 验收判据（必须可复跑，进 npm test 链）

```text
1) 注入 session/agent-busy 一次 -> 断言 nextAttemptAt - now <= 5000ms
2) 注入 session/conflict 一次    -> 断言 nextAttemptAt - now 仍为 60s 量级（回归保护）
3) 反向：不改代码的旧行为必须让 (1) 失败（否则判据没咬住）
```

## 2. P6 —— 空转时降低租约心跳的写库频率

### 现状（现取，2026-11-26）

```text
lib/delivery.js:42   setInterval(..., this.config.pollMs)      // 默认 500ms
lib/delivery.js:70   this.store.heartbeat(...)                 // 每 tick 一次
lib/store.js:314-322 heartbeat = 事务内两条写：
                        UPDATE leases SET expires_at=?, updated_at=?
                        UPDATE lines  SET status='online', last_seen=?
lib/index.js:86      leaseTtlMs 默认 30_000
```

### 问题

租约 TTL 是 30 秒，却每 500 毫秒续一次租约并同步一次在线状态 ——
**约 60 倍冗余**。空闲时（绝大多数时间）都在写 SQLite。

### 范围

```text
· 心跳节奏改为「按租约 TTL 的 1/3」量级（默认 30s -> 10s），其余 tick 只做 claim。
· 不得让租约在实际到期前失效：进程被杀后租约必须在 TTL 内过期（自愈不能被破坏）。
· 不得改动 pollMs 的默认值与其余 tick 行为。
```

### 验收判据（必须可复跑，进 npm test 链）

```text
1) 静置 60s，统计 heartbeat 调用次数 -> 断言 <= 租约TTL/3 的次数上界（默认 <= 6 次）
2) 断言每次心跳后 expires_at - now >= TTL * 0.8（租约不会提前过期）
3) 反向：模拟进程被 kill -> 断言租约在 TTL 内过期、可被其他实例接管
```

## 3. 不做的事（连同理由，避免下次重复讨论）

```text
✗ 插件内自建事件/订阅机制
  理由：宿主给插件的 ctx.sessionController 公开方法全是 unary
        （inspect/list/search/create/prompt/attachment/updateQueue/cancel/fork/rename），
        没有 subscribe / follow / onIdle；session/follow 属于 ctx.remote.session 的 RPC 端点，
        是给远端客户端用的，插件进程内走不到。
        ⇒ 插件拿不到真信号，自建只会造出「假空闲信号」。

✗ 把 pollMs 调到 100ms
  理由：next_attempt_at 门禁在，收益≈0；写库频率反而翻 5 倍。

✗ 插件内改用 PostgreSQL 以获得 LISTEN/NOTIFY
  理由：跨进程选主靠的是租约语义，不是数据库特性；架构代价远超收益。

✗ 跨线投递的事件化
  理由：不属于本线。跨线那 10 秒延迟在 MACS -> 插件这一段，由 lions 团队负责。
```

## 4. 归属说明

| 事项 | 归属 | 理由 |
|---|---|---|
| P5 busy 短退避 | **本线** | 纯 lib/delivery.js 分支调整，零架构改动 |
| P6 心跳降频 | **本线** | 纯 lib/delivery.js + lib/store.js 节奏调整 |
| 「会话空闲即投」 | **DSH 宿主团队** | 需要 sessionController 提供 idle/完成信号，插件侧无解 |
| 跨线投递低延迟 | **lions 团队** | MACS -> 插件这一段，本线无写权限 |

## 5. 与 0.14.3 的关系

```text
0.14.3 尚未收口（BOARD_E2E 残余 flake，见交付说明 §5.31/§5.35/§5.36）。
P5 / P6 在 0.14.3 发布并冻结后再开工；本文件先行登记，避免范围丢失。
```
