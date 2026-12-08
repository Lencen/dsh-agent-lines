# Changelog

English | [中文](CHANGELOG.md)

> Translated both ways: state words must match per version — 已发布 / 待发布 / 未发布 (en: released / pending release / unreleased); changing one side requires the other to follow (see gate C20).

## 0.16.0 (2026-12-08, pending release)

- **Breaking minor** (contract: plugin-team/releases/2026-12-08-CONTRACT-0.16.0.md):
  - **C read-only status API**: `GET /api/status` (with `?line=` for a single line, 404 for an unknown line, 405 for non-GET, 503 on a 2s compute timeout); the DB is opened read-only, nothing is written and no snapshot files are created; process-local faces (live/materialized/activity) and persistence-layer faces (cwd/workspaceId) are reported as `null` + `reason` and summarised in `unavailable[]`.
  - **1 `line_recover` (new tool)**: a recovery ladder (awake -> none / hibernating -> resumed / this or a previous Session on disk -> rebound / rebuild allowed -> restarted) returning `contextPreserved` / `needsHandoff` / `workspace{attached,workspaceId}` / `blocked`; when a rebuild is not allowed it returns `blocked:'restart-not-allowed'` instead of throwing (two-step usage documented in the AGENTS tool table).
  - **4b behavior change**: `line_restart` now inherits the **old Session** cwd for automatic grouping (no longer the caller cwd); when unavailable it reports `workspace.attached:false` + `workspaceFallback:true` instead of faking a group.
  - **4c wording change**: rebind/restart notifications now branch - rebinding an existing Session says "context preserved", rebuilding says "context NOT inherited, hand off first".
  - **BREAKING (2)**: `line_wake` `action` changes from `needsRestart` to `needsRecovery`, plus a boolean `needsRecovery:true`; the compatibility field `deprecatedAction:'needsRestart'` is kept for one minor (removed in 0.17.0). Callers branching on the old string should switch to `needsRecovery` or `deprecatedAction`.
  - **BREAKING (3)**: `reasonCode` is split into four codes `session-unbound` / `session-gone` / `session-out-of-process` / `lease-missing` (precedence unbound > gone > out-of-process > lease-missing); the compatibility field `legacyReasonCode` carries the old codes (session-missing / session-and-lease-missing / lease-not-held) for one minor. **`session-out-of-process` is the real state from the novel-team incident**: the Session is in the persistence layer but not in this process - it can be rebound with its context preserved.
  - 4a line_status groundwork: each line gains cwd / workspaceId / previousSessionIds (deduped, most-recent-first, <=5); recoverable is unified to sessionExists (in-process or resolvable in the persistence layer).
  - **Behavior change (defect fix)**: line_status.recoverable was `live OR has rebind history` and is now `sessionExists` - a Session that is on disk and can be rebound was previously reported as unrecoverable, which is the defect itself, not a silent semantic change.

## 0.15.4 (2026-12-08, released)

- Delivery-gate D-section summary-line fix (post-release review 1): lib/rerun-consistency.mjs no longer counts an all-caps summary line such as `<KEY>: PASS (N checks)` as an item verdict; in the released state this produced 29 human-mode verdicts vs 28 JSON ones and a false NON_DETERMINISTIC (shipped in the package). Single-check gates with (… internal 0 …) stay as item verdicts.
- Registry probe robustness (post-release review 2): timeoutMs 8000→12000 and retries 1→2 (300ms backoff) - measured single calls at 2.18/4.05/10.00s, and the old budget caused 6 PASS/4 UNVERIFIED flapping over 10 released-state docs runs.

## 0.15.3 (2026-12-08, released)

- Release-state adaptive criteria: P4-2 / R-C15 / R-C21 adapt to the CHANGELOG head release marker (both released and pending trees must be green, each with a reverse).

## 0.15.2 (2026-12-08, released)

- G12 urgent priority (default off, D1013): with `priority.enabled=false` (default) claim stays single-key FIFO (byte-identical to 0.15.1); when explicitly enabled: two-key ordering (prio tiers INTERRUPT|PRIORITY|NORMAL aligned with the platform), quota degradation (`urgent_throttled`), at-most-once aged jump (`starvation_jump`), and deduplicated consecutive-window alarms; additive `prio` column migration (SCHEMA_VERSION 16, NULL=NORMAL, no backfill); **starvation bound is self-DB only** (G12-c round form; end-to-end depends on external P1 ticket D914 and stays "pending re-verification"); the board also grows the two numbers (queued urgent / over-age normal, with an explicit "not collected" state on pre-prio databases); PROTOCOL/KNOWN_ISSUES declarations changed in the same batch (G12-g bilingual lock).
- P0 compatibility: after DSH 0.2.2-rc.5 removed agentTeams `tryMembership`/`listMembers`, the team board and metrics degrade to an explicit "not collected" state instead of pretending to have data (see KNOWN_ISSUES / README known-issue line).
- P1-P6 criteria hardening: UNVERIFIED four states (missing objects never count as PASS), npm truth reconciliation (C14d), declared-state checks (C15/C7 pending-period semantics), SKIP whitelist registration (C21), mutually exclusive verdicts (RED_DOUBLE_VERDICT), and no fabricated percentages on example data (V41 + render-level P6R).
- P6 render hardening and board two numbers: the example-state progress cell now uses a BD2Gap machine-checkable node (no bare "not collected", E1.5), a new Chrome render-level criterion proves the real DOM has no null%, and /api/live gains priorityQueue whose values come from the single `priority.*` source (no env reads).
- Packaging whitelist: `files` ships scripts/ and schema/ (gates and contract checks run from inside the package); the pack file count is not written by hand (D944) - the `node scripts/check-pack-contents.mjs` criterion is the source of truth (internal=0); `schema/message.v0_4.json` gains the `prio` property.

## 0.15.1 (2026-12-02)

> **Scope (user decision, 2026-12-01 21:2x)**: a **feature release** — criteria defect fixes **plus the next planned features**, shipped together.
> User's wording: "do not release it; give the 0.15.1 number to the feature release coming later" ⇒ 0.15.1 is no longer internal-fixes-only.
> **Release timing**: after 0.15.0 is on npm — 0.15.1 must not appear on npm before 0.15.0.
> **Version bumped, package can be built**; `docs/market-index.json` and README "current release" **still say 0.15.0** (unreleased must not be listed early — see the 0.15.0 market-index fake-entry lesson).

### What you can see (business view, start here)

**1. A stuck turn is now visible.** Previously you could only see how many messages were in flight, not whether the agent was thinking or stuck. Each line now reports a state: thinking / stuck / idle / unknown. Threshold is configurable (`turnStuckThresholdMs`, default 2 minutes); when the evidence is missing it says `unknown` instead of guessing. No schema change — these are derived fields, no migration required.

**2. No more waiting out a busy peer.** When the peer is busy (not an error), the retry gap drops from up to 60s to 5s. Within the first 2 minutes of continuous busy it keeps retrying instead of giving up, so messages that could still arrive are not dropped; only past 2 minutes does it terminate and record why. Both values are configurable (`busyBackoffMs` / `busyRetryBudgetMs`).

**3. Heartbeats no longer write for nothing.** Previously every poll tick (default 0.5s) renewed the lease — about twice per second. Now it skips the write while the last successful renewal is under 10s old. A failed heartbeat is still retried on the very next tick — throttling never swallows errors. Skips are counted and logged.

### 1. Criteria defect fixes (internal trust, user-invisible)


**P0-A silent type (looks judged but isn't)**

- ① RED_JUDGED_DROP: whole page silently skipped (judged 22 short, no warning)
- ② RED_SILENT_SKIP: bare PASS printed after SKIP
- ③ RED_DOUBLE_VERDICT: same check name both SKIP and PASS
- ④ CAUSE_GAP: CAUSE decoupled from failures (page skip neither in CAUSE nor marked skipped)
- ⑤ RED_FAIL_WITHOUT_DETAIL: failures[] non-empty but no detail line

**P0-B false-green type**

- ⑥ RED_BUDGET_OVERRUN: single-round budget overrun swallowed
- ⑦ RED_EMPTY_SET: empty-set false green PASS(0 checks) rc=0
- ⑧ FAIL_NAMED: failure without item name (merged into ⑤)

**P0-C environment type**

- ⑨ RED_LOCK_STALE_UNREMOVABLE: lock without liveness, unlink EPERM silently swallowed
- ⑩ RED_FIXED_BUDGET: STABLE_BUDGET_MS hard-coded
- ⑪ RED_GREEN_INVISIBLE: green round without polls/elapsed/CDP round-trip

**P0-D infrastructure**

- ⑫ `--json` evidence interface + mandatory pre-release run

**P0-E counting semantics**

- ⑬ RED_COUNT_DENOM: summary FAIL (n/m) numerator and denominator from different domains

**Probe-level selftest**

- ⑭ probe selftest must detect its own removal (M1 delete assignment / M2 delete fail line still green ⇒ red)

### Progress (2026-12-01)

| Status | Items |
|---|---|
| Done | ⑥ ⑩ ⑪ ⑬ (F2, `07ca430`, Lead accepted) |
| In progress | ① ② ④ ⑤ (P0-A) |
| Pending | ③ ⑦ ⑨ ⑫ ⑭ |

### 2. Features (user-visible — the feature-release body)

> Source: Lead work order "0.15.1 second batch" issued 2026-12-01 17:24 (original text in the MACS messages table).
> **Status: none started** (as of 2026-12-01 21:3x, dev tree has no matching changes).

#### P2-B Distinguish "thinking" from "stuck" (zero migration)

**Problem**: `line_list` / `line_status` only report liveness — **they cannot tell "working" from "hung"**.

**Approach** (zero migration — no DB columns, because DSH does not expose turn start/end events; adding a column would fabricate data):

```text
Line-level derived fields (derived area only; do not touch the ...line spread):
  inFlight          = count of messages in state='claimed' for that line
  oldestClaimAgeMs  = now - claimed_at of the oldest claimed message; null if none

turnState decision:
  inFlight > 0 and oldestClaimAgeMs <= threshold  -> 'thinking'
  inFlight > 0 and oldestClaimAgeMs >  threshold  -> 'stuck'
  inFlight = 0                                    -> 'idle'
  no claimed but live=true and user is talking     -> 'unknown' (explicitly undecidable, never guess)
Threshold must come from config, never hard-coded; name it apart from stalledThresholdMs.
```

#### P5 Short fixed backoff for agent-busy

**Problem**: `backoffMs = min(60000, 1000*2^(attempts-1))` is generic exponential backoff. agent-busy means "the other side is busy, not an error"; long backoff pushes the message out 60s.

**Approach**: agent-busy uses a fixed short backoff (5s, config-overridable); all other errors keep exponential backoff.

#### P6 Throttle heartbeat writes (without swallowing errors)

**Problem**: DeliveryLoop calls `store.heartbeat` on every tick (pollMs default 500) ⇒ **two heartbeat writes per second**.

**Approach**: throttle — skip if less than `leaseTtlMs/3` since the last successful write; **but failed heartbeats must still be retried every tick** (throttle successful writes only, never swallow errors).

#### Criteria (each must go red and green, plus a reverse test)

| Item | Criteria | Reverse |
|---|---|---|
| P2-B | J-T1 claimed past threshold → `stuck`; J-T2 within threshold → `thinking`; J-T3 no claimed → `idle`; J-T4 undecidable → `unknown` and **must not** return thinking/stuck | Remove claimed_at check → J-T1 must go red |
| P5 | J-P5-1 consecutive agent-busy next_attempt_at interval stable at ~5s instead of 1/2/4s | Restore generic backoff → J-P5-1 must go red |
| P6 | J-P6-1 heartbeat writes within 30s ≤ 11 (leaseTtlMs=30000), currently ~60; J-P6-2 after a heartbeat write throws, the next tick must still retry | Remove throttle → J-P6-1 must go red |

#### Discipline

```text
Zero migration (no schema / user_version change in this batch);
do not rename the live field; do not count hibernating or retired as stuck;
do not change pollMs/leaseTtlMs defaults to buy a green.
```

### Source

See `plugin-team/CRITERIA-DEFECTS-0.15.1.md` (13 items, commit `402cff9`);
reverse evidence: `plugin-team/verification/F2-REVERSE-EVIDENCE-2026-12-01.md` (commit `27ac9ec`).

### Known gaps

- `docs/market-index.json` still says **0.14.2** (0.15.0 never entered the npm index); that file reflects **npm publish fact** and follows the npm-side release — **untouched by this release**.
- **(2026-12-04 update, same commit)** Done: after npm 0.15.0 / 0.15.1 went live, both market-index files moved to **0.15.1**, with real npm publishTimestamps (0.15.0=1796355176, 0.15.1=1796355783).

## 0.15.0 (2026-12-01, pending release)

> **Pending release**: branch `p9/0.15.0` (= `p8/0.14.5-vendoring` merged with `p7/0.14.4-harness`) · rollback target v0.14.3 · npm publish waits for the 72h window (Thursday).
>
> This release merges the two former intermediate scopes: 0.14.4 (8 confirmed 0.14.2 defects + criteria hardening) and 0.14.5 (mechanism ledger vendoring / baseline ratchet / `criteria` shipped with the package / migrations only move up). 0.14.4 and 0.14.5 are **not** released separately (user decision 2026-12-01).

### Mechanism ledger and criteria shipped with the package (former 0.14.5)

- `criteria/` now ships with the package: `mechanism-ledger.json`, `mechanism-baseline.tsv`, `empty-state-reasons.json` / `empty-state-blocks.json`.
- Baseline header carries `# rows=` and `# ledger-md5=`; the ratchet only fails on reds outside the baseline.
- Migrations only move up (J-M5/J-M6); `SCHEMA_VERSION` in `lib/store.js` is the single source.

### Wake no longer "pretends to succeed"; restart gets its own entry point

- `line_wake` now separates three outcomes: `action:'resumed'` (really woken, same Session) / `action:'needsRestart'` + `reasonCode` (Session not in this process, or this instance holds no live lease) / `action:'none'` + `already:true` (already awake). `already` only means "repeated call"; read `action`/`status` for the current state.
- New 28th tool `line_restart`: rebuilds a **new** Session when the Session is gone or the lease is not held by this instance (`wake` = same Session, `restart` = new Session, `hibernate` = stop delivery, keep Session). If the line is already running it returns `action:'none'` without creating any Session.
- `line_retire` / `line_rebind` / `line_hibernate` also return `action`/`status`; when `already:true` the `action` is `'none'`.

### `line_send` now reports delivery state (contract change)

- Always returns `delivery` (`pending` / `deferred` / `refused`), `targetLeaseLive` (this instance holds a live lease) and `targetLive` (the target Session is in this process). Existing target without a lease held by this instance -> `deferred`; the message is still enqueued.
- **Unknown target changed from throwing `LINE_NOT_FOUND` to returning `delivery:'refused'` + `reason:'not-found'` (`id`/`state` are null, no row written)**. Callers that only wrap sends in try/catch must also check `delivery`. `LINE_NOT_FOUND` is still thrown by the store layer in `store.send` (sender line not registered) and by the other lifecycle tools.

### Docs and criteria

- New "time field semantics": `last_seen` = step boundary, `lastActivityAt` = message-layer last activity; never derive one from the other. This version does **not** provide a "current turn duration" field (deferred to 0.14.5).
- Criteria added for wake's three outcomes, send's three delivery states, inbox/ack/redeliver/manager_ack, restart, and the time-field section - each with a reverse case that must turn red when the old behavior is restored.

## 0.14.3 (2026-11-27, tagged; npm pending)

> **Candidate**: npm pending · GitHub Release v0.14.3 pending · tag pending · **fallback v0.14.2**. No database or data-format changes.

### No more false 「no data」 while a page is still loading

- A page could briefly show the empty state while data was still loading, which looked like data loss. The wait logic now goes by "data is ready" instead of guessing a fixed duration.
- The board regression test now waits on facts rather than a fixed delay, and retry counts are reported separately instead of hidden.

### Known issue: 「wake」 may look successful when a line is not running

- When a line is not actually running, the wake command may report success while messages keep queuing silently. Workaround: hibernate the line first, then wake it (`line_hibernate` → `line_wake`).
- This version cannot tell 「a long-running thought」 from 「stuck」; use the pending count and last activity time in the line list to judge manually.

## 0.14.2 (2026-11-24, released)

> **Released 2026-11-24**: npm dsh-agent-lines@0.14.2 (latest) · GitHub Release v0.14.2 · tag b9e3a5c · **fallback v0.14.1**.

### Sample data removed from the default views (user request, 2026-11-24)

- Overview L1.5 area / work-item detail / member page: sample data now lives behind a lazy `?demo=1` path; the default path only trusts real API items and shows explicit 未采集 when there is no source; demo mode adds a full-page 「示例数据（非真实）」 banner and a per-row 「示例」 badge
- Explicit empty-state copy: `大任务（L1.5）未接入 · workItems 契约未实现（KNOWN_ISSUES D1）· 本区不显示示意数据`
- The legacy board (`web/board-legacy.html:700-702`) keeps its sample data and is registered as KNOWN_ISSUES D9
- e2e gained dual-state assertions (default 0 rows + `?demo=1` 3 rows / banner / per-row badge / round-trip isolation); no existing assertion was deleted

### Gate argument fail-closed (9 scripts on the npm test chain)

- New `scripts/lib/args-guard.mjs`: unknown argument / missing value / `--file` pointing at a nonexistent file → exit 3 with no verdict line; `--help` → exit 0, usage only; `--file=<path>` is parsed (rc=0 when it exists, rc=3 when it does not)
- Wired into all 9 scripts: check-test-set / board-line-tasks-fixtures / check-docs-consistency / check-bento-alignment / business-smoke / board-business-smoke / check-board-scripts / board2-views-smoke / board-render-e2e
- docs criteria 20 → 22: C17 derives the gate-script list from `package.json` (no hardcoded list; 9 observed), C18 self-validates args-guard input

### Docs

- KNOWN_ISSUES: D1 updated; D5 gains the "a snapshot older than 24h must not show numbers" rule; new D8 (receipts must carry taskRef verbatim) and D9 (legacy board); new "Design deviations" registry
- **Not done (registered honestly)**: the 5th KPI and the three-element empty state belong to a later batch; the workItems contract is still a stub (D1)

## 0.14.1 (2026-11-24, released)

> **Released 2026-11-24**: npm dsh-agent-lines@0.14.1 (latest) · GitHub Release v0.14.1 · tag 2732a39 · **fallback v0.14.0**.

### Design deltas (prototype 8134b73db)

- Overview L2 line health: owner text styles (.bd-ov-line-owner / b) — text existed in 0.14.0; styles kept (introduced in 3facb00, CSS restored in 8da825f)
- 390: .bd-ov-cost-row wraps under 480px (aligns with prototype narrow.css)
- Cost per-line chart legend + grid.top 28 (already covered in 0.14.0; kept)

### Fixes

- Restored a vendored CSS truncation: 3facb00 cut web/vendor/board-2.0.css from 1488 to 777 lines; 8da825f restored the full 1488 lines + 2 owner lines
- New anti-truncation gates (check-board-scripts B16-B20: line count / selector count / key selectors / deleted lines)

### Gates / compatibility

- No schema/protocol change; 27 tools; BOARD2 default on
- Gates: unit 192+, docs 19 (C14b expected pre-tag), bento 15, board scripts 25+, views-smoke 40, e2e PASS

## 0.14.0 (2026-11-24, released)

> **Released 2026-11-24**: npm dsh-agent-lines@0.14.0 (latest) · GitHub Release v0.14.0 · tag 0bbe755 · **fallback v0.13.0**.

### Board 2.0 prototype 100% parity (all 35 GAPs closed)

- Overview runtime summary (KPI x4 / L2 line health / decisions / recent handoffs / alerts / cost summary / banners / source-line)
- Full data view: window chips (7/30/all), KPI x6, msgline, per-line task stacked bars, per-line messages/day, per-line cost/day, messages/day, token/day (ECharts with tooltip/legend/grid)
- Full cost view: KPI today/7d/total, badges/stats (input/cache read/cache write/output/samples; missing fields explicit 未采集), daily cost line+area, per-line cost (k) bars, member-level token unavailable block
- Tasks page: recent feed (<=10, truncated summaries), history pane (approximate message-terminal semantics, factual only), source-line; tabs/KPI real values
- Work-item detail: evidence linked to live.lineTasks.recent (last 5; empty state states reason), unified completion term, gantt real firstAt..latestAt only (explicit empty state when no data; short spans keep real scale and are annotated)
- Member page: identity from /api/members (sessionId/agentId/instanceId/createdAt with basis), unified completion term, latest handoff rebinds[0], avatar a11y role=img/aria-label
- Narrow: 9 pages x 390 verified no horizontal overflow; charts/gantt/tables scroll inside their own containers

### Data gaps (explicit 未采集, never fabricated; see KNOWN_ISSUES)

- D1 work-items entity contract; D2 per-role agent ownership; D3 member-level runs/tokens; D4 work duration/parallel semantics; D5 official L3 task view; D6 task completion/cancel terminal state; D7 104 legacy reference snapshot

### Semantics

- done/in-progress = **message-terminal approximation, not task completion state** (acked=done; pending=in progress; merged from byTaskRef[].byState)
- token = session-level sampled estimate, not billing; snapshot is not real-time; never sum across lines/work-items horizontally

### Gates

- board2-views-smoke V11-V40; check-board-scripts B13+ (board2-data.js / board2-cost.js syntax, read-only, no write fetch); check-bento-alignment covers runtime/data/cost containers; docs consistency 19 (C15); no schema/protocol change; 27 tools

## 0.13.0 (2026-11-14)

> **Released 2026-11-14**: npm dsh-agent-lines@0.13.0 (latest) · GitHub Release v0.13.0 · tag at 19638b7 · **fallback v0.12.0**.

### Board 2.0 完整对齐（设计驱动）

- 总览：5 独立区块（目标 + 计划双栏 / 工作流 7 阶段通栏 / 节奏 / L1.5 独立 section，不折叠）
- 组织：角色与 agent 模型（行=角色/岗位；点行开角色抽屉；点 agent 数展开实例；不挂 L3）
- 任务：L1.5→L2 分组（线层为主；L3 见详情页）
- 大任务详情 v2：八分区（头部/6 指标/7 阶段/甘特 L1.5+L2+L3+阶段线+今天快照/表格双视图/拆解看板/时间线证据/数据说明/导航+空态）
- 成员页 v2：头像 48 / kind / 身份区 / 角色三块 7 anchor / 数据卡 / 名下任务 L1.5→L2→L3
- 视觉：全站 Board 2.0 tokens；窄屏 390 适配；旧样式零残留（门禁 B11/B12）
- DSH_AGENT_LINES_BOARD2 默认 on；显式 off 回退 web/board-legacy.html（0.12.0 视图，sha256 基线冻结）
- 门禁：board scripts 13→19（旧类/旧 CSS 清零）；docs consistency 18
- 无 schema / protocol 变更；工具数 27

## 0.12.0 (2026-11-13)

> **Released 2026-11-13**: npm dsh-agent-lines@0.12.0 (latest) · GitHub Release v0.12.0 · tag at 849ffa5 · **fallback v0.11.5**.

### Board enhancements (L1.5 list / standalone detail / member page / 4 metrics) + line-task layering

- **Board enhancements**: a full L1.5 work-item list at the top of the tasks view (four metrics: L2/L3 counts, agent runs, token usage); a standalone work-item detail page with gantt (timeline / table views); a standalone member page with a shared avatar component; the old detail drawer is kept as a fallback.
- **Data semantics (important)**: L2 timings come from real messages (firstAt/latestAt); **planned timings are not collected**; agent runs and token usage are **line-sampled estimates**, not billing; **tokens are not additive across work items** (sampling windows / lines may overlap).
- **Manager handover**: line_handover_manager supports create:true to create a new manager root; old manager auto-retirement (0.11.6 content folded in).
- **Line tasks and layering**: board task view defaults to line tasks grouped by taskRef, L2/L3 layering, detail drawer; lineTasks exposes parentTaskRef and byTaskRef no longer overrides snapshots (PARENT-REF v0.4).
- **Doc gates**: C14 / C14b / D1; docs consistency 15 -> 18; PROTOCOL covers all 46 error codes.
- **Known limitation (0.13 backlog)**: the five-block overview redesign (goal / plan / workflow / rhythm / L1.5) is **not included** in this release and is planned for 0.13.
- 27 tools; schema v15 and protocolVersion 0.4 unchanged; no DB migration.
- **0.11.6 was never released on its own; its content is folded into this version.**

## 0.11.6 (2026-11-11, unreleased; folded into 0.12.0)

### Manager handover + old manager retirement

- **Manager handover tool**: adds line_handover_manager (manager-only, confirm: "handover-manager") to hand the manager role to an existing live root Session; it does not create a root Session.
- **Automatic old-manager retirement**: line_claim_manager and line_handover_manager tag the old manager Session with 【退役YYMMDD】 when it is live; the handover is written to line_events (rebind).
- **Board tasks default to line-layer tasks**: the primary tab groups line_send(task)/taskRef messages into task cards with status filters and a message-timeline detail drawer; the org view shows L2 line tasks and L3 split tasks; official tasks remain a secondary tab.
- **Tool count 26 → 27**; no schema or protocol changes; schema v15 and protocolVersion 0.4 unchanged.
- **Boundary**: an already-offline Session cannot be renamed through the plugin (DSH public API limit); finish it during handover.

**0.11.6 is not released on its own; the current release is 0.11.5, and the 0.11.6 content is folded into 0.12.0.**

## 0.11.5 (2026-11-11)

### Articles and bilingual docs

- Added the short article "Reflections on AI Organizations" in Chinese and English: the Chinese file uses a Chinese name (docs/关于AI组织的思考与探索.md), and the English file uses an English name (docs/en/THOUGHTS-ON-AI-ORGANIZATION.md).
- Added the paper "From Workflow to Position: Organizational Design for Long-Lived AI Teams" in Chinese and English: Chinese docs/从流程到岗位.md; English docs/en/FROM-WORKFLOW-TO-POSITION.md.
- README now links the articles; the docs-consistency gate covers the two new zh/en article pairs; the site version is synced to 0.11.5.
- Compatible: no code, schema, or protocol changes; schema v15 and protocolVersion 0.4 unchanged.

**0.11.5 is authoritative; 0.11.4 is the fallback.**

## 0.11.4 (2026-11-11)

### CLI parity + schema v15 dedupe indexes + fake-green fix

- **CLI/tool parity**: send adds --kind/--task-ref/--parent-task-ref/--task-scope/--subteam-policy/--max-members/--cc-manager/--require-approval/--force-distinct/--dedupe-window; the digest uses the same 11 fields as the tool layer; DSH_AGENT_LINES_DEDUPE_WINDOW_MS is shared by plugin and CLI.
- **schema v15**: messages gains dedupe_digest + messages_dedupe index; dedupe lookup changes from a LIKE full scan to an equality index; new messages_kind_created / messages_task_ref_created indexes serve lineTasks; legacy window keys are backfilled.
- **fake-green fix**: npm test runs scripts/check-test-set.mjs first; an installed package without test/ fails explicitly instead of running 0 tests and exiting 0; unit tests run from the source repo; CI adds a package test that must fail closed.
- Docs: USAGE-BOUNDARY adds the history note that 0.11.2 and earlier had bucket-boundary duplicates, fixed in 0.11.3; README/AGENTS sync CLI options/schema v15.
- Compatible: protocolVersion 0.4 unchanged; schema v14 -> v15 is additive; back up lines.db before upgrading, downgrade is not recommended.

**0.11.4 is authoritative; 0.11.3 is the fallback.**
## 0.11.3 (2026-11-11)

### Usage boundaries + dedupe fix + board polish

- **Dedupe window fix**: replaced fixed time buckets with a sliding window (store-level BEGIN IMMEDIATE over recent windowMs/digest), so bucket boundaries no longer duplicate; CLI and tools share it; tests cover cross-bucket/outside-window/explicit key/forceDistinct/self-send/CLI.
- **README released-version cleanup**: removed internal build sections 0.11.0-13 ... 0.11.0-30 (itemized here); C6b only requires released versions.
- **Board line tasks view**: tasks view switches between official and line tasks; /api/live.lineTasks read-only aggregates kind=task/taskRef, no fake DAG.
- **teamRoot sidecar**: the plugin writes configured teamRoot to a team-root file next to the db; the board resolves argument -> env -> sidecar and logs the result.
- **Read-only explanation**: footer link to why read-only.
- **/api/live.tokens**: removed the stale unavailable placeholder; cost data remains from /api/team-metrics.
- **Usage-boundary doc**: new docs/USAGE-BOUNDARY.md and English version, linked from README with a one-line summary; no early-stage/rating/no-SLA copy.
- **CI**: installs Chromium and runs test:board-e2e --require-chrome; e2e no longer SKIP.
- **History note**: the 0.11.2 security rewrite changed the target/commit SHA of the four published tags v0.9.0/v0.10.0/v0.11.0/v0.11.1; use versions or npm instead of fixed SHAs. Published tags are no longer force-pushed.
- Compatible: no DB migration (schema v14), protocolVersion 0.4 unchanged; removing /api/live.tokens is a board API compatibility change.

**0.11.3 is authoritative; 0.11.2 is the fallback.**
## 0.11.2 (2026-11-11)

### Feedback fixes: board rendering, rebinds, handoff, compatibility

- **P1-04**: normalize team-board snapshots (array/object map/count) with `tasksShape/tasksDiagnostic`; frontend `asArray`, visible errors, four empty states; new headless `board-render-e2e`.
- **P1-01**: `/api/live` lines expose `oldSessionId` and `rebinds[]` (single SQL over line_events); the board shows generation handoffs.
- **P1-02**: replace/retire retitle the old Session to `【退役YYMMDD】original title`; best-effort, failures degrade without breaking the main flow.
- **P1-03**: `line_handoff` accepts optional `sections` (current/todos/conventions/pitfalls) and `extra`, truncating with `truncated`.
- **P2-02**: history includes generations; **P2-04**: replace inherits role/title; **P2-05**: restored compatible `/api/live` `counts`; **P2-06**: task stages read TEAM.md `## 协作流程`, missing shows "not collected".
- **P3-01**: TEAM.md template hints; **P3-02**: cost view splits cache read/output/uncached input.
- Compatible: no DB migration (schema v14), protocolVersion 0.4 unchanged; new script `scripts/board-render-e2e.mjs` (`npm run test:board-e2e`).
- Install/packaging/CI: `install.sh` defaults to `@latest` (local current-version tgz when present), removing the hard-coded 0.7.0; README drops the 0.6.0 tarball example and marks 0.6.5 as a pre-readonly historical record; removed dead `web/board.v11-port.html`; added GitHub Actions `ci.yml` (Node 22/24 runs npm test + pack dry-run).

**0.11.2 is authoritative; 0.11.1 is the fallback.**
## 0.11.1 (2026-11-10)

### Documentation completion (same functional code as 0.11.0)

- Adds README reading order and "what it is not" (DAG/workflow engine, chat-bot roster, IM; organizational base vs business intelligence).
- Site adds "why it is not an ordinary multi-agent plugin", reading order and the 0.11.1 version; philosophy adds the boundary note and T6/T7; KNOWN_ISSUES/DEPLOY/AGENTS synced.
- No code, protocol or DB change (schema v14 / protocolVersion 0.4 unchanged).
- Note: 0.11.0 was released from the initial candidate before docs were completed; npm is immutable, so 0.11.1 completes the docs.

**0.11.1 is authoritative; 0.11.0 is the fallback.**
## 0.11.0 (2026-11-10)

### Team workspace, real-data board, and "visible on creation"

- New team workspace (line_init_team): TEAM.md / charters / decisions / registry; the board has five real-data views, and the org view renders the goal and optional collaboration flow from TEAM.md.
- **Visibility behavior change**: line_create always bootstraps and waits until the Session is blank=false; per-call bootstrap:false is ignored (deployment-level bootstrapOnCreate:false still disables it). A UX change, not a protocol break.
- **Team dir follows the workspace**: teamRoot is optional; without it the team is created under the manager cwd; a parent dir resolves the newest child team and line_status discovers it too.
- **Token basis**: line_metrics/board default to totalTokens (uncached input + output + cache read/write), output buckets kept.
- Batch line creation, JSON-safe batch replace results, removal of all prototype demo data; missing data shows "no data / unavailable / not collected".
- No DB migration, no protocol change (schema v14 unchanged).

**0.11.0 is authoritative; 0.10.0 is the fallback.**
## 0.11.0-30 (internal build, included in 0.11.0)

### Unified teamRoot semantics: workspace parent / cwd fallback (S5n)

- `line_init_team({teamName})`: explicit `teamRoot` > config `teamRoot` > **manager current workspace (cwd)**; team dir = base/<teamName>. Teams can live in the current workspace without config.
- `teamRoot` may be a **workspace parent**: `line_status.teamWorkspace` and the board resolve the newest child team; it may also be the team dir itself.
- `line_status` without `teamRoot` now discovers the team under the current Session cwd instead of showing disabled.
- docs updated (AI-USAGE / AGENTS).
- No DB migration, no protocol change.

## 0.11.0-29 (internal build, included in 0.11.0)

### Board --team-root accepts a parent dir and follows the newest team (S5m)

- If `--team-root` points to a parent without TEAM.md/registry.json, the board resolves to the newest child team (mtime); refresh after creating a team, no restart/param change.
- Team goal/collaboration flow still come from that team's own TEAM.md (`## 协作流程`); teams never share a flow.
- No DB migration, no protocol change, read-only.

## 0.11.0-28 (internal build, included in 0.11.0)

### New lines are visible immediately (bootstrap:false no longer hides them) (S5l)

- User feedback: lines created with `bootstrap:false` were missing from the DSH sidebar; **visibility beats token cost**.
- New behavior: `line_create` always queues onboarding (unless deployment config `bootstrapOnCreate:false`) and **waits until the new Session flips `blank=false`** before returning (result carries `visibleInSidebar` / `bootstrapForced`); batch results carry them too.
- Per-call `bootstrap:false` is accepted for compatibility but ignored; docs now say do not hide lines to save tokens.
- No DB migration, no protocol change.

## 0.11.0-27 (internal build, included in 0.11.0)

### Board collaboration-flow card is data-driven (S5k)

- The org view's "collaboration flow" card was a **static prototype demo** (需求/架构/开发/评审/测试/验收/发布 + README.md·2026-11-04); it stayed visible for non-dev teams. It now reads the optional `TEAM.md` section `## 协作流程` (`→` / 、 / commas / one per line); missing shows "not collected".
- `parseTeamGoal` adds `workflow`; `/api/live` teamGoal carries it.
- docs: TEAM-WORKSPACE 2e; AI-USAGE optional fifth section.
- No DB migration, no protocol change, read-only.

## 0.11.0-26 (internal build, included in 0.11.0)

### Fix line_create batch replace returning non-lossless JSON (S5j)

- Symptom: `line_create({lines:[...], replace:true, ...})` failed in DSH with `tool "line_create" returned invalid output: value is not lossless JSON`.
- Cause: each batch item copied `lifecycle` from the create/replace result; the replace path has no `lifecycle` field → `undefined`, which DSH rejects as non-lossless JSON. **The operations themselves had already been applied** (rebind/title events persisted); only the return value failed validation.
- Fix: normalize each batch item to JSON-safe values (`sessionId/role/title/lifecycle` default null, add `replaced:true|false`), no undefined.
- New regression test: batch replace output round-trips through JSON with no undefined values.
- No DB migration, no protocol change.

## 0.11.0-25 (internal build, included in 0.11.0)

### Token metrics now use totalTokens (input + output + cache) (S5i)

- Sampling reads DSH's `tokenUsage` projection (uncachedInputTokens / outputTokens / cacheReadTokens / cacheWriteTokens) and records **totalTokens = uncached input + output + cache read/write**; the token_sample detail keeps every bucket.
- `line_metrics.tokens` now defaults to totalTokens: top-level `total/today/window/perDay[]` are total tokens; new `outputTotal/todayOutput/windowOutput/perDayOutput`, `inputTokens/cacheReadTokens/cacheWriteTokens`; per-line entries expose both buckets and totalTokens.
- Board cost / per-line cost / per-day token charts read totalTokens; sampling dedupe compares all buckets.
- docs: AI-USAGE updated (totalTokens is the DSH-basis number; output alone is not total cost).
- No DB migration, no protocol change, read-only.

## 0.11.0-24 (internal build, included in 0.11.0)

### Batch line creation + sampling-short display + token basis (S5h)

- `line_create` accepts batch `lines:[{label,role?,title?}]`: create many lines in one call, returning `{created,skipped,failed,counts}`; existing labels are skipped and per-item failures do not abort the batch. Reduces manager model steps during setup (each step re-sends context, the dominant part of DSH total tokens).
- Board cost card: when token samples < 2, "today / last 7 days" show **sampling not ready**, plus cumulative decodeTokens (previously 0k looked like no spend).
- docs: AI-USAGE adds the batch example and the token basis note — decodeTokens counts output tokens only; DSH total (input + cache) measured 30–80× larger (clean env: manager session 64 steps, output 71,400, cacheRead 5,758,848, total 5,916,491).
- No DB migration, no protocol change, read-only.

## 0.11.0-23 (internal build, included in 0.11.0)

### line_init_team parameter fix + decision status (S5g)

- Fixed: when `line_init_team({teamRoot, teamName})` received both, teamRoot won and teamName was ignored, flattening files into the parent dir (agents had to "generate then mv", triggering the DSH read-before-overwrite error chain). Now teamRoot is the parent and teamName the subdir; passing only one behaves as before.
- `decisions/*.md` supports an optional `## 状态` section (e.g. 已采纳); the board's "needs decision" card lists pending items only, processed items are counted but not shown as pending; the pending KPI is corrected.
- docs: AI-USAGE adds the parameter rule and the decisions convention (do not put setup audit notes under decisions/); TEAM-WORKSPACE documents decision status.
- No DB migration, no protocol change, read-only.

## 0.11.0-22 (internal build, included in 0.11.0)

### Board per-line chart includes manager + low-token setup docs (S5f)

- The data/cost "per-line tasks / messages / cost" chart now includes the **manager** line (previously DATA.agg excluded it); "messages" is counted per line from team-board.messages (from/to) instead of always 0.
- `docs/AI-USAGE.md` adds "low-token team setup": pass `bootstrap:false` on line_create (measured ~65k tokens saved for 8 lines), one `line_status` only, no metrics/board calls during setup, use low reasoning/cheap model for mechanical setup.
- No DB migration, no protocol change, read-only.

## 0.11.0-21 (internal build, included in 0.11.0)

### Docs: agent usage manual v2 (S5e)

- Rewrote `docs/AI-USAGE.md`: five-step team setup (teamName required; TEAM.md and charter sections), board guide (start command, five views, version source, data sources and unavailable-state rules, `status --json`), tool table, key rules, **common error codes → next step**, acceptance checklist, and doc index.
- Aligned with the 0.11.0-20 board behavior (real data, plugin version badge, empty task state is real).
- Docs only; no code behavior change; no DB migration, no protocol change.

## 0.11.0-20 (internal build, included in 0.11.0)

### Board detail fixes (S5d-3)

- Overview goal card restores the "from TEAM.md" badge (title and badge are separate nodes now); progress bar reflects real task completion (0 when no tasks).
- Cost view "per-line cost" includes the manager line (previously only 8 role lines; manager's 21k tokens were not shown).
- The rest is the same as 0.11.0-19 (high-fidelity UIUX unchanged, real data).

## 0.11.0-19 (internal build, included in 0.11.0)

### Board static slots and asset fix (S5d-2)

- Fixed the missing static data slots in 0.11.0-18: brand/plugin-version badge, overview goal card, KPI numbers, org plan/cadence, data time, cost KPIs, footer version now bind to real data.
- Fixed the ECharts asset path: the prototype referenced `echarts.min.js` but the board server only serves `/vendor/echarts.min.js`, so data/cost charts were blank; now uses `/vendor/echarts.min.js`.
- High-fidelity layout/components/interactions unchanged; no DB migration, no protocol change, read-only.

## 0.11.0-18 (internal build, included in 0.11.0)

### Restore high-fidelity UIUX + real-data adapter (S5d)

- **Restored** `web/board.html` to the approved high-fidelity prototype (layout, components, interactions, themes unchanged): overview, org (chart/tree/search/retired), tasks, data (ECharts), cost, docked detail drawer, mobile sheet, light/dark.
- Rewrote the data adapter: keeps the prototype's `DATA` render model, synchronously clears demo data, then fills real data from `/api/live` + `/api/team-board` + `/api/team-metrics` + `/api/health` and re-renders (team goal/org/tasks/data/cost/decisions/handoffs/charters).
- Demo static copy replaced with real data slots (topbar/overview/org/data/cost/footer); the "UIUX demo" footer wording is removed; footer shows the plugin version.
- Missing data renders as "no data / unavailable / not collected"; if an API fails the page stays in the empty state (fail-closed).
- Removed the substitute hacks (`showOrg` view replacement, TreeWalker text patches).
- No DB migration (schema v14), no protocol change (0.4), read-only.

## 0.11.0-17 (internal build, included in 0.11.0)

### Footer version fix (S5c-4)

- The footer now prints the raw `/api/health.version` value instead of concatenating `0.11.0-<suffix>` (that only worked for 0.11.0-x and would be wrong for the next version).
- The rest is the same as 0.11.0-16 (topbar/footer show the plugin version explicitly).

## 0.11.0-16 (internal build, included in 0.11.0)

### Board shows plugin version (S5c-3)

- Topbar badge now reads "插件版本 v0.11.0-16" (sourced from `/api/health.version`); footer shows the plugin version too.
- Note: 0.11.0-15 already had a version badge (v0.11.0-15); this release only makes the label explicit and shows it in two places.

## 0.11.0-15 (internal build, included in 0.11.0)

### Board metric alignment (S5c-2)

- Overview "members" now uses the official task-board projection (`team-board.members`) instead of showing "9 lines / 0 members" side by side.
- Data view shows both "official members (snapshot)" and "team-board members" so source differences are visible, never merged.
- The rest is the same as 0.11.0-14 (pure data-driven board, real charters, official task projection, gates).

## 0.11.0-14 (internal build, included in 0.11.0)

### Board real-data fix (S5c)

- Fixed the inline adapter syntax error in `web/board.html` (`mapLive` brace mismatch) that prevented the data mapping from running and left prototype demo content on the page.
- Removed all prototype demo data (`DATA.missions`, etc.); the five views are now pure data-driven from `/api/live` + `/api/team-board` + `/api/team-metrics`; missing data renders as unavailable / not collected.
- Line detail reads real `charters/<label>.md` sections (positioning/responsibilities/outputs/quality/boundaries/collaboration/dispatch) and header fields; no demo-charter fallback.
- Tasks view shows the official task projection (shows "no tasks" when empty); no prototype tasks.
- Data/cost views consume `team-metrics.json` task/message/token estimate trends (session-level estimate, not billing).
- New gate `scripts/check-board-scripts.mjs` (inline script syntax + demo-data residue + write-API check) wired into `npm test`.
- `/api/health` now exposes `version`; the board version badge is no longer hardcoded; `/api/live` teamWorkspace line entries add `header`/`missingSections` (additive).
- No DB migration (schema v14), no protocol change (0.4), read-only.

## 0.11.0-13 (internal build, included in 0.11.0)

### Team workspace and board (S5)

- New optional teamRoot: read-only registry.json, charters, TEAM.md (goal/summary/plan/cadence), decisions/*.md; missing fields show not collected/unavailable, never invented.
- New manager-only tool line_init_team (tool count 25->26): idempotent init/merge of TEAM.md, manager/line charters, decisions README, registry; no overwrite by default.
- Zero-config manager defaults to role 负责人; manager charter states manage-only (no execution), resource coordination, goal extraction and TEAM.md updates.
- Board rewrite: overview/org/tasks/data/cost, docked detail drawer, default team goal, decision detail, L1/L2/L3 org, handoff chain, history, ECharts, visible-only polling (10s default, adjustable, ETag).
- status --json adds teamWorkspace/teamGoal/decisions.
- No DB migration (schema 14), no protocol change (0.4).

## 0.10.0 (2026-11-10)

### Evaluation (S3c, report only)

- `team.yaml` (G9), line grouping (G13), read-only status API (G11): **not implemented in 0.10.0**; rationale and triggers live in the internal evaluation (EVALUATION-0.10.0-S3c). 0.10.0 is scoped to S3a + S3b.

### Idle hibernation: hibernate / line_wake (S3b)

- New lifecycle value `hibernating` (distinct from `retire`): stops the delivery loop, releases the lease, keeps Session/history; **both inbound delivery and outbound sends return `LINE_HIBERNATING`** (no queuing, no auto-wake).
- New manager-only tools `line_hibernate` / `line_wake`; `line_wake` re-acquires the lease and resumes delivery on the same Session.
- `retired` lines cannot be woken; `rebind`/`replace` require a wake first.
- Rollback to 0.9.0: hibernating lines are treated as non-active (loop skipped); a human must set lifecycle back to `active` (runbook noted).

### Daily token trend (S3a)

- Token sampling: every `tokenSampleMs` (default 60s) each line's cumulative `decodeTokens` is written to `line_events` (action=`token_sample`, detail=JSON); **no DB migration** (reuses the existing table/index).
- `line_metrics.tokens` gains top-level `total` / `today` / `window` / `perDay[]` / `perMessage` / `samples` / `sampleIntervalMs` / `windowDays` / `timezoneOffsetMinutes` / `basis`, and per line `byLine[].decodeTokens` / `today` / `window` / `ratePerMinute` / `samples` (estimate, not billing; session-counter resets count as 0).
- Sampling optimizations: unchanged values write no new sample; `tokenRetentionDays` (default 30) prunes old `token_sample` events hourly.
- Fix: `line_handoff` is no longer crowded out by `token_sample` events (events filter samples; `oldSessionId` uses the latest rebind).
- Docs: AGENTS config/tool tables note `tokenSampleMs`/`tokenRetentionDays` and the token trend fields; basis documented as "session-level sampling, estimated".

## 0.9.0 (2026-11-10)

### Protocol (S2a)

- Envelope gains `protocolVersion` (`0.4`); legacy messages are treated as `0.3` (compatible).
- Version negotiation: different `major` rejected (`LINE_PROTOCOL_MISMATCH`); a newer `minor` ignores unknown fields.
- Messages gain a `protocol_version` column; schema **13 -> 14** (additive, old rows default `0.3`).
- `claim()` does not deliver major-incompatible messages: marks them `failed` with `last_error=LINE_PROTOCOL_MISMATCH` plus an event (queryable, redeliver/purge available).
- Tool outputs expose `protocolVersion` (`line_send` / `line_inbox` / `line_messages`).

### JSON Schema and conformance (S2b)

- `schema/envelope.v0_4.json`: wire envelope JSON Schema (`additionalProperties: true`; `kind`/`ccManager` optional; legacy envelopes without a version field accepted).
- `schema/message.v0_4.json`: **messages table row model** (snake_case, required matches real columns); row ↔ envelope mapping via `lib/protocol.js` `toEnvelope(row)`.
- `conformance/`: language-agnostic cases (**7 groups / 25 cases**: valid, missing fields, invalid address, major mismatch, newer minor with unknown fields, legacy without version, invalid types) plus README.
- `test/conformance.test.js`: in-repo validator running 25 cases; `test/schema-live.test.js`: **real DB rows and toEnvelope output** validated against the schemas (F3 implementation path); `test/snapshot-version.test.js`: team-board / team-board.<line> / team-metrics snapshots carry `protocolVersion`.
- The published package `files` includes `schema/` and `conformance/` so external implementations can self-test.
- Verification-driven fixes: `ccParent`→`ccManager`; malformed `protocol_version` no longer stalls a claim batch; real v13→v14 migration test; conformance gains `g-invalid-types`.

### Capabilities and transport (S2c)

- `lib/capabilities.js`: `probeCapabilities(ctx)` three-state table (true/false/null) plus `requireCapability` (missing `session.create` -> `LINE_CAPABILITY_MISSING` with a hint).
- `line_status` returns `capabilities`; when an **explicit** `workspace` is requested but the registry is missing, `line_create` falls back to cwd and returns `workspaceFallback: registry-unavailable` instead of failing wholesale (without an explicit workspace request, cwd is used silently).
- New `memory` transport (in-memory SQLite): proves the transport seam is swappable and makes tests instant (no pretend second engine).
- Snapshots (team-board/team-metrics) carry `protocolVersion`; consumers ignore unknown fields (F7).

> Next train (protocol hardening) plus the **documentation optimization** folded into it: readable for humans, precise for AI (no behavior change). Docs-only changes are not released on their own (same rule that cancelled 0.7.1).

- README (both languages): add a **Quick Context** block for AI assistants (runtime/storage/entities/hard constraints/zero-config/delivery semantics/entry points); turn "when to use it" into a **decision table** (choose lines / don't, pointing to the official Agent Teams plugin); add an **ASCII directory tree** to the architecture section (parseable by AI, not only Mermaid/screenshots).
- Add root `AGENTS.md`: the machine-facing operation contract (config semantics and defaults, 22 tool contracts and permissions, `line_status` field table, MUST/MUST NOT, hallucination checklist); linked from both READMEs.
- Docs gate gains **C13**: checks `AGENTS.md` against code (tool count/unknown/missing tools, schema version, Node/DSH ranges, config keys, relative links) — changing code without updating AGENTS.md fails the gate.

## 0.8.1 (2026-11-10)

> Packaging self-containment patch: **no behavior change**; it only lets the published package run its own verification gates (DEC-18/19: no new features).

### Non-breaking

- `package.json files` now includes `scripts`: the published package ships `business-smoke.mjs`, `check-docs-consistency.mjs` and `check-bento-alignment.mjs`, so post-release verification needs no copy from the repo.
- Version 0.8.0 → 0.8.1; no code behavior change, no schema change.

### Breaking

- None.

## 0.8.0 (2026-11-10)

> User decision 2026-11-10: no separate 0.7.1; docs fixes are folded into this release; **ship as soon as dev+tests (including business tests) are done, no fixed window**. Release execution is scheduled by the commercialization line and performed by github-maintenance-line.

### Documentation fixes (landed; folded from the former 0.7.1 candidate)

- Fix the 0.6.6 gate wording: the `check-bento-alignment` script exists but in the **lions repository**, not in this package and not part of `npm test` (cross-repository reference); the 0.7.0 GitHub Release notes were corrected too.
- AGENT-TEAMS (both languages): task-tree parent/child relations are projected by the lines layer (`parentTaskRef` → `parentTaskId`); the board field table now lists `parentTaskId`.
- PHILOSOPHY (both languages) glossary: map L1/L2/L3 to manager line / role line / official team (department / department team).
- README (both languages): "UIUX 0.6 bento rules" → "the UIUX line's Bento spec (DESIGN-SPEC §11)".

### Visibility and remediation (S1)

- `message_events` (append-only message-level event stream) + schema **v13** (additive; older DBs get the table automatically).
- `line_messages({ line?, states?, since?, limit? })`: query by state (including `failed`/`expired`) with `counts.byState`; the manager may query any line.
- `line_trace({ messageId })`: full lifecycle timeline (state/time/attempt/actor/error).
- `line_redeliver({ messageId, to?, resetAttempts? })`: manager only, `failed`/`expired` only, may retarget another line of the same agent, writes an audit event.
- `line_purge({ before, states?, dryRun? })`: manager only, `before` required, `dryRun` defaults to true, terminal states only, writes a `purged` event before deleting.
- `ackTimeoutMs` (default 600000): overdue `delivered` messages are flagged and counted (`line_metrics.messages.ackOverdue`), **never auto-redelivered** (preserves I2).
- CLI `doctor`: reports `health { failed, expired, ackOverdue }` plus next-step hints; `tail --line` shows every state.
- New in-package gates: `scripts/check-bento-alignment.mjs` (9 checks) and `scripts/check-docs-consistency.mjs` (11 checks), both wired into `npm test`.
- Crash-injection test `test/crash-injection.test.js`: kill -9 ×100 converges with zero unexplained messages.
- Details: `dsh-agent-lines-internal/DESIGN-0.8.0-S1-2026-11-10.md` and `TRAIN-0.8.0-2026-11-10.md`.

## 0.7.0 (2026-11-10)

This release is a **design-constitution release**: no behavior change.

### Breaking

- None.

### Non-breaking

- Add `docs/PHILOSOPHY.md` / `docs/PHILOSOPHY.en.md`: design philosophy, the pivot (label + sessionId), invariants I1–I7, five tradeoffs, non-goals, evolution rules, glossary.
- Add `docs/KNOWN_ISSUES.md` / `.en`: design boundaries (B1–B8), known gaps (G1–G9, with target versions), known traps (K1–K8), and what to include in a report.
- Add `docs/DELEGATION-POLICY.md` / `.en`: delegation policy v1 for **should the role line do it or open an internal team** (7 dimensions, A/B rules, `subteamPolicy` semantics, standard steps, update loop).
- README/AGENT-TEAMS (both languages) explain the three levels after integration and "who does the work".
- README (both languages) gains a "Design philosophy" section; the docs site nav and footer link to it.
- CHANGELOG now separates breaking and non-breaking changes.

### Corrections to earlier wording

- The read-only board cut **already shipped in 0.6.6** (see the 0.6.6 entry); 0.7.0 no longer declares it again.
- The docs site linked to a `v0.7.0` Release that did not exist; it now points to `releases/latest`.
- README "Limitations" no longer claims "no handover" (handoff / rebind / replace exist since 0.3.6); status version `0.3.x` → `0.7.x`.
- The 0.6.6 entry claimed a "check-bento-alignment gate": the script **does exist**, but in the **lions repository** (`lions/scripts/check-bento-alignment.cjs`), not inside this plugin package and not part of `npm test` (`test/*.test.js`) → for the plugin release it was a **cross-repository reference**, not reproducible. Reworded; shipping an in-package gate wired into `npm test` is now a 0.8.0 item.

## 0.6.6 (2026-11-10)

- Rebuild the web board to the UIUX 0.6 eight-rule bento layout.
- Org tree + overview/tasks/department/communications/metrics views; fixed slots; equal-height rows; inner scrolling; data-level; breadcrumbs.
- The read-only board cut **ships in this version** (0.7.0 does not declare it again).
- Add the browser E2E script `test/uiux-board-e2e.mjs` (standalone, requires playwright, not wired into `npm test`).

## 0.6.5 (2026-11-09)

- Web board adds local manager actions: send message, approve/reject pending, handoff.
- Actions require x-board-token; still localhost-only; read-only without token.
- No hard subteam enforcement; hard limits wait for official API.

## 0.6.4 (2026-11-09)

- Add built-in read-only web board: dsh-agent-lines board.
- Defaults to 127.0.0.1:4090; reads team-board.json / team-board.<line>.json.
- Org/task view and department drawer; no write API; not public by default.

## 0.6.3 (2026-11-09)

- Add line_metrics: manager-only read-only data board.
- Current task/line/team counts; message kind/state and daily trend; per-line current tokens.
- Explicitly no official task timestamps or per-task tokens; no invented trends.

## 0.6.2 (2026-11-09)

- Add line_communications: manager-only read-only communication board; filter by line/task/kind/state.
- Explicitly does not expose official internal sub-agent private messages.
- Read-only; no message state change.

## 0.6.1 (2026-11-09)

- subteamPolicy (auto/ask/never) and maxMembers message fields; schema v12.
- line_team_board tasks expose subteamPolicy/maxMembers.
- line_department_board adds subteamAudit (members/tasks/policies/maxMembers/overLimit).
- Records/shows/audits only; does not block official spawn.

## 0.6.0 (2026-11-09)

- line_department_board: lazily read a line's official team (lead/members/tasks/summary/messages).
- line_team_board lines[] adds officialTeamLead/officialTeamAvailable/deptSummary.
- line_send adds parentTaskRef; schema v10; parentTaskId projection for the task tree.
- Read-only; no merging into the parent task board; no task writes.

## 0.5.1 (2026-11-09)

- line_team_board writes a host snapshot at DSH_HOME/agent-lines/team-board.json (0600, atomic replace).
- Board contract adds messages[], quality[], team, approval detail, deliveries, schemaVersion, epoch-ms generatedAt.
- The manager refreshes it by calling the board; no user export/config.

## 0.5.0 (2026-11-09)

- Add line_team_board: manager-only read-only board that auto-reads ctx.agentTeams.listTasks/listMembers + lines.db.
- Auto maps teammate name/role to lines; unlinked when missing; no user export/config.
- available=false when Agent Teams is unavailable or the manager is not a member.
- line_send adds taskRef, linking messages to Agent Teams tasks; schema v9 additive.
- Read-only; no task/message writes; no manager turn.
- Docs: docs/en/AGENT-TEAMS.md + static board example.

## 0.4.1 (2026-11-09)

- Fix F1: after line_create replace / line_rebind, the new line did not re-acquire a lease, leaving it offline and messages queued until restart.
- Regression test: the replaced line must have a live lease.
- No schema change; 0.4.0 kinds/approval/docs/landing unchanged.

## 0.4.0 (2026-11-09)

- Message governance: line_send adds kind (info/request/task/alert) and ccManager; a non-manager task becomes pending_approval and is delivered only after line_manager_ack.
- Schema v8: messages.kind/cc_manager/approval_state/approved_by/approved_at; additive migration.
- Added line_manager_ack (approve/reject).
- line_observe shows kind/ccManager/approvalState; pending tasks do not enter the target inbox.
- README is team-agnostic; GitHub Pages is rewritten for beginners (DSH-assisted install, novel/video/dev scenarios, restart handoff card).

## 0.3.9 (2026-11-09)

- Added read-only line_observe: a manager feed of cross-line messages without prompts or state changes.
- Added CLI observe --json.
- README now documents version-by-version business scenarios; fixed line_handoff version (0.3.7).
- No schema change; line_send semantics unchanged.

## 0.3.8 (2026-11-09)

- line_status / line_list expose activity: turns/steps/decodeTokens/level/lastActivityAt.
- activityLevel is an activity proxy, not a context-window percentage; DSH does not expose context usage.
- Remains compatible with the 0.3.6/0.3.7 lifecycle/title work.
- Tests 35/35 pass.

## 0.3.7 (2026-11-09)

- Added line_handoff: structured handoff snapshots (JSON/Markdown), no model call.
- line_status / line_list now expose lifecycle/title/generation/pending/lastActivityAt/oldSessionId.
- rebind sends a noReply handoff notice to the new line; replace reuses the onboarding message.
- list --json can feed an external dashboard; added examples/dashboard notes.
- Tests 33/33 pass.

## 0.3.6 (2026-11-09)

- Added line lifecycle: line_retire, line_rebind, line_create replace:true, line_rename.
- Schema v7: lines.title/lifecycle/generation/rebind_at/rebind_from + line_events audit; additive migration from v6.
- Backlog migration: queued/claimed migrate; delivered/acked are never re-delivered; migrate:none fails closed when backlog is non-empty.
- Persistent titles: line_create/line_rename write lines.title and survive restarts.
- Tests 32/32 pass; existing 0.3.5 behavior unchanged.

## 0.3.5 (2026-11-05)

- Integrated P0/P1 bootstrap: line_create queues an onboarding message by default, adds bootstrapOnCreate, and line_status/line_list expose materialized / visibleInSidebar / bootstrapQueued.
- Kept the 0.3.4 docs and wording; README bootstrap notes were added manually on top of 0.3.4, not overwritten from the older local tree.
- No schema change; remains v6.

## 0.3.4 (2026-11-05)

- Removed the conflicting suggestion that one-off subtasks should use subagent / Agent Teams.
- The plugin is positioned for long-running, multi-role teams that need durable messages; one-off subtasks are left to the user's DSH-native choice.
- Synced the npm package and Release artifact; no runtime behavior change; schema remains v6.

## 0.3.3 (2026-11-04)

- Scenario-first landing page: hero, three cards, four-step real usage, first-use claim prompt, restart note.
- Landing page and social-preview are now included in the npm package and GitHub Release artifact.
- No runtime behavior change; schema remains v6.

## 0.3.2 (2026-11-04)

- Zero-config bootstrap: with no plugin config, start one unbound manager line; a root Session can call line_claim_manager to bind itself.
- Default DB path follows DSH_HOME; without it, still ~/.dsh/agent-lines/lines.db.
- README now requires a DSH Web restart after install/update; explicit manager/worker config is optional.
- No schema change; remains v6.

## 0.3.1 (2026-11-04)

- README is now user-first: scenarios and install come first; technical details are later.
- Added install.sh, which picks the DSH Web profile automatically and verifies agent-lines.
- The npm 0.3.1 package now carries the same bilingual README and install docs as the public repo.
- No runtime behavior change; schema remains v6.

## 0.3.0 (2026-11-04)

- Transport seam (`transport: sqlite` default).
- `line_create` resolves the manager workspace and passes `workspaceId`, so created lines are attached to the workspace instead of "Ungrouped"; optional `workspace` argument for an existing workspace.
- `line_move_workspace` attaches an existing line Session to a workspace whose path matches its cwd.
- Echo guards: self-send disabled by default, 5s default dedupe window, `maxReplyDepth` (default 8), `noReply` messages, and hop/root metadata.

- Read-only `line_status` visible to every Session, including unbound ones.
- `dsh-agent-lines claim --line manager --session <id>`: writes a durable claim request; the running plugin rebinds the manager line without a restart.
- `manager_bindings` persistence: the claimed manager Session survives a restart even when the profile config still names an older Session.
- Startup validates configured Sessions via `sessionPersistence.stat`; missing Sessions stay unbound instead of appearing online.
- `line_claim_manager` global tool: a live root Session can bind itself with `confirm: "bind-manager"`; CLI claim remains the fallback.
- `allowClaim` config gates claim polling (default false).
- Schema v6: `claim_requests`, `manager_bindings`, and message `hop`/`no_reply`/`root_message_id`.

## 0.2.0 (2026-11-04)

- Multi-line support in one DSH process: `lines[]` config, Session→line mapping, per-line delivery loops and per-agent prompt sections.
- `line_create` for the configured manager line (`allowCreate`, `createFrom`): creates an ordinary DSH Session in the manager's cwd and registers it as a line.
- Idempotent creation by label (`created:false`) and `maxLines` bound (default 16).
- `role` and `created_by` columns with automatic migration; managers restore their created lines on startup.
- Legacy single-line config (`line`/`sessionId`) remains supported.
- Line tools are scoped to bound Sessions; unbound chats no longer see them.
- Process-exit lease release reduces `LINE_LEASE_HELD` after a fast restart.

## 0.1.0 (2026-11-04)

- First MVP: local SQLite line registry and durable message queue.
- Owner-process delivery through `ctx.sessionController.prompt` with `requestId` idempotency.
- Leases, heartbeats, stale-claim recovery, exponential retry, TTL.
- Tools: `line_list`, `line_send`, `line_inbox`, `line_ack`.
- CLI: `list`, `send`, `inbox`, `ack`, `doctor`, `tail`.
- Explicit `delivered` vs `acked`; at-least-once with effectively-once Session log semantics.
- Local filesystem check (NFS/CIFS/SMB/FUSE refused).

Not included: HTTP transport, Web UI, Postgres adapter, automatic process wake.