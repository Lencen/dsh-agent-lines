# Protocol (v0.4)

English | [中文](PROTOCOL.md)

## Address

- Agent: `^[a-z0-9][a-z0-9._-]{0,95}$`
- Line: `^[a-z0-9][a-z0-9._-]{0,63}$`
- Canonical line id: `<agentId>#<line>`
- A bare target uses the sender's `agentId`.

## Envelope

```json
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
```

## Row ↔ envelope mapping

The canonical mapping from a stored `messages` row to the wire envelope is part of the implementation: `toEnvelope(row)` in `lib/protocol.js` (second implementations can align on it; field semantics in `schema/message.v0_4.json`).

## Version negotiation

- Every envelope carries `protocolVersion` (`major.minor`); `0.4` since 0.9.0.
- Legacy messages without the field are treated as `0.3` (compatible).
- A receiver with a different `major` rejects with `LINE_PROTOCOL_MISMATCH`; a newer `minor` ignores unknown fields and continues.
- Internally: a message with an incompatible `major` is not delivered; it is marked `failed` with `last_error=LINE_PROTOCOL_MISMATCH`, visible via `line_messages`, and can be handled with `line_redeliver` / `line_purge`.

## State machine

```text
queued ──claim──> claimed ──prompt accepted──> delivered ──line_ack──> acked
  │                 │                              │
  │                 └──claim timeout──> queued     └──TTL──> expired
  └──retry exhausted──> failed
```

- `queued`: durable, not yet claimed.
- `claimed`: one owner process has taken it; a claim older than `claimTimeoutMs` is requeued.
- `delivered`: `ctx.sessionController.prompt` accepted the message into the target Session inbox.
- `acked`: the target called `line_ack`.
- `failed`: retry budget exhausted or a permanent error (`session/not-found`).
- `expired`: TTL passed before delivery.

## Delivery semantics

**At-least-once, effectively-once in the DSH Session log via `requestId`.**

### Claim ordering (G12, 0.15.2)

**Non-urgent messages stay FIFO; urgent/aged messages may jump ahead (when enabled).**

The urgency tier comes from the envelope `prio` field (INTERRUPT|PRIORITY|NORMAL, the same three-tier vocabulary as the platform; unknown or missing falls back to NORMAL) and is stored in the `messages.prio` column (additive; legacy NULL means NORMAL, never backfilled). Contract surface: the `prio` property in `schema/message.v0_4.json` and the mapping row in `AGENTS.md` §1. With `priority.enabled=false` (default) claims are strictly ordered by `created_at` alone, identical to 0.15.1; when explicitly enabled, claim orders by two keys (prio tier INTERRUPT|PRIORITY|NORMAL descending, then `created_at` ascending), quota-exceeded urgent messages degrade to the same tier as normal ones, and an aged normal message may jump the queue at most once. The state machine, at-least-once delivery, retry/backoff, dedupe, and TTL are unaffected by ordering.

The message id is passed as `SessionPromptRequest.requestId`. DSH returns the original acceptance when the same requestId is retried, so a crash between "prompt accepted" and "mark delivered" does not duplicate the Session message. The queue may still show `queued` and retry; that is expected.

This is not a distributed exactly-once guarantee: the DSH Session log is the idempotency authority, not the SQLite queue.

## Leases

- One line has at most one live owner instance.
- `acquire` sets `expires_at = now + leaseTtlMs`; a second instance gets `LINE_LEASE_HELD`.
- The owner heartbeats every poll; a stale lease expires after the TTL.
- On graceful shutdown the owner releases the lease.
- A crashed owner's lease expires; a new process can acquire it.

## Status and claim

`line_status` is a global read-only tool. It uses `sessionPersistence.stat` for the manager Session and does not resume it. It returns current binding, manager live/persisted, lines, and a repair command.

A claim can be made by a root Session through `line_claim_manager` (global tool, `allowClaim: true`, `confirm: "bind-manager"`) or by the CLI. Both write a row in `claim_requests`:

```text
line_claim_manager / CLI -> claim_requests(pending)
plugin poll -> validate root/live/not-bound
  -> stop old manager loop, release lease
  -> update lines.session_id, acquire new lease
  -> manager_bindings upsert
  -> start loop, bind tools/prompt
  -> claim_requests(claimed|rejected)
```

`line_claim_manager` is not automatic: it requires an explicit user request and is rejected for worker-bound or non-root Sessions.

`manager_bindings` is the durable source for the manager Session across restarts; the profile config is the fallback.

## Provisioning

Only the configured manager line (`createFrom`) with `allowCreate: true` may call `line_create`.

```text
line_create(label, role?, workspace?, cwd?, agentPreset?)
  -> existing label? return { line, sessionId, role, created: false }
  -> countLines(agent) >= maxLines? LINE_LIMIT
  -> sessionController.create({ sessionId: session-<uuid>, workspaceId? | cwd, agentPreset })
  -> store.acquire + start DeliveryLoop + bind prompt
  -> return { line, sessionId, role, cwd, created: true }
```

The new line is an ordinary DSH Session in the same DSH process; no OS process, profile, port, or handover is created. It records `created_by` so the manager can restore it on startup.

`line_create` resolves the manager's workspace with `workspaceRegistry.resolveByPath(managerCwd)`. When found, it passes `workspaceId` (and not `cwd`) so `sessionController.create` calls `workspace.attachSession`. Optional `workspace` names an existing workspace path/id; `workspace` and `cwd` are mutually exclusive. If no workspace exists, the plugin falls back to `cwd` and the line stays ungrouped.

`line_move_workspace({ line, workspace })` attaches an existing line Session to an existing workspace. DSH's `attachSession` validates that the Session's stored cwd resolves exactly to the workspace path; a different directory fails with `WORKSPACE_ATTACH_FAILED`. It does not move a Session between different directories. If Session creation succeeds but registration fails, the error carries `detail.sessionId` and the Session is not deleted automatically.

## Time field semantics (0.14.4+, P3-D)

Three time-ish fields are often mistaken for one; they are not:

- `lines.last_seen` (DB column) = **step boundary**: written only on acquire / heartbeat / release. It means "the line's process last proved it was alive"; it does **not** mean a message was received.
- `lastActivityAt` (returned by `line_status`) = **message-layer last activity**: the time of the most recent message receive/delivery; it does **not** mean the process is alive right now (the Session may no longer be in this process).
- `health` / `stalledForMs` (returned by `line_status`) = **current stall verdict** (threshold `stalledThresholdMs`; precedence in the frozen HEALTH doc); `stalledForMs` is "how long it has been stalled", not a timestamp.

0.14.4 does **not** provide a "current turn duration" field (P2-B is 0.14.5): so "thinking" and "stuck" cannot be told apart; use `health` + `stalledForMs` + `leaseLive` together and never back-derive from `last_seen`.

**Since 0.15.1 (P2-B landed)**: `line_messages` returns a read-only `turn` derived block (zero migration) — `inFlight` (number of claimed messages), `oldestClaimAgeMs` (age of the oldest claim; `null` when nothing is in flight, not 0), and a four-state `turnState`:

- `idle` = nothing claimed; `thinking` = oldest claim below the threshold; `stuck` = at/above the threshold (it only means "unchanged past the threshold", not a diagnosis).
- `unknown` = **explicitly un-judgeable**: when every claimed row has a NULL `claimed_at` (event source broken) or the query fails, the state is unknown — it must **not** be guessed as idle.
- Stuck threshold: env `DSH_LINE_TURN_STUCK_MS`, **default 120000** (ms); override via that env or config `turnStuckThresholdMs`.

## Line lifecycle (since 0.3.6; hibernation added in 0.10.0)

    line_retire({ line, reason? })
    line_hibernate({ line, reason? })
    line_wake({ line, reason? })
    line_restart({ line, reason? })          # 0.14.4+: rebuild a NEW Session when the Session is gone or the lease is not held (wake = same Session, restart = new Session, old one kept)
    line_rebind({ line, sessionId, migrate?: "queued" | "none", reason? })
    line_create({ label, replace: true, force?, migrate?, title?, reason? })
    line_observe({ line?, since?, limit? })
    line_handoff({ line, format?: "md" | "json", limit?: number })
    line_rename({ line, title })

- retired: line_send returns `delivery:'refused'` + `reason:'retired'` (the store layer still throws LINE_RETIRED); the Session and history are kept; it cannot be woken.
- hibernating (0.10.0+): inbound delivery stops and outbound sends return `delivery:'refused'` + `reason:'hibernating'` (the store layer still throws LINE_HIBERNATING); the lease is released; the Session and history are kept; only a manager can `line_wake` it (retired lines cannot be woken).
- Unknown target (0.14.4 contract change): line_send **no longer throws LINE_NOT_FOUND**; it returns `delivery:'refused'` + `reason:'not-found'` (`id`/`state` are null and no row is written). LINE_NOT_FOUND is still thrown by the store layer in `store.send` (sender line not registered) and by other tools (line_retire / line_hibernate / line_wake / line_rebind / line_rename / line_set_role / line_create replace, etc.).
- Delivery states (0.14.4): line_send always returns `delivery` (`pending` / `deferred` / `refused`), `targetLeaseLive` (this instance holds a live lease on the target line, predicate-2), and `targetLive` (the target Session is in this process; for comparison only, never used to decide delivery). `deferred` carries `reason:'not-running'`; `refused` carries `reason` (`not-found` / `retired` / `hibernating`) and never writes a message row; `pending` and `deferred` still enqueue `state:'queued'` (enqueue semantics unchanged).
- rebind: atomically switches lines.session_id and increments generation; the old Session is never deleted.
- **`line_recover` (0.16.0, item 1)**: one-call ladder `none|resumed|rebound|restarted`; when a rebuild is not allowed it returns `action:'none'` + `blocked:'restart-not-allowed'` (**does not throw**); `allowRestart` defaults to false (two-step usage in AGENTS).
- **`GET /api/status` (0.16.0, item C)**: read-only snapshot (`schemaVersion`/`readOnly`/`counts`/`lines[]`/`unavailable[]`); `?line=` for one line, 404 unknown, 405 non-GET (body `{error:'method-not-allowed'}`), 503 on compute timeout; process-local faces and cwd/workspaceId are always `null` + `reason`.
- **reasonCode (four codes, 0.16.0)**: `session-unbound` (line has no Session) / `session-gone` (neither in-process nor on disk; rebuild only) / `session-out-of-process` (on disk but not in this process - **can be rebound with context preserved**) / `lease-missing` (Session usable but this instance holds no valid lease - **do not steal the lease**, `LINE_LEASE_HELD`). Precedence unbound > gone > out-of-process > lease-missing; old codes are back-filled via `legacyReasonCode` for one minor.
- **needsRestart is not the same as "restart only" (0.15.3)**: when `line_wake` reports `needsRestart` (or `line_status` shows `recoverable:true` for a line), **try** `line_rebind(line, oldSessionId)` first — if the old Session is still alive the label is bound back and its context (turns/tokens/memory) is preserved; only call `line_restart` when the old Session is really gone (a new Session has no context, does not inherit the workspace, and requires a hand-off note). The `hint` field in the `line_wake` result points to this.
- migrate=queued: queued/claimed messages move to the new Session; delivered/acked are never re-delivered.
- migrate=none: returns LINE_BACKLOG_NOT_EMPTY if the backlog is non-empty.
- replace: creates a fresh Session for the same label and rebinds; an active line requires force + reason.
- line_events records title/retire/rebind/hibernate/wake audit; titles survive restarts.
- line_observe is a manager-only read-only cross-line feed; it does not inject prompts or change state.

## Echo and reply depth

- `rootMessageId` groups a reply chain; a root message has null.
- `hop` is 0 for a root and parent.hop + 1 for a reply.
- `maxReplyDepth` (default 8) rejects a deeper reply with `LINE_REPLY_DEPTH_EXCEEDED`.
- `noReply: true` marks a notification; replying is rejected with `LINE_NO_REPLY`.
- Self-send is rejected by default with `LINE_SELF_SEND_FORBIDDEN`.
- Without an explicit key, identical sends inside `dedupeWindowMs` (default 5s) collapse; `forceDistinct: true` opts out.

## Idempotency keys

- `caller:<key>`: caller-controlled; the same key returns the existing message.
- `auto:<sha256>`: generated per send; two intentional identical messages are distinct.
- The database has a UNIQUE constraint on `idempotency_key`.

## Errors

| Code | Meaning |
|---|---|
| `LINE_INVALID_CONFIG` | Missing/invalid config |
| `LINE_INVALID_AGENT` / `LINE_INVALID_LINE` | Bad address part |
| `LINE_INVALID_TARGET` | Malformed target |
| `LINE_NOT_FOUND` | Target/sender line not registered |
| `LINE_LEASE_HELD` | Another live process owns the line |
| `LINE_LEASE_LOST` | This process no longer owns the line |
| `LINE_MESSAGE_NOT_FOUND` | Ack for an unknown message |
| `LINE_NOT_DELIVERED` | Ack before delivery |
| `LINE_MESSAGE_TOO_LARGE` | Body exceeds `maxMessageBytes` |
| `LINE_NETWORK_FILESYSTEM` | DB is on NFS/CIFS/SMB/FUSE |
| `LINE_DB_MISSING_READONLY` | readOnly open requires an existing database (never creates one) |
| `LINE_NOT_BOUND` | Tool called from a Session this process does not serve |
| `LINE_LIMIT` | `line_create` would exceed `maxLines` |
| `LINE_CREATE_DISABLED` | This profile did not enable `allowCreate` |
| `LINE_CREATE_FORBIDDEN` | Caller is not the configured `createFrom` manager |
| `LINE_SESSION_BOUND` | Claim target is already bound to a different line |
| `NOT_MANAGER_LINE` / `SESSION_NOT_LIVE` / `NOT_ROOT` | Claim rejection reasons (not LineError; written to the claims table) |
| `LINE_INVALID_ARGUMENT` | Invalid tool argument, e.g. limit |
| `LINE_PROTOCOL_MISMATCH` | Envelope `protocolVersion` major differs from this implementation; the message is not delivered and is marked failed |
| `LINE_HIBERNATING` | The target line is hibernating (0.10.0+); call `line_wake` before sending |
| `LINE_MANAGER_HIBERNATE_UNSUPPORTED` | The manager line cannot be hibernated |
| `LINE_MANAGER_RESTART_UNSUPPORTED` | The manager line cannot be restarted (switch roots with `line_handover_manager` and `create:true`; one root per instance) |
| `LINE_MANAGER_RECOVER_UNSUPPORTED` | The manager line cannot be recovered with `line_recover` (use `line_claim_manager` or `line_handover_manager`; one root per instance) |

- `LINE_MANAGER_RECOVER_UNSUPPORTED`：manager 线不能用 `line_recover`（沿用 `line_claim_manager`），0.16.0 起。
| `LINE_INVALID_LIFECYCLE` | Invalid lifecycle value (only active/hibernating/retired/rebinding) |
| `LINE_CAPABILITY_MISSING` | The running profile lacks a required DSH capability (see line_status.capabilities) |
| `LINE_CLAIM_DISABLED` | allowClaim is false |
| `LINE_CLAIM_CONFIRM_REQUIRED` | confirm is not "bind-manager" |
| `LINE_NOT_ROOT` | A non-root Session tried to claim manager |
| `LINE_SELF_SEND_FORBIDDEN` | Self-send is disabled |
| `LINE_NO_REPLY` | Reply to a noReply message |
| `LINE_REPLY_DEPTH_EXCEEDED` | Reply chain exceeds maxReplyDepth |
| `LINE_REPLY_TARGET_NOT_FOUND` | replyTo names an unknown message |
| `LINE_AGENT_REQUIRED` | Tool called without a calling agent |
| `LINE_BACKLOG_NOT_EMPTY` | migrate=none but queued/claimed messages remain |
| `LINE_CLOSED` | Plugin is shutting down; line_create refused |
| `LINE_DELIVERY_STATE` | Message state does not allow this operation |
| `LINE_EMPTY_MESSAGE` | Empty or whitespace-only message text |
| `LINE_INVALID_KIND` | kind is not info/request/task/alert |
| `LINE_MANAGER_HANDOVER_CONFIRM_REQUIRED` | confirm is not "handover-manager" |
| `LINE_MANAGER_REBIND_UNSUPPORTED` | Manager line cannot be rebound; use line_claim_manager |
| `LINE_MANAGER_RETIRE_UNSUPPORTED` | The manager line cannot be retired |
| `LINE_NOT_PENDING_APPROVAL` | Message is not pending approval |
| `LINE_REBIND_BUSY` | Line is already rebinding |
| `LINE_REBINDING` | Target line is rebinding; retry later |
| `LINE_REPLACE_ACTIVE` | Replacing an active line requires force:true |
| `LINE_RETIRED` | Line is retired; cannot send, hibernate or wake |
| `LINE_SESSION_NOT_FOUND` | Target Session is neither live nor persisted |
| `LINE_TEAM_NAME_REQUIRED` | teamRoot or teamName is required |
| `LINE_TEAM_ROOT_REQUIRED` | teamRoot unset and manager Session has no cwd |
| `session/writer-held` (DSH) | Another DSH process holds the target Session's writer lock; close the other view or use a dedicated Session |