# 协议（v0.4）

[English](PROTOCOL.en.md) | 中文

## 地址

- Agent：^[a-z0-9][a-z0-9._-]{0,95}$
- Line：^[a-z0-9][a-z0-9._-]{0,63}$
- 规范线 ID：<agentId>#<line>
- 裸目标（只写 line）使用发送方的 agentId。

## 信封

    {
      "protocolVersion": "0.4",
      "id": "msg_...",
      "idempotencyKey": "caller:retry-1",
      "from": { "agentId": "agent-demo", "line": "frontend", "sessionId": "session-..." },
      "to":   { "agentId": "agent-demo", "line": "backend" },
      "body": { "text": "..." },
      "createdAt": 1793757000000,
      "expiresAt": null,
      "replyTo": null,
      "rootMessageId": "msg_...",
      "hop": 1,
      "noReply": false,
      "kind": "info",
      "ccManager": false
    }

## 行 ↔ 信封映射

存储侧 `messages` 表行到 wire 信封的规范映射是实现的一部分：`lib/protocol.js` 的 `toEnvelope(row)`（第二实现可据此对齐；字段语义见 `schema/message.v0_4.json`）。

## 版本协商

- 信封携带 `protocolVersion`（`major.minor`）；0.9.0 起为 `0.4`。
- 旧消息没有该字段：按 `0.3` 处理（兼容）。
- 接收方 `major` 不同 -> 拒绝并返回 `LINE_PROTOCOL_MISMATCH`；`minor` 更高 -> 忽略未知字段继续处理。
- 本实现内部：`major` 不兼容的消息不投递，落 `failed` + `last_error=LINE_PROTOCOL_MISMATCH`，可在 `line_messages` 查到并 `line_redeliver` / `line_purge` 处置。

## 状态机

    queued ──claim──> claimed ──prompt accepted──> delivered ──line_ack──> acked
      │                 │                              │
      │                 └──claim timeout──> queued     └──TTL──> expired
      └──retry exhausted──> failed

- queued：已持久化，尚未被领取。
- claimed：被某个 owner 进程领取；超过 claimTimeoutMs 未完成会重新入队。
- delivered：ctx.sessionController.prompt 已把消息接进目标 Session 收件箱。
- acked：目标显式调用 line_ack。
- failed：重试预算耗尽，或遇到永久错误（session/not-found）。
- expired：投递前 TTL 已过。

## 投递语义

**至少一次；在 DSH Session 日志里通过 requestId 实现有效一次。**

### 取件顺序（G12，0.15.2）

**非急件保持 FIFO；急件/超龄件可越序（需启用）。**

急缓档位取自信封 `prio` 字段（INTERRUPT|PRIORITY|NORMAL，与平台三档同词表；未知或缺失按 NORMAL），落库为 `messages.prio` 列（additive，旧行 NULL 等价 NORMAL，不回填）。契约面见 `schema/message.v0_4.json` 的 `prio` 属性与 `AGENTS.md` §1 的映射行。 `priority.enabled=false`（默认）时取件严格按 `created_at` 单键，行为与 0.15.1 一致；显式开启后 claim 双键排序（prio 档 INTERRUPT|PRIORITY|NORMAL 降序 + created_at 升序），配额超限的急件降级与普通件同级混排，超龄普通件至多插队一次。状态机、at-least-once、重试/退避、dedupe、TTL 均不受排序影响。

消息 id 作为 SessionPromptRequest.requestId 传入。相同 requestId 重试时，DSH 返回原来的接受结果，所以“prompt accepted”和“mark delivered”之间崩溃不会在 Session 日志里产生重复消息。队列仍可能显示 queued 并重试，这是预期行为。

这不是分布式 exactly-once：幂等权威是 DSH Session 日志，不是 SQLite 队列。

## 租约

- 一条线同时最多一个 live owner 实例。
- acquire 设置 expires_at = now + leaseTtlMs；第二个实例会得到 LINE_LEASE_HELD。
- owner 每次 poll 都心跳；租约超过 TTL 过期。
- 优雅退出时释放租约。
- 崩溃的 owner 租约过期后，新进程可以 acquire。

## 状态与 claim

line_status 是全局只读工具。它用 sessionPersistence.stat 检查管理 Session，但不会恢复它；返回当前绑定、manager live/persisted、线列表和修复命令。

根 Session 可以通过 line_claim_manager（全局工具，allowClaim: true，confirm: "bind-manager"）或 CLI 发起 claim。两者都会写入 claim_requests：

    line_claim_manager / CLI -> claim_requests(pending)
    plugin poll -> 校验 root/live/not-bound
      -> 停旧 manager loop，释放租约
      -> 更新 lines.session_id，获取新租约
      -> manager_bindings upsert
      -> 启动 loop，绑定 tools/prompt
      -> claim_requests(claimed|rejected)

line_claim_manager 不自动执行：需要用户明确请求，且 worker 已绑定或非根 Session 会被拒绝。

manager_bindings 是管理 Session 跨重启的持久事实源；profile 配置是 fallback。

## 建线

只有配置的 manager 线（createFrom）且 allowCreate: true 才能调用 line_create。

    line_create(label, role?, workspace?, cwd?, agentPreset?)
      -> label 已存在? 返回 { line, sessionId, role, created: false }
      -> countLines(agent) >= maxLines? LINE_LIMIT
      -> sessionController.create({ sessionId: session-<uuid>, workspaceId? | cwd, agentPreset })
      -> store.acquire + 启动 DeliveryLoop + 绑定 prompt
      -> 返回 { line, sessionId, role, cwd, created: true }

新线是同一 DSH 进程里的普通 DSH Session；不创建 OS 进程、profile、端口或 handover。记录 created_by，管理线启动时可恢复。

line_create 通过 workspaceRegistry.resolveByPath(managerCwd) 解析管理线工作区。找到时传 workspaceId（不传 cwd），让 sessionController.create 调 workspace.attachSession。可选 workspace 指定已有工作区 path/id；workspace 与 cwd 互斥。没有工作区时回退 cwd，线保持未分组。

line_move_workspace({ line, workspace }) 把已有线 Session 挂到已有工作区。DSH 的 attachSession 要求 Session 存储的 cwd 与工作区 path 完全一致；不同目录会 WORKSPACE_ATTACH_FAILED，不会迁移 Session。如果 Session 创建成功但注册失败，错误里带 detail.sessionId，Session 不会自动删除。

## 时间字段口径（0.14.4+，P3-D）

三个「时间」字段经常被误当成一件事，这里钉死：

- `lines.last_seen`（库字段）= **step 边界**：只在 acquire / heartbeat / release 时写，表示「这条线的进程最后一次证明自己活着」；它**不代表收到过消息**，也不带消息内容。
- `line_status` 返回的 `lastActivityAt` = **消息层最后活动**：最近一条消息的接收/投递时间；它**不代表进程此刻活着**（Session 可能已经不在本进程）。
- `line_status` 返回的 `health` / `stalledForMs` = **当前停摆判定**（阈值 `stalledThresholdMs`，判定顺序见 HEALTH 冻结件）；`stalledForMs` 是「已停摆多久」，不是时间戳。

0.14.4 **不提供**「当前 turn 已持续多久」字段（P2-B 属 0.14.5）：因此无法区分「正在思考」与「已卡死」，只能靠 `health` + `stalledForMs` + `leaseLive` 组合判断，不得用 `last_seen` 反推。

**0.15.1 起（P2-B 落地）**：`line_messages` 输出 `turn` 派生块（只读，零迁移）——`inFlight`（claimed 条数）、`oldestClaimAgeMs`（最老认领距现在多久；无在途认领时为 `null`，不是 0）、`turnState` 四态：

- `idle` = 无在途认领；`thinking` = 最老认领 < 阈值；`stuck` = ≥ 阈值（只说明「超过阈值没动」，不诊断原因）。
- `unknown` = **显式不可判**：claimed 行的 `claimed_at` 全 NULL（事件源断裂）或查询失败时落 unknown，**不许猜成 idle**。
- 卡死阈值：env `DSH_LINE_TURN_STUCK_MS`，**默认 120000**（毫秒）；覆盖方式 = 设该 env，或 config `turnStuckThresholdMs`。

## 线生命周期（0.3.6 起，0.10.0 增休眠）

    line_retire({ line, reason? })
    line_hibernate({ line, reason? })
    line_wake({ line, reason? })
    line_restart({ line, reason? })          # 0.14.4+：Session 丢失/租约不在本实例时重建新 Session（wake=同 Session，restart=新 Session，旧 Session 保留）
    line_rebind({ line, sessionId, migrate?: "queued" | "none", reason? })
    line_create({ label, replace: true, force?, migrate?, title?, reason? })
    line_observe({ line?, since?, limit? })
    line_handoff({ line, format?: "md" | "json", limit?: number })
    line_rename({ line, title })

- retired：line_send 返回 `delivery:'refused'` + `reason:'retired'`（库层 `store.send` 仍抛 LINE_RETIRED）；Session 和消息历史保留；不可唤醒。
- hibernating（0.10.0+）：入站投递停止，出站发送返回 `delivery:'refused'` + `reason:'hibernating'`（库层 `store.send` 仍抛 LINE_HIBERNATING）；lease 释放；Session 与历史保留；仅 manager 可 `line_wake` 恢复（retired 不可唤醒）。
- 目标不存在（0.14.4 契约变更）：line_send **不再抛 LINE_NOT_FOUND**，改为 `delivery:'refused'` + `reason:'not-found'`（`id`/`state` 为 null，不落行）；LINE_NOT_FOUND 仍由库层 `store.send`（发送方线未注册）与其它工具（line_retire / line_hibernate / line_wake / line_rebind / line_rename / line_set_role / line_create replace 等）抛出。
- 投递三态（0.14.4）：line_send 恒返回 `delivery`（`pending` / `deferred` / `refused`）、`targetLeaseLive`（本实例对该目标线持有效租约，谓词-2）、`targetLive`（目标 Session 在本进程，仅供调用方对照，不参与 delivery）。`deferred` 带 `reason:'not-running'`；`refused` 带 `reason`（`not-found` / `retired` / `hibernating`）且不落行；`pending` 与 `deferred` 照旧入队 `state:'queued'`（入队语义不变）。
- rebind：原子切换 lines.session_id，generation+1；旧 Session 不删除。
- **`line_recover`（0.16.0 ①）**：一键恢复阶梯 `none|resumed|rebound|restarted`；未授权重启返回 `action:'none'` + `blocked:'restart-not-allowed'`（**不抛错**）；`allowRestart` 默认 false，两步用法见 AGENTS。
- **`GET /api/status`（0.16.0 C）**：只读状态快照（`schemaVersion`/`readOnly`/`counts`/`lines[]`/`unavailable[]`）；`?line=` 单线、未知线 404、非 GET 405（body `{error:'method-not-allowed'}`）、计算超时 503；进程内面与 cwd/workspaceId 一律 `null` + `reason`。
- **reasonCode 四码（0.16.0）**：`session-unbound`（行未绑 Session）/ `session-gone`（进程与持久层都没有，只能重建）/ `session-out-of-process`（持久层有、本进程无，**可绑回且上下文保留**）/ `lease-missing`（Session 可用但本实例无有效租约，**不要抢租约**，会 `LINE_LEASE_HELD`）。判定优先级 unbound > gone > out-of-process > lease-missing；旧码经 `legacyReasonCode` 回填一版。
- **needsRestart ≠ 只能 restart（0.15.3）**：`line_wake` 报 `needsRestart`（或 `line_status` 每行 `recoverable:true`）时，**先试** `line_rebind(line, oldSessionId)`——旧 Session 还活着就把标签绑回去，上下文（turns/tokens/记忆）保留；只有旧 Session 真没了才 `line_restart`（新 Session 无上下文、不继承 workspace、需补交接）。`line_wake` 返回值里的 `hint` 会给这条提示。
- migrate=queued：queued/claimed 迁移到新 Session；delivered/acked 不重投。
- migrate=none：backlog 非空时返回 LINE_BACKLOG_NOT_EMPTY。
- replace：同 label 创建新 Session 并 rebind；active 线需 force + reason。
- line_events 记录 title/retire/rebind/hibernate/wake 审计；title 持久化，重启保留。
- line_observe 仅管理线、只读跨线 feed；不注入 prompt、不改消息状态。

## 回声与回复深度

- rootMessageId 标识回复链；根消息为 null。
- hop 根消息为 0，回复为 parent.hop + 1。
- maxReplyDepth（默认 8）超过时拒绝：LINE_REPLY_DEPTH_EXCEEDED。
- noReply: true 标记通知；回复会被拒绝：LINE_NO_REPLY。
- 默认禁止自己发自己：LINE_SELF_SEND_FORBIDDEN。
- 不传 key 时，dedupeWindowMs（默认 5 秒）内的相同发送会合并；forceDistinct: true 可跳过。

## 幂等键

- caller:<key>：调用方控制；相同 key 返回已有消息。
- auto:<sha256>：每次发送生成；两条故意相同的消息仍然不同。
- 数据库对 idempotency_key 有 UNIQUE 约束。

## 错误

| 代码 | 含义 |
|---|---|
| LINE_INVALID_CONFIG | 配置缺失/非法 |
| LINE_INVALID_AGENT / LINE_INVALID_LINE | 地址部分非法 |
| LINE_INVALID_TARGET | 目标格式错误 |
| LINE_NOT_FOUND | 目标/发送方线未注册 |
| LINE_LEASE_HELD | 另一个 live 进程持有该线 |
| LINE_LEASE_LOST | 当前进程不再持有该线 |
| LINE_MESSAGE_NOT_FOUND | ack 未知消息 |
| LINE_NOT_DELIVERED | 投递前 ack |
| LINE_MESSAGE_TOO_LARGE | 正文超过 maxMessageBytes |
| LINE_NETWORK_FILESYSTEM | DB 位于 NFS/CIFS/SMB/FUSE |
| LINE_DB_MISSING_READONLY | 以 readOnly 打开时库文件不存在（只读不建库） |
| LINE_NOT_BOUND | 从当前进程不服务的 Session 调用工具 |
| LINE_LIMIT | line_create 会超过 maxLines |
| LINE_CREATE_DISABLED | 该 profile 未启用 allowCreate |
| LINE_CREATE_FORBIDDEN | 调用方不是配置的 createFrom manager |
| LINE_SESSION_BOUND | claim 目标已绑定到另一条线 |
| NOT_MANAGER_LINE / SESSION_NOT_LIVE / NOT_ROOT | claim 拒绝原因（非 LineError，写入 claims 表） |
| LINE_INVALID_ARGUMENT | 工具参数非法，例如 limit |
| LINE_PROTOCOL_MISMATCH | 信封 `protocolVersion` major 与本实现不同；消息不投递，落 failed |
| LINE_HIBERNATING | 目标线处于休眠（0.10.0+）；先 `line_wake` 再发送 |
| LINE_MANAGER_HIBERNATE_UNSUPPORTED | manager 线不可休眠 |
| LINE_MANAGER_RESTART_UNSUPPORTED | manager 线不可重启（换根用 `line_handover_manager` 且 `create:true`；每实例只有一个根） |
| LINE_MANAGER_RECOVER_UNSUPPORTED | manager 线不可用 `line_recover`（换根用 `line_claim_manager` 或 `line_handover_manager`；每实例只有一个根） |

- `LINE_MANAGER_RECOVER_UNSUPPORTED`：manager 线不能用 `line_recover`（沿用 `line_claim_manager`），0.16.0 起。
| LINE_INVALID_LIFECYCLE | 非法 lifecycle 值（只允许 active/hibernating/retired/rebinding） |
| LINE_CAPABILITY_MISSING | 运行 profile 缺少所需的 DSH 能力（见 line_status.capabilities） |
| LINE_CLAIM_DISABLED | allowClaim 为 false |
| LINE_CLAIM_CONFIRM_REQUIRED | confirm 不是 "bind-manager" |
| LINE_NOT_ROOT | 非根 Session 尝试 claim manager |
| LINE_SELF_SEND_FORBIDDEN | 禁止自己发自己 |
| LINE_NO_REPLY | 回复 noReply 消息 |
| LINE_REPLY_DEPTH_EXCEEDED | 回复链超过 maxReplyDepth |
| LINE_REPLY_TARGET_NOT_FOUND | replyTo 指向未知消息 |
| LINE_AGENT_REQUIRED | 工具调用缺少调用方 agent |
| LINE_BACKLOG_NOT_EMPTY | migrate=none 但仍有排队/未确认消息 |
| LINE_CLOSED | 插件正在关闭，拒绝新建线 |
| LINE_DELIVERY_STATE | 消息当前状态不允许该操作 |
| LINE_EMPTY_MESSAGE | 正文为空或只有空白 |
| LINE_INVALID_KIND | kind 不是 info/request/task/alert |
| LINE_MANAGER_HANDOVER_CONFIRM_REQUIRED | confirm 不是 "handover-manager" |
| LINE_MANAGER_REBIND_UNSUPPORTED | manager 线不可 rebind，请用 line_claim_manager |
| LINE_MANAGER_RETIRE_UNSUPPORTED | manager 线不可退役 |
| LINE_NOT_PENDING_APPROVAL | 消息不在待审批状态 |
| LINE_REBIND_BUSY | 该线正在 rebind，稍后重试 |
| LINE_REBINDING | 目标线正在 rebind，暂不可发送 |
| LINE_REPLACE_ACTIVE | replace 活跃线需要 force:true |
| LINE_RETIRED | 线已退役：不可发送 / 休眠 / 唤醒 |
| LINE_SESSION_NOT_FOUND | 目标 Session 不存在（既不 live 也无存档） |
| LINE_TEAM_NAME_REQUIRED | 未提供 teamRoot 或 teamName |
| LINE_TEAM_ROOT_REQUIRED | 未配置 teamRoot 且 manager 无 cwd |
| session/writer-held (DSH) | 另一个 DSH 进程持有目标 Session 的 writer 锁；关闭另一个视图或使用专用 Session |