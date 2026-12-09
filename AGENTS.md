# AGENTS.md — operation contract for AI assistants

> **Read this before driving or editing dsh-agent-lines.** Agent quickstart: [docs/AI-USAGE.md](docs/AI-USAGE.md)（第一次建团队先读这一页，不要扫源码）。 Human-facing docs live in [README](README.md); design rationale in [PHILOSOPHY](docs/PHILOSOPHY.md); wire format in [PROTOCOL](docs/PROTOCOL.md); known gaps in [KNOWN_ISSUES](docs/KNOWN_ISSUES.md).
> This file is the canonical machine-facing contract. When README prose and this file disagree, **this file wins for operational details** (and the mismatch is a docs bug).

## 0. Project identity

- **What it is**: a DeepSeek Harness (DSH) **community plugin**, not a standalone app, not an official DeepSeek product.
- **What it does**: long-lived role lines (named Sessions) with durable messaging, so a lead agent can run a team across restarts and role handoffs.
- **Compatibility**: DSH `>=0.2.1-rc.5 <0.3.0`; Node `^22.19.0 || >=24.0.0`; local filesystem only (NFS/CIFS/SMB/FUSE refused with `LINE_NETWORK_FILESYSTEM`).

## 1. Runtime and storage (required fields)

| Item | Value |
|---|---|
| Runs inside | the DSH Host process (plugin), not a separate daemon |
| Default DB | `DSH_HOME/agent-lines/lines.db` (`DSH_HOME` defaults to `~/.dsh`); override with config `dbPath` or env `DSH_AGENT_LINES_DB` |
| DB mode | SQLite + WAL; file `0600`, directory `0700` |
| Schema version | **16** (`PRAGMA user_version`); additive migrations only——B2 G12（D1013）+`prio` 列（NULL=NORMAL 不回填） |
| Cross-machine | **not supported** (local lease + local SQLite by design) |
| `messages.prio` | G12（B2 0.15.2 D1013）：急缓三档 `INTERRUPT`\|`PRIORITY`\|`NORMAL`（与平台三档同词表，同源 poller.py:1222，禁自造第四套）；入站未知/缺字段 ⇒ `NORMAL` 兜底；`NULL=NORMAL` 不回填（additive 迁移 15→16）；排序仅在 `priority.enabled=true`（默认关）时参与 claim 双键，未开启时行为与 0.15.1 一致 |

## 2. Configuration keys

`createFrom` names the manager line. **Zero-config** means no `lines`/`line`/`sessionId` is provided: the plugin then creates an unbound `manager` line and defaults `allowCreate`/`allowClaim` to `true`.

| Key | Type | Default | Notes |
|---|---|---|---|
| `createFrom` | label | first configured line, else `manager` | **Only this line may call `line_create`** |
| `lines[]` | array | zero-config single `manager` | `{label, sessionId}`; labels unique, sessionIds unique |
| `allowCreate` | boolean | `true` only in zero-config, else `false` | Enables `line_create` for the manager |
| `allowClaim` | boolean | `true` only in zero-config, else `false` | Enables `line_claim_manager` |
| `bootstrapOnCreate` | boolean | `true` | Queue an onboarding message so a new Session is non-blank and visible in the DSH sidebar; `false` is a deployment-level opt-out (lines stay blank/hidden). Per-call `bootstrap:false` is ignored since 0.11.0-28 |
| `allowSelfSend` | boolean | `false` | Allow sending to your own line |
| `ackTimeoutMs` | int ms | `600000` (min 60000) | **Report-only**: flags overdue `delivered`, never auto-retries |
| `tokenSampleMs` | int ms | `60000` (min 5000) | Samples cumulative session `decodeTokens` into the events table (line_events, action token_sample); unchanged values are skipped; token trend is an estimate, not billing (0.10.0+) |
| `tokenRetentionDays` | int | `30` (min 1, max 365) | Token samples older than this are pruned hourly (keeps line_events bounded) |
| `teamRoot` | path or null | `null` (off) | Optional team workspace **parent** or team dir. When it is a parent, `line_init_team({teamName})` creates `<teamRoot>/<teamName>` and `line_status`/board resolve the newest child team; when unset, `line_init_team({teamName})` falls back to the manager Session cwd. Read-only role cards; no DB migration |
| `dbPath` | path | see §1 | Must be a local filesystem |
| `pollMs` | int ms | `500` | Delivery loop tick |
| `leaseTtlMs` | int ms | `30000` | Owner lease heartbeat |
| `claimBatch` | int | `20` | Messages claimed per tick |
| `priority.enabled` | boolean | `false` (G12 D1013) | `true` 开启 claim 双键排序（prio 档降序+created_at 升序）+配额降级+超龄插队；`false` 时与 0.15.1 行为逐字节一致（FIFO 单键，prio 列照存不参与排序） |
| `priority.urgentWindowMs` | int ms | `60000` (min 1000) | 配额窗口；窗口内 rank=0 急件取件数上限 = `max(4, floor(claimBatch × urgentMaxRatio))`，超限降级 rank1 并记 `urgent_throttled` 事件 |
| `priority.urgentMaxRatio` | ratio | `0.2` (min 0.05, max 0.9) | 上界 0.9 保证 NORMAL 席位（P1：Q<B）；配额把急件自身的无界积压挡在档外，不转嫁低档 |
| `priority.starvationMs` | int ms | `1800000` (min 1000) | 超龄 NORMAL 插队阈值（至多一次，幂等标记 `starvation_jump` 事件）；默认对齐既有 defer 阈值口径（30min） |
| `claimTimeoutMs` | int ms | `30000` | Stale `claimed` requeued after this |
| `deliveryTimeoutMs` | int ms | `30000` | DSH prompt acceptance timeout |
| `maxAttempts` | int | `8` | After that a message becomes `failed` |
| `maxMessageBytes` | int | `65536` | Oversize rejected with `LINE_MESSAGE_TOO_LARGE` |
| `dedupeWindowMs` | int ms | `5000` | Same-body sends collapse unless `forceDistinct`; env `DSH_AGENT_LINES_DEDUPE_WINDOW_MS` overrides when config omits it |
| `maxReplyDepth` | int | `8` | `replyTo` chain limit (`LINE_REPLY_DEPTH_EXCEEDED`) |
| `maxLines` | int | `16` | Deployment-level cap, **not** per-line/per-task |
| `childPreset` | string | `standard` | DSH agent preset for created lines |
| `transport` | string | `sqlite` | `sqlite` or `memory` (in-memory SQLite; proves the transport seam and keeps tests instant) |

## 3. Tool contracts (29 tools)

Manager-only unless noted. "Delivered" = peer messages addressed to the calling line.

| Tool | Caller | Key parameters | Effect |
|---|---|---|---|
| `line_create` | manager | `label` or `lines[]` (`{label,role?,title?}` batch), `replace?`, `force?`, `migrate?(queued|none)`, `bootstrap?`, `agentPreset?`, `workspace?`, `cwd?` | Creates a new Session and registers the line; onboarding is always queued unless config `bootstrapOnCreate:false`; result carries `visibleInSidebar` (waits for `blank=false`); reusing a label returns `created:false`; batch form returns `{created,skipped,failed,counts}` |
| `line_send` | anyone | `to`, `text`, `prio?(INTERRUPT|PRIORITY|NORMAL；G12 默认 NORMAL)`, `kind?(info|request|task|alert)`, `replyTo?`, `noReply?`, `taskRef?`, `parentTaskRef?`, `subteamPolicy?(auto|ask|never)`, `maxMembers?` | Durable enqueue; `task` from non-manager needs manager approval. **0.14.4 起恒返回 `delivery` + `targetLeaseLive` + `targetLive`**；目标不存在/已退役/休眠 -> `delivery:"refused"` + `reason`（不再抛 LINE_NOT_FOUND，调用方勿只靠 try/catch） |
| `line_inbox` | anyone | `limit?`, `includeAcked?` | Read **delivered** messages, does not mark read |
| `line_ack` | anyone | `messageId` | Marks delivered → acked |
| `line_status` | anyone | — | Binding/manager/line health (§5) |
| `line_list` | anyone | — | Lines, online status, unread, activity |
| `line_messages` | anyone (own line); manager (any) | `line?`, `states?[]`, `since?`, `limit?` | Query by state incl. `failed`/`expired` + `counts.byState` |
| `line_trace` | manager or involved line | `messageId` | Lifecycle timeline from `message_events` |
| `line_redeliver` | manager | `messageId`, `to?`, `resetAttempts?` | Only `failed`/`expired`; requeue + audit event |
| `line_purge` | manager | `before` (required), `states?`, `dryRun?` (default true) | Delete terminal messages; writes `purged` events |
| `line_handoff` | manager | `line`, `format?(md|json)`, `limit?`, `sections?`(`current/todos/conventions/pitfalls`), `extra?` | Structured handoff snapshot; optional business sections/extra are appended (max 2000/section, 8000 extra) |
| `line_retire` | manager | `line`, `reason?` | Soft retire; keeps Session/history (terminal) |
| `line_set_role` | manager | `line`, `role` | Update a line's short role text (persisted; used by org view/role cards) |
| `line_init_team` | manager | `overwrite?`, `teamRoot?`, `teamName?` | Initialize/merge team workspace files: `TEAM.md`, `charters/manager.md`, `charters/<line>.md`, `decisions/README.md`, `registry.json` (idempotent; teamRoot optional — falls back to the manager Session cwd when neither the arg nor config sets it) |
| `line_hibernate` | manager | `line`, `reason?` | Park an idle line: stop delivery, release the lease, keep Session/history; inbound delivery and outbound sends return `LINE_HIBERNATING` |
| `line_wake` | manager | `line`, `reason?` | Wake a hibernating line: re-acquire the lease, resume delivery, same Session; retired lines cannot be woken | **0.16.0 起**：未醒着时返回 `action:'needsRecovery'` + `needsRecovery:true`（兼容位 `deprecatedAction:'needsRestart'` 一版）；`reasonCode` 四码 `session-unbound` / `session-gone` / `session-out-of-process` / `lease-missing`（兼容位 `legacyReasonCode` 一版）。
| `line_restart` | manager | `line`, `reason?` | Rebuild a line whose Session is gone or whose lease is not held: creates a NEW Session for the same label, re-acquires the lease, restarts delivery, carries queued messages over; already awake -> `action:"none"` (`already:true`); wake = same Session, restart = new Session, old Session kept |
| `line_recover` | manager | `line`, `allowRestart?`（默认 false）, `reason?` | One-call recovery ladder: awake -> `none`; hibernating -> `resumed`; this Session on disk -> `rebound` (context preserved); previous Session on disk -> `rebound`; only rebuild left -> `restarted` when `allowRestart:true`, otherwise `action:'none'` + `blocked:'restart-not-allowed'` (**does not throw**). Returns `contextPreserved` / `needsHandoff` / `workspace{attached,workspaceId}` / `reasonCode` / `previousSessionIds`. **两步用法**：先 `line_recover({line})` 看 `blocked`/`needsHandoff`，确认可丢上下文再 `line_recover({line, allowRestart:true})` |

> **`line_restart` 三个坑（0.15.3 小说反馈）**：① **新 Session 无上下文**——对团队而言等于换了个「小白」，旧 Session 的对话记忆不会跟过来（对用户要先说清）；② **不继承 workspace**——新 Session 没有 cwd 绑定，看板/工作区会显示「未分组」，需重新 `line_create` 时带的 `workspace`/`cwd` 或手动补；③ **必须补交接**——重启后先发一条交接消息（目标/当前进度/未完成项/关键文件路径），否则对方从零猜。**能绑回就不要重启**：旧 Session 还活着时优先 `line_rebind(line, oldSessionId)`（上下文保留）。
| `line_rebind` | manager | `line`, `sessionId`（**可传该线的 oldSessionId**）, `migrate?`, `force?` | Point label at another Session. **典型用例：Session 断了但没销毁时，用 oldSessionId 绑回原 Session —— 上下文（turns/tokens/记忆）保留**；优先于 `line_restart`，见 PROTOCOL「needsRestart ≠ 只能 restart」 |
| `line_rename` | manager | `line`, `title?` | Sidebar title |
| `line_move_workspace` | manager | `line`, `workspace` | Attach only when Session cwd == workspace path |
| `line_claim_manager` | any root | `confirm:"bind-manager"` | Binds this root Session as manager (needs `allowClaim`); old manager Session is tagged retired when possible |
| `line_handover_manager` | manager | `sessionId?`, `create?`, `reason?`, `confirm:"handover-manager"` | Hands the manager role to a live root Session; create:true creates a new root automatically; tags the old manager Session retired when possible |
| `line_manager_ack` | manager | `messageId`, `decision?(approve|reject)` | Approve/reject pending `task` messages |
| `line_observe` | manager | `line?`, `since?`, `limit?` | Read-only cross-line feed |
| `line_communications` | manager | filters | Read-only communication board |
| `line_metrics` | manager | `days?` | Read-only data board: messages (+ `messages.ackOverdue`) and token trend — top-level `tokens.total/today/window/perDay[]` are **totalTokens** (uncached input + output + cache read/write), plus `outputTotal/todayOutput/windowOutput/perDayOutput`, `inputTokens/cacheReadTokens/cacheWriteTokens`, `perMessage/samples/sampleIntervalMs/windowDays/timezoneOffsetMinutes/basis`; per line `tokens.byLine[].decodeTokens(output)/outputTokens/inputTokens/cacheReadTokens/cacheWriteTokens/totalTokens/today/todayOutput/window/windowOutput/ratePerMinute/samples` |
| `line_team_board` | manager | `byTaskRef?` | Read-only DSH official Agent Teams plugin (built into DSH) board + host snapshot; tasks carry `parentTaskRef` + deprecated `parentTaskId` alias; `byTaskRef` filters tasks by parentTaskRef |
| `line_department_board` | manager | `line`, `byTaskRef?` | Lazily read one line's official team/tasks; same parentTaskRef/parentTaskId alias and `byTaskRef` filter |

## 4. Hard constraints (MUST / MUST NOT)

- **MUST** be the configured manager line to call `line_create`; **MUST NOT** enable `allowCreate` on worker profiles.
- **MUST NOT** open a line's Session in another DSH process while the line process serves it (DSH rejects with `session/writer-held`; the message eventually fails).
- **MUST NOT** delete a line's Session: delivery then fails permanently (`session/not-found`); use `line_retire`.
- **MUST NOT** auto-retry a delivered message to "fix" a missing ack: it breaks invariant I2 (at-most-once effect). Use `line_ack` or an explicit `line_redeliver`.
- **MUST NOT** write to the DSH official Agent Teams plugin (built into DSH) board: the integration is read-only (non-goal).
- **MUST** keep the invariants I1–I7 in [PHILOSOPHY](docs/PHILOSOPHY.md); breaking one is a bug.

## 5. `line_status` fields

| Field | Meaning |
|---|---|
| `current` | `{sessionId, bound, line, role, title, lifecycle}` for the calling Session |
| `manager` | `{label, sessionId, live, persisted, lease}`; `live` = Session materialized in this process, `persisted` = Session file exists on disk |
| `lines[]` | `label, role, title, lifecycle(active|hibernating|retired), generation, oldSessionId, pending, lastActivityAt, sessionId, createdBy, lease, live, materialized, activity` |
| `last_seen` / `lastActivityAt` | `last_seen` = step 边界（acquire/heartbeat/release 写，只证明进程活着）；`lastActivityAt` = 消息层最后活动；两者不可互推。完整口径见 `docs/PROTOCOL.md` 的「时间字段口径（0.14.4+，P3-D）」节 |
| `allowClaim` / `bootstrapOnCreate` | effective config |
| `repair` | human-readable next step (e.g. bind the manager, or recreate a missing Session) |

`materialized` = the Session object exists in this process; `live` = it is currently running. `inactive` is **not** offline.

Lifecycle three states (0.10.0+): `active` (delivering), `hibernating` (parked: no inbound delivery and outbound sends rejected, lease released, Session/history kept, explicit `line_wake` required), `retired` (terminal soft delete; cannot be woken). `inactive` is an activity flag, not a lifecycle.

## 5b. Capabilities and degradation

`line_status.capabilities` reports what the running DSH profile exposes: `session.create`, `session.prompt`, `session.rename`, `session.isLive`, `session.persistence`, `workspace.resolveByPath`, `workspace.attach`. `true` = observed, `false` = unavailable, `null` = indirect/unknown. Missing `session.create` -> `LINE_CAPABILITY_MISSING` (clear error, not a crash); missing workspace registry AND an explicit `workspace` argument -> `line_create` falls back to cwd and returns `workspaceFallback: 'registry-unavailable'` (without an explicit workspace request, cwd is used silently).

## 6. Versioning and gates (before any release)

```bash
npm test             # unit tests + docs consistency 22 + bento 15 + business smoke 9 + board smoke 8 + board scripts 30 + views smoke 45
npm run test:board-e2e -- --require-chrome  # release gate: headless board render; missing Chrome fails (exit 2)
```

- Gate scripts are argument fail-closed (0.14.2): unknown flag / malformed value / `--file` pointing at a nonexistent file → exit **3** (and no PASS line is printed); `--help` → exit **0** and prints usage only (no checks run); exit **2** stays reserved for "the default target file cannot be read".
- Breaking = envelope fields, state-machine semantics, error-code meaning, invariants → CHANGELOG "breaking" section + minor bump.
- Release execution belongs to **github-maintenance-line**; this line ships candidate package + execution sheet only (never push/tag/Release/npm publish).

## 7. Where to change what

| Change | File(s) |
|---|---|
| Store/SQLite/events | `lib/store.js` |
| Tools (model-facing) | `lib/tools.js` |
| Plugin wiring/config | `lib/index.js` |
| Envelope/state machine/error codes | `lib/protocol.js` + `docs/PROTOCOL.md` |
| Delivery loop | `lib/delivery.js` |
| CLI | `bin/dsh-agent-lines.js` |
| Gates | `scripts/check-docs-consistency.mjs`, `scripts/check-bento-alignment.mjs`, `scripts/business-smoke.mjs` |
| Protocol schema | `schema/envelope.v0_4.json`, `schema/message.v0_4.json` |
| Conformance cases | `conformance/cases/*.json` + `conformance/README.md` |
| Human docs | `README.md` (+ `.en.md`), `docs/*.md` (+ `.en.md`), `docs/*.html` |

## 8. Common AI mistakes to avoid

1. Assuming a worker line can create more lines → needs `allowCreate` and must be `createFrom`.
2. Assuming `inactive` means offline → it only means no turn is running.
3. Assuming failed messages are lost → `line_messages({states:["failed"]})` + `line_redeliver`.
4. Assuming a missing ack should be retried automatically → never; report and decide.
5. Assuming the official task board can be written to → read-only fusion.
6. Assuming cross-machine/multi-active → local only.
7. Assuming a line display name stays in sync with its label/charter → DSH sidebar titles can be renamed externally; verify with `line_list` and fix via `line_rename` (see README naming convention).
