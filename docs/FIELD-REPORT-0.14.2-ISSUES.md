# 0.14.2 实测问题清单 —— 逐条代码取证与处置（Lead，2026-11-27）

> 来源：novel-studio 多智能体写小说团队真实使用（Windows 11 / DSH Web / 插件 0.14.2 /
> 8 条持久线 / 连续运行 ~30 小时 / 10 批 × 3 章 / message 表 350+ acked）。
> 本文档记录 **Lead 逐条代码取证** 与 **处置结论**；原始清单见用户提供的附件。

## 0. 取证口径（两层独立，勿混）

```text
A 层：用户侧运行时实测 —— 真实环境、真实故障、真实 21.4 小时损失
B 层：Lead 源码取证 —— 逐个断言核到行号，确认机制确实如此

两层独立取得、结论一致 => 判定为真。若只有 A 层无 B 层，是「现象待归因」；
若只有 B 层无 A 层，是「源码推理」（正是 2026-11-26 那条 V2-01 的教训）。
本文 8 条**两层都有**。
```

## 1. 逐条取证

| 编号 | 用户现象（A 层） | Lead 代码取证（B 层） | 判定 |
|---|---|---|---|
| **P1-A** line_wake 假唤醒 | `live=false` 时 wake 返回 `already:true`，状态无变化；唯一起效是 hibernate→wake | `lib/index.js:475`：`if (row.lifecycle !== 'hibernating') return { ..., already: true }` —— **只判 lifecycle（记录态），不判 live（会话是否在跑）** | **真** |
| **P1-B** line_send 静默 queued | 目标 `live=false` 有积压，消息永不被处理，API 仍返回 `queued` | `lib/store.js:345-360` `send()`：只判 `retired`/`hibernating`/`rebinding` 三种 lifecycle，**完全不判 live**；入队后照常返回 | **真** |
| **P2-A** line_list 缺 stalled | 故障态只表现为几个数字，人工要自己算时间差 | `lib/tools.js` `line_list`：输出 `{...line, live, materialized, activity}`，**无 `stalled` / `stalledForMs` / `health`**；`live` 语义 = `agent.ctx.agents.get(session_id) !== undefined` 即「session 在表里」 | **真** |
| **P2-B** 无心跳超时/卡死检测 | 无「当前 turn 已持续多久」字段，无法区分在思考与卡死 | `lib/store.js:32-49` lines 表列：`status/lifecycle/generation/last_seen/...`，**无 `currentTurnStartedAt` / `currentTurnDurationMs` / `heartbeatAt`** | **真** |
| **P3-A** already 语义歧义 | `already:true` 同时表示「本来就 hibernating」与「本来 active 无需唤醒」 | `lib/index.js:461`（hibernate 的 already）与 `:475`（wake 的 already）**用同一个字段名表达两种完全不同的事实** | **真** |
| **P3-B** hibernate→wake 是未文档化的 workaround | 重启投递循环的唯一可靠手段是手动两步 | 工具全集 27 个（现取）：**无 `line_restart`**；`line_wake` 内部亦不走 hibernate 路径 | **真** |
| **P3-C** 不可达表现不一致 | hibernating 抛 `LINE_HIBERNATING`，`live=false` 静默 queued | `lib/store.js:357` 抛 `LINE_HIBERNATING`；而 `live=false` 分支**根本不存在**（见 P1-B）—— 两种「不可达」一个报错一个沉默 | **真** |
| **P3-D** last_seen 语义未文档化 | 无法确定 `last_seen` 是 step 边界还是消息接收 | `lib/store.js:314-320` `heartbeat()` 写 `last_seen` = **step 边界**；`listLines()` 另给 `lastActivityAt`（`:625,633`）= 消息层 MAX。**两个时间语义不同的字段，名字不提示区别** | **真** |

```text
报数：用户报 8 条 ｜ Lead 核实为真 8 条 ｜ 误报 0 条 ｜ 无法核实 0 条
```

## 2. 与既定 8 维自检的关系（说明为什么这批要插队）

```text
v0.4 §13 的 8 维自检里，维度 7「稳定/无冲突/无死循环」判 ⚠️（有缺口）；
而 P1-A 正是「静默停滞 21.4 小时」的直接根因。
=> 这不是两个独立问题，是同一件事在文档侧（判据缺失）与运行侧（缺陷）的两次显形。
=> 若把工单闭环建在这个底座上，等于在已知会静默停滞的能力上叠新功能。
```

## 3. 优先级重排（Lead 裁定）

```text
原 0.14.4 范围 = P5（busy 短退避）+ P6（心跳降频）—— 都是**性能优化**，不造成静默失败。
本清单 P1-A / P1-B = **静默失败**，已造成真实 21.4 小时损失。

裁定：
  0.14.3（进行中，勿插队）= 测试稳定性修正（waitRegion）—— 保持冻结窗口，不加功能
  0.14.4（范围改为）= **本清单 P1-A / P1-B / P2-A / P2-B / P3-A~D**
  0.14.5（顺延）= 原 P5 busy 短退避 + P6 心跳降频

理由：静默失败 > 性能优化。P5/P6 不会让人损失 21 小时，P1-A/P1-B 会。
```

## 4. 最小修复集与验收判据（可机检）

```text
P1-A 改法：lib/index.js:475 判定条件改为
  if (row.lifecycle === 'hibernating') -> 走原 wake 路径
  else if (live === false)            -> 强制重启投递循环（内部 hibernate->wake 路径）
  else                                 -> noop
  返回值改 { line, action: "resumed"|"restarted"|"noop", reason: "hibernating"|"live-false"|"active", sessionId }
  判据 J-W1：对 live=false 且 pending>0 的线调用一次 line_wake -> live 秒级变 true 且 pending 开始下降
  反向（必须咬得住）：改回旧代码 -> J-W1 必须转红

P1-B 改法：store.send() 增判目标 live（或 tools.js line_send 侧）
  返回 { ..., delivered: false, reason: "target-not-running", targetLive: false, hint: "call line_wake first" }
  可选 autoWake 选项（默认 false 保持兼容）
  判据 J-W2：目标 live=false 时 line_send 返回值必须能区分「已入队未投递」与「将正常投递」
  反向：目标 live=true 时不得带 targetLive:false

P2-A 改法：line_list 派生字段 { stalled, stalledForMs, health }
  stalled = live === false && pending > 0
  health  = "ok" | "idle" | "stalled" | "hibernating"
  判据 J-W3：构造 live=false && pending>0 -> stalled===true 且 health==="stalled"

P2-B 改法：lines 表加 current_turn_started_at / heartbeat_at 两列（需迁移）
  判据 J-W4：live=true 且 heartbeatAt 超阈值（10 分钟）且无 step 推进 -> stalled===true

P3-A~D：语义与文档，与 P1 一并改；P3-D 必须在 docs 里写明
  last_seen      = step 边界（heartbeat 写）
  lastActivityAt = 消息层 MAX(created_at)
```

## 5. 不在本批做的

```text
· 不改 messages 表结构（P1-B 只需返回值加字段，不需迁移）
· 不引入事件机制（用户已划范围：插件内不需要事件）
· P2-B 需要表迁移 -> 若迁移风险高，可拆成 0.14.4 只加字段不消费，0.14.5 才用
```