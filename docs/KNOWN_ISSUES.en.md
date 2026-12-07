# Known issues and boundaries

English | [中文](KNOWN_ISSUES.md)

> This file lists **what is known to break** and **what is deliberately not built**.
> Writing it down is not weakness: it lets users plan ahead, lets issues cite it, and lets upgrades be evaluated.
> Design rationale: [PHILOSOPHY](PHILOSOPHY.en.md). Operations: [DEPLOY](DEPLOY.en.md).

## 1. Design boundaries (not bugs, will not be "fixed")

| # | Boundary | Detail |
|---|---|---|
| B1 | One plugin instance serves one manager/team | Running several teams inside one DSH process is unsupported; a separate profile/DB is a workaround, not the product model |
| B2 | One DSH Session has one writer | Opening a line's Session from another DSH process (e.g. the main Web UI) yields `session/writer-held`; the message eventually fails after the retry budget |
| B3 | No cross-machine, no active-active | Local SQLite + local lease (PHILOSOPHY T3) |
| B4 | No process isolation, no in-plugin policy sandbox | Permissions belong to DSH itself (`agentPreset` / tool allowlists) |
| B5 | No static encryption, no sender signatures | Data at rest relies on full-disk encryption; peer content is prompt-level mitigation, not a hard boundary ([SECURITY](SECURITY.en.md)) |
| B6 | Network filesystems unsupported | Databases on NFS/CIFS/SMB/FUSE are rejected with `LINE_NETWORK_FILESYSTEM` |
| B7 | `maxLines` (default 16) is a deployment-level cap | Not a per-line/per-task hard limit; the DSH official Agent Teams plugin (built into DSH) exposes neither per-line caps nor a pre-spawn interception API |
| B8 | Read-only fusion with the official board, no write-back | PHILOSOPHY T5 |

## 2. Known gaps (pending, with target version)

| # | Gap | Symptom / impact | Plan |
|---|---|---|---|
| G1 | ✅ Closed in **0.8.0**: `failed` / `expired` invisible to agent tools | `line_messages` by state and `line_trace` timeline | 0.8.0 |
| G2 | ✅ Closed in **0.8.0**: no `line_redeliver` / `line_purge` | Provided (purge defaults to dryRun, requires before) | 0.8.0 |
| G3 | ✅ Closed in **0.8.0**: `delivered` has no ack timeout | `ackTimeoutMs` flags and counts only (`line_metrics`); never auto-redelivers | 0.8.0 |
| G4 | ✅ Closed in **0.8.0**: no message-level event stream | `message_events` (schema v13) + `line_trace` | 0.8.0 |
| G5 | ✅ Closed in **0.9.0**: no `protocolVersion` in the envelope | Envelopes carry `protocolVersion` (0.4); major/minor rules in PROTOCOL "Version negotiation" | 0.9.0 |
| G6 | ✅ Closed in **0.9.0**: protocol not machine-checkable | `schema/envelope.v0_4.json` + `schema/message.v0_4.json` + `conformance/` (7 suites / 25 cases, runnable from any language) | 0.9.0 |
| G7 | ✅ Closed in **0.9.0**: no DSH capability probing | `line_status.capabilities` (three-state) + `LINE_CAPABILITY_MISSING` + workspace degradation; version range not widened | 0.9.0 |
| G8 | Partially closed (0.10.0 S3a+S3b): no cost controls | Daily deltas/rates (`line_metrics.tokens`, estimated) and **idle hibernation** (`line_hibernate`/`line_wake`, three states) are shipped; **budget caps are still missing** | 0.10.0 (S3a deltas/rate + S3b hibernation shipped; budget under evaluation) |
| G9 | Team shape is not a file artifact | Teams are generated in conversation; not reproducible, reviewable, or portable | 0.10.0 evaluation (`team.yaml`, must respect I5: validate, never intercept) |
| G10 | Real context usage is unavailable | Only an activity proxy (turns/steps/lastActivityAt); DSH does not expose per-Session window occupancy, and we never fake a percentage | **Blocked** on DSH; surfaced as soon as 0.9.0 capability probing finds it |
| G11 | Partially closed: snapshots carry `schemaVersion` + `protocolVersion` and fields are additive-only (0.9.0 F7); **no read-only status API yet** | Consumers still read snapshot files | 0.10.0 evaluates a read-only status endpoint |
| G12 | ✅ Closed in **0.15.2**: message priority (queue jumping) shipped behind `priority.enabled` (default off) | By default the queue stays time-ordered (byte-identical to 0.15.1); when explicitly enabled, urgent/aged messages may jump ahead with bounded normal starvation (**self-DB only**: G12-c round form; end-to-end depends on external P1 ticket D914 and stays "pending re-verification"; two-state gates G12-a..g plus reverses) | 0.15.2 (B2, D1013: default off; PROTOCOL ordering sentences changed in the same batch) |
| G13 | No line grouping / subteam labels | The department view expresses hierarchy, not cross-cutting groups like "production/QA" | 0.10.0 evaluation |
| G14 | ✅ Closed in **0.8.1**: the published package did not ship its own verification gates | 0.8.0's `files` omitted `scripts/`, so business-smoke and the two gates were not inside the package | 0.8.1 adds `scripts` to `files` |
| G15 | `line_wake` ignores live (fake wake) / `line_send` ignores target live (silent queued) | when the session is not running, `line_wake` returns `already:true` and does nothing (`lib/index.js:475`), and `line_send` still returns `queued` while the message is never processed (`lib/store.js:345-360`) — measured to cause **21.4 hours** of silent pipeline stall | **0.14.4 P7** (criteria J-W1~J-W4, with reverse checks; evidence in `docs/FIELD-REPORT-0.14.2-ISSUES.md`) |

## 3. Known traps (usage and operations)

| # | Trap | Handling |
|---|---|---|
| K1 | No `line_delete` | Creating lines leaves durable rows; tests leave real data. Use a separate `--db` for tests |
| K2 | A blank Session is hidden from the sidebar until its first turn | Since 0.11.0 `line_create` always bootstraps and waits for `blank=false`; per-call `bootstrap:false` is ignored; only deployment-level `bootstrapOnCreate:false` keeps a line hidden |
| K3 | `line_create` may succeed while `attachSession` fails, leaving an orphan Session | The error carries `detail.sessionId`; nothing is deleted automatically |
| K4 | Duplicate labels cannot be recreated | `line_create` returns `created:false`; use `line_create({ replace: true })` / `line_rebind` |
| K5 | `inactive` does not mean offline | It only means no turn is currently running; a message wakes the line |
| K6 | Deleting a Session kills the line | Messages then fail permanently (`session/not-found`) |
| K7 | Opening a line's Session in another DSH process | `session/writer-held`; close that view or give the line a dedicated Session |
| K8 | Users who patched 0.3.5 locally | Title renaming was patched into `lib/index.js`/`lib/tools.js`; 0.6.x ships `line_rename`, so the patch can be reverted |
| K9 | MACS client local spool may replay messages that are already terminal on the platform | Entries whose platform `delivery_status=read/expired/deleted` **must be dropped, never injected** (query platform status by mid before replay; drop if unknown). Root fix lives in `packages/lions_client` (owner=macs-backend-2); the plugin does not implement it | Gate: `node scripts/check-spool-replay-age.cjs` (in the **lions repo**, not this repo); mark "fixed" once the client ships the fix |
| K10 | `line_wake` falsely succeeds and messages pile up silently when the session is not running (P1-A / P1-B) | **Symptom**: `line_list` shows `live=false` with `pending>0` (`status` still reads online, which is misleading); `line_wake` returns `already:true` without starting the session and pending does not drop; `line_send` still returns `queued`. **Self-help**: two steps — `line_hibernate` then `line_wake` (forces the delivery loop to restart). **Real fix**: 0.14.4 P7 |
## 4. How to report a problem

Include all four; missing one makes triage hard:

1. Versions: plugin + DSH + Node;
2. Site: `dsh-agent-lines --json doctor` and `dsh-agent-lines --json list` output;
3. Message: the message id (`msg_...`) and its current state;
4. Expected vs actual, in one sentence.

For failed messages (until G1 is fixed): `dsh-agent-lines --json tail --line <line>` lists every state for that line.

## 5. Related documents

| Document | Content |
|---|---|
| [PHILOSOPHY](PHILOSOPHY.en.md) | why it is designed this way, invariants, non-goals |
| [DEPLOY](DEPLOY.en.md) | deployment, writer conflicts, operations |
| [PROTOCOL](PROTOCOL.en.md) | message state machine and error codes |
| [SECURITY](SECURITY.en.md) | trust model and "what we do not do" |

## 6. Naming drift (known boundary since 0.12.0)

- DSH sidebar titles can be renamed manually and may drift from the DB title / charter header; the plugin cannot read sidebar titles today, so this is a **documented convention only**; the read-only titleCheck API lands in 0.13.
- The board reads only the DB and charters: it can show registry-vs-title mismatches but not sidebar drift.

## 7. 0.13 backlog: five-block overview redesign

- The 0.12.0 board integration covers the L1.5 list in the tasks view, standalone work-item/member pages and four metrics; it does **not** include the five-block overview redesign (goal / plan / workflow / rhythm / L1.5).
- That redesign is planned for 0.13; the overview stays as-is until then.

## 8. 0.14 data gaps (explicit 未采集, never fabricated)

| ID | Gap | Current state / required fields | Suggested owner |
|---|---|---|---|
| D1 | work-items entity contract | /api/work-items is still a stub (available:false); needs id/title/status/stage/linkedRefs/sourceMessageId/planStartEnd. Sample data has been removed from the default view; the page now shows "未接入" (workItems contract v0.7). **Status: not in 0.15.2, moved to on-demand maintenance (2026-12-06 D992 P0 ruling)** | plugin (contract v0.7) |
| D2 | per-role agent ownership | team-board.members[] only has lead, no line/label ownership; needs a line field | macs/official projection |
| D3 | member-level runs / tokens | only per-line (session-level) sampling; must not be split per member; needs a member-level token projection | plugin + DSH projection |
| D4 | work duration / parallel semantics | no sampled duration or parallel-semantics field | plugin (sampling) |
| D5 | official L3 task view | official Agent Teams task API has no L3 view; snapshot-expiry rule: a team-board.json whose generatedAt is older than 24h must not show numbers — show "未采集（快照过期 · 最近更新 <date>）" explicitly | macs/official |
| D6 | task completion/cancel terminal state | no task-state field; only message-terminal approximation is possible today | plugin (contract v0.7) |
| D7 | 104 legacy reference snapshot | no usable 104 snapshot fixture (samples/104-* is static reference only) | uiux |
| D8 | receipts must carry taskRef verbatim | a receipt without taskRef is not aggregated by byTaskRef, so the board task disappears (user-reported 2026-11-24 09:33); receipts must carry taskRef verbatim | all lines (protocol) |
| D9 | legacy board keeps sample data | web/board-legacy.html:700-702 still holds 3 sample tasks; 0.14.2 removed it from the main path (default entry no longer routes here) — registered, not fixed in this version; D9 must not be used to excuse fake data on the default board2 path | plugin (0.15.x) |
| D10 | no central registry for criterion IDs | the same feature is referenced by several ID schemes (criteria C1–C9 / gate C17, C18 / views-smoke V numbers / the docs checks count), and the repo has no single "ID ↔ feature ↔ evidence" table: reconciliation can mistake C7.8 for C17, C7.7 for C18, or read the docs checks count (20/21/22) as a version difference. The criteria themselves are unchanged; this version only registers the risk in the docs | docs line (0.14.3 or a standalone docs item) |

> **D9 addendum (Lead 12:06, task E conclusion)**: `web/board-legacy.html` is a **human-authored reference baseline** — its only reader is the V10 criterion at `scripts/board2-views-smoke.mjs:41`, it has no writer, it entered the repo in 74b8368 ("S1 infra: legacy frozen"), and its measured sha256 matches the baseline (MATCH=true). So it is **not machine-rewritten**: no `git rm --cached`, no ignore rule, and the file itself is not modified.

### D6 message-terminal approximation semantics (must know)

- done / in-progress = message-terminal approximation, not task completion state: a task whose messages are all acked is treated as done; tasks with unconfirmed messages are in progress (merged from byTaskRef[].byState).
- Used for factual/approximate display on the data page, task history and work-item completion rate; it is not a task completion state and must not be used as an acceptance conclusion.
- Real task-state fields (D6) are required to replace the approximation.

### 0.14 new read-only fields (S1)

- /api/members: sessionId / agentId / instanceId / createdAt (from lines.session_id/agent_id/instance_id/created_at).
- /api/live: messages.byDay (all days) and messages.byLineDay (last 30 days per line per day; participation = from_line + to_line).
- Field whitelist test: body/text/token/prompt must not leak.

## 9. Design deviations 设计偏差登记 (DESIGN-DEVIATION)

> Intentional deviations from the prototype/upstream are registered here in one place (no separate parity file).
> The Criteria column points at the 0.14.2 acceptance criteria.

| 项 / Item | 偏差内容 / Deviation | 原因 / Reason | 批准人/日期 / Approved by, date | 判据引用 / Criteria |
|---|---|---|---|---|
| 5 KPI cards | the task page KPI grows from 4 (prototype) to 5 (adds "completed") | explicit user request, 2026-11-24 09:30 | user / 2026-11-24 | C6 (0.14.2) |
| No L1.5 samples in the default view | the overview L1.5 area shows 0 rows by default; samples appear only with ?demo=1 | user asked for "real data first, never fake it with samples" | user / 2026-11-24 | C1, C2 (0.14.2) |
| Three-element empty state | the "reason + next step + source" empty state is NOT landed in this round (batch B) | depends on the KPI definition (C6) and UIUX review; honesty first, actionability next | user / 2026-11-24 (pending) | C5 (0.14.2, not landed) |
| Site latest version differs from package.json during the candidate window | during the candidate window the working package.json version (0.14.2) intentionally differs from the site Latest version / market-index published latest (0.14.1): latest version means the published latest, so an unreleased version must not be labelled latest. In-site consistency is enforced by C14 (all 6 values equal) and consistency with the highest tag by C14b | semantic correctness outranks the version string must be identical everywhere; treating the 0.14.1 precedent (site changed before release) as a principle would be a lie (Lead re-ruled 2026-11-24 12:51) | Lead / 2026-11-24 | C14, C14b (0.14.2); the proposed C19 was withdrawn |
| Legacy shell still shows old copy on read failure | the frozen legacy shell (`?board=off`, explicit rollback switch) still renders 0.12.0 copy when data cannot be read, not satisfying 0.14.3 E5.2 (error block must include a failure reason >=6 chars) | frozen shell and E5.2 are mutually exclusive: changing it requires bumping the V10 baseline (d37baa83 -> new value), i.e. editing a 0.12.0 historical shell; not reachable by default | Lead / 2026-11-25T03:19 (ruling: E5.2 covers board2 only; legacy stays frozen) | E5.2 (scope: board2 pages) |
| D11 approval fields not integrated | the work item page renders only the "未接入 · D11" placeholder for approval; approver/time/decision have no data source | the platform does not expose an approval API (contract not implemented) — this is D11, not a read failure | list all three fields after the platform ships the approval API in 0.15; never show fabricated approval records | E2.1 / E3.3 |

## 10. Document errata (ERRATA)

> When a commit message and the repo docs disagree, record it here. History is immutable, so the record lives in docs and later readers are not misled by an old title.

| Type | Content | Date |
|---|---|---|
| Erratum | commit ba945cd title says "24 blocks"; actual is 31 (8+7+8+8, blocks.json md5 545a9b8a); title typo kept in history, recorded here | 2026-11-25 |

## 11. Known trade-offs (KNOWN-TRADEOFF)

> Items that are **knowingly incomplete** in this round, recorded so later readers do not mistake "not done" for "forgotten".

| Item | Content | Reason | Recorded | Review trigger |
|---|---|---|---|---|
| In-page seq equality not implemented | the e2e "load identity" covers only the **write side** `boardSeq` (monotonic, printed in INFO) plus the **page side** `DATA.boardAvailable` / `DATA.missions` readiness signal; there is **no** assertion that the in-page `DATA.boardSeq` equals the seq just written | the page side requires editing `web/board-legacy.html`, which is sha256-frozen (V10 "legacy frozen sha consistency"); Lead ruled B on 2026-11-26 07:06 — do not unfreeze the frozen shell (unfreezing turns V10 into a rubber stamp) | 2026-11-26 | (1) the V10 freeze is lifted (legacy shell unfrozen or retired) (2) the flake recurs and is judged related to load identity — either one reopens the discussion |
| Board page cannot self-heal after a data failure | `web/vendor/board2-core.js:720-726`: `load()` sets `state.loading=true` and never resets it, so one failed `/api/live` leaves the page degraded and the 30s auto-poll is a no-op; the e2e can only reload as a fallback (`INFO e2e board2 runtime not rendered, reload once and wait`) | resetting `state.loading` is a **product behaviour change**, out of scope for 0.14.3 (the empty-state contract batch); raised to the Lead for a decision | 2026-11-26 | the Lead approves a product-side fix, or it is taken into 0.14.4 |
