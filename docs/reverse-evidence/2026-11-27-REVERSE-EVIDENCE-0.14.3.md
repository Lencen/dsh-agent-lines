# 反向验证证据台账（dsh-agent-lines，Lead 现跑，2026-11-27）

被测版本: 0.14.3
被测树 sha: 1cd436c（0.14.3 交付锚 5ae705c2…/150）


> 每行都是**实测**记录；没有实测的行必须写"未实测"，不许写成"已覆盖"。
> 用途：机制台账 R4 字段的证据落点。

## 1. 空态可机检（0.14.3 新增判据 E1–E7）—— 实测转红 ✅

```text
判据      node scripts/check-empty-state.mjs
旧行为    把 web/vendor/board2-gap.js 的 D8 reason 从白名单词「该字段未接入」改成「暂未提供」
实测      转红：EMPTY_STATE: FAIL (10/108)  judged=108 skipped=8  rc=1
反向树    /media/xiaoqi/数据/tmp-work/reverse-empty-state
日志      /media/xiaoqi/数据/tmp-work/reverse-empty-state.log
```

## 2. 等待策略 waitRegion（cdc077f 改动）—— 实测**不**转红 ❌（已降级表述）

```text
判据      node scripts/board-render-e2e.mjs --require-chrome
旧行为    把 waitRegion 的"等事实"还原成"一次性取样"
实测      仍绿：BOARD_E2E: PASS (100 checks) —— 反向不敏感
处置      对外表述降级为「等待策略改为等事实；40 次重复未再出现加载期误报」，不写"已修复随机失败"
反向树    /media/xiaoqi/数据/tmp-work/reverse-0.14.3
```

## 3. 未实测（登记，禁止当作已覆盖）

```text
租约/claim 并发（J-C1 类）        未实测
去重幂等（J-C2 类）               未实测
迁移静默半迁移（J-M1~M5）         未实测
唤醒三分支（J-W1a/b/c）           未实测（0.14.4 才会实现）
心跳/投递循环失效可见             未实测
看板只读（无写接口）              grep -c POST = 0（源码推断，属 E0，不算实测）
```

---

## 4. 0.14.4 段（W1/W2/W4/W5）—— 反向全部实测转红 ✅

> 分支 `p7/0.14.4-harness`（worktree `/media/xiaoqi/数据/tmp-work/p7-harness`），**未合并 main**；
> main 仍 `1cd436c`、porcelain=0（0.14.3 冻结未破）。
> 提交：`dbb8a87` W1 ｜ `6fcb56a` W2+W4 ｜ `e33c762` W5。

### 4.0 正向（全绿）与全量回归

```text
$ node --test test/harness-selftest.test.js test/heartbeat-stall.test.js test/restore-failed.test.js test/health.test.js
# tests 16 / # pass 16 / # fail 0 / # skipped 0

$ npm test        # 同一 worktree，含 34 个既有 test + 本次 3 个新文件
# tests 208 / # pass 208 / # fail 0 / # skipped 0
EMPTY_STATE: PASS (114 checks)  judged=114  preinstall=1  skipped=2  total=117
DOCS_CONSISTENCY: PASS (22 checks) ｜ BOARD2_VIEWS_SMOKE: PASS (40 checks)
```

### 4.1 W1 反向（harness 恒绿即无判据）

```text
$ node scripts/check-plugin-harness.mjs --reverse-agents
PLUGIN_HARNESS: FAIL (reverse-agents, 1 failed / 12 checks): worker (session not in process) live=false [worker.live=true (expected false)]
rc=1
说明：把 harness 的 agents.get 改成恒返回假对象后，worker.live 翻成 true —— 夹具能造出「会话不在」，
      不是恒真判据。这一条由 test/harness-selftest.test.js 第 4 条守护（删掉它，harness 退化也没人发现）。
```

### 4.2 W2 反向（删心跳调用）

```text
$ DSH_HEARTBEAT_STALL_REVERSE=1 node --test test/heartbeat-stall.test.js
not ok 1 - W2/J-W4a：(i) 停 tick 后 last_seen 不推进 (ii) 租约+pending 停摆为真 (iii) 恢复 tick 后转假
# pass 1 / # fail 1
变异手法：把 lib 复制到临时目录 -> 删掉 lib/delivery.js:70 的 store.heartbeat 调用（变异点唯一命中断言在前）-> 用该副本跑判据。
```

### 4.3 W4 反向（catch 退回只有 logger.warn）

```text
$ DSH_RESTORE_FAILED_REVERSE=1 node --test test/restore-failed.test.js
not ok 1 - W4/J-W1c (i)：恢复失败必须落 line_events（action=restore_failed，detail 含 code/instanceId/expiresAt）
not ok 2 - W4/J-W1c (ii)：line_status 能读到该事实（不止日志），且 DB 仍是 active
not ok 3 - W4/J-W1c (iii)：旧租约过期后 <= leaseTtlMs + 2*pollMs 自行恢复（不重启进程）
not ok 4 - W4/J-W1c (iv)：同一 line 同一原因在一个 leaseTtlMs 内只记一次事件（重试不刷屏）
# pass 0 / # fail 4
```

### 4.4 W5 反向（冻结件 §7 四条 + Lead 补正两条 = 六条，逐条转红）

> 口径以 `plugin-team/core/2026-11-27-HEALTH-ENUM-FREEZE.md`（md5 `77bc5bc7`，80 行）为准。
> `e33c762` 的四值版派生**已被 `7091c03` 取代**（五值闭集 / §3 七行判定 / 阈值单处定义），历史不删不改。

```text
$ DSH_HEALTH_REVERSE=1 node --test test/health.test.js   # R-1 用谓词-1 代替谓词-2
rc=1；行 4：!leaseLive + pending>0 + 样本 >= 阈值 => stalled=true（用谓词-1 会漏）  false !== true

$ DSH_HEALTH_REVERSE=2 node --test test/health.test.js   # R-2 把样本缺失当 stalled
rc=1；§3 行 3：样本缺失 + pending>0 => unavailable（不许猜 stalled）  + 'stalled' - 'unavailable'

$ DSH_HEALTH_REVERSE=3 node --test test/health.test.js   # R-3 阈值硬编码 300000、读配置无效
rc=1；配置阈值 0 时 fresh({!leaseLive,pending>0,stalledForMs=0}) 必须 stalled —— 写死阈值会红  false !== true

$ DSH_HEALTH_REVERSE=4 node --test test/health.test.js   # R-4 hibernating 也置 stalled=true
rc=1；dormant：stalled=true ⟺ health=stalled 必须自洽  true !== false
```

Lead 03:19 补正（A1~A5）对应的用例与两条追加反向 —— 提交 `5ad5f91`（只动 `test/health.test.js`，+190/-6）：

```text
$ node --test test/health.test.js          # 15 条：含 (vi) 样本缺失 / (vii) retired / (viii) 阈值边界 / (ix) 空闲
# tests 15 / # pass 15 / # fail 0

$ DSH_HEALTH_REVERSE=5 node --test test/health.test.js   # R-5 删掉 retired 分支 -> (vii) 必红
# fail 3 ｜ (vii)/A2：retired => health=unavailable（优先于行 7 的 ok）
         ｜ 探针：删行 2 后该线落成 {"stalled":true,"health":"stalled","stalledForMs":400000}（正向 unavailable）

$ DSH_HEALTH_REVERSE=6 node --test test/health.test.js   # R-6 idle 改回 live?'ok':'idle' -> (ix) 必红
# fail 1 ｜ (ix)/A5：!leaseLive && pending=0 => idle（idle-live，live=true）  'ok' !== 'idle'
```

(viii) 阈值边界（用默认阈值，测试里无 300000 字面量，从 `normalizeConfig({}).stalledThresholdMs` 取）：

```text
阈值-1ms => ok ｜ 恰好=阈值 => stalled（证明 >= 闭区间，不是严格 >）｜ 阈值+1ms => stalled
```

(vi) 样本缺失与 (viii) 的「恰好=阈值」用 `deriveLineHealth` 纯函数夹具：存储层 `pending>0` 必有 `messages.created_at`，
物理上造不出「pending>0 且无 lastActivityAt」；求值时刻也钉不住「恰好相等」。其余仍为真 `LineStore` + 假 ctx 端到端。

阈值单处定义自检（R-3 的静态侧）：

```text
$ grep -c '300000' lib/tools.js
0
$ grep -n 'stalledThresholdMs' lib/index.js lib/tools.js
lib/index.js:89:    stalledThresholdMs: integer(raw.stalledThresholdMs, 300_000, { min: 0, max: 86_400_000 }),
lib/tools.js:353:            stalledThresholdMs: config.stalledThresholdMs,
```

已知口径边界（登记，不隐瞒）：冻结件 §3 行 3「样本缺失」在当前 schema 下**造不出真实存储样本**
（`pending>0` 必然有 `messages.created_at`，`lastActivityAt` 不可能为 null），故该行用 `deriveLineHealth` 纯函数夹具覆盖；
其余 6 行均为真 `LineStore` + 假 ctx 的 `line_list` 端到端。

### 4.5 反向手法本身的质量约束（防止「假反向」）

```text
三条反向都不是「mock 掉被测函数」，而是：
  ① cpSync 把 lib/ 复制到 mkdtemp 临时目录；
  ② assert.equal(source.split(mutation.from).length - 1, 1) —— **变异锚点必须唯一命中**，
     实现文本一变，反向会先在这里失败（不会静默变成空操作）；
  ③ replace 后 import 该副本跑同一份判据；
  ④ 父进程断言子进程 rc!=0 且输出含 `# fail [1-9]`。
⇒ 反向不红 = 测试自己红；不存在「反向跑绿了没人发现」的路径。
```

### 4.6 W1 整改（Lead 验收 A1/A2 + 夹具两个注入面）

worktree `p7/0.14.4-harness` ｜ 提交 `7786675`（`778667568539d22477d7911d0cf9476cf97cb9f3`）

```text
$ node scripts/check-plugin-harness.mjs        # A1：正向随 npm test 回归（验收命令）
PLUGIN_HARNESS: PASS (16 checks)               rc=0      # check 数 12 -> 16

$ node scripts/check-plugin-harness.mjs --reverse-agents   # 反向：手工演练，不进 npm test
PLUGIN_HARNESS: FAIL (reverse-agents, 1 failed / 16 checks): worker (session not in process) live=false [worker.live=true (expected false)]
rc=1

$ node --test test/harness-selftest.test.js
# tests 5 / # pass 5 / # fail 0

$ npm test
# tests 214 / # pass 214 / # fail 0   （链里现取可见 PLUGIN_HARNESS: PASS (16 checks)）

$ grep -n 'reverse-agents' package.json test/*.test.js
test/harness-selftest.test.js:10:// 正向随 npm test 回归；反向是手工演练：node scripts/check-plugin-harness.mjs --reverse-agents
# package.json 零命中 => 反向确实不在回归链上
```

两个注入面（W4/后续工具级判据要用的）：

```text
① 投递一次且只一次：harness.deliveries[] / deliveryCount(id) / deliveryAttemptCount / waitForDelivery /
   assertDeliveredExactlyOnce(id)（不恰好一次即 throw，含 DB 侧交叉核对） / dbDeliveryCount（sqlite）
   观测点 = lib/delivery.js:88 sessionController.prompt({requestId})，requestId 即 store.send 行 id，可唯一定位
② restore_failed 注入：createPluginHarness({ failAcquireFor: { line?, code?, times? } })，默认关闭，
   只命中「不在 config.lines 里的线」的 acquire（= lib/index.js 启动恢复路径）
```

夹具侵入性如实记录：② 的实现是进程内惰性包装 `node:sqlite` 的 `DatabaseSync.prototype.prepare`
（仅拦 acquire 的 `INSERT INTO leases(...)`），注入器清空即复原；**lib/ 源码零改动**。

派单外的一处必要改动：脚本接进 npm test 后被 `check-docs-consistency` 的 C17 判据抓到未接 `args-guard`
（未知参数需 exit 3、`--help` exit 0），已按仓内写法接上；之后 `DOCS_CONSISTENCY: PASS (22 checks)`。

### 4.7 本段仍未实测（登记，不得当作已覆盖）

```text
W3 租约/claim 并发（J-C1/J-C3）        未实测（本批未做 W3）
W6 唤醒三分支（J-W1a/J-W1b）           未实测（本批未做 W6）
W7 line_send 三态（J-W2a/J-W2b）        未实测（本批未做 W7）
W8~W11 其余工具（R2 无判据/R4 无反向）  未实测（本批未做）
看板快照透传（health/stalled 进 /api/board）  按裁定属 0.14.5，本版**不做**，故未实测
```
---

## 5. 0.14.4 第二批（W3/W6/W7/P3/W8/W12）—— 反向全部实测转红 ✅

> 分支 `p7/0.14.4-harness`（worktree `/media/xiaoqi/数据/tmp-work/p7-harness`），**未合并 main**；
> main 仍 `1cd436c`、porcelain=0。本段写于 HEAD `fbceb4a`（下表提交逐一注明）。
> §4.7 里「W3/W6/W7/W8 未实测」是**上一批**的登记，已被本节取代；看板快照透传那条仍按裁定属 0.14.5。

### 5.0 正向与全量（现取）

```text
$ npm test        # HEAD fbceb4a
# tests 260 / # pass 260 / # fail 0 / # skipped 0
DOCS_CONSISTENCY: PASS (23 checks) ｜ BOARD2_VIEWS_SMOKE: PASS (40 checks)
EMPTY_STATE: PASS (114 checks)  judged=114  preinstall=1  skipped=2  total=117

$ NODE_PATH=/home/xiaoqi/DSH使用/node_modules node plugin-team/tools/repro/p3-triad-v3.mjs <worktree>
P3_TRIAD_VERDICT = GREEN(0/4) ｜ rc=0 ｜ 工具数 = 28 ｜ 有 line_restart = true
```

### 5.1 W3 租约/claim 并发（提交 `8ff6eca`）

```text
$ node --test test/claim-tool.test.js test/crash-injection.test.js
# tests 11 / # pass 11 / # fail 0

$ DSH_CLAIM_MUTEX_REVERSE=1 …   # 去掉 lease 预检            -> rc=1 ｜ # fail 2
$ DSH_CLAIM_MUTEX_REVERSE=21 …  # 去掉 claim 的 SELECT 状态判据 -> rc=1 ｜ # fail 2
$ DSH_CLAIM_MUTEX_REVERSE=2 …   # 去掉 UPDATE WHERE state='queued' -> **绿（PROBE）**
$ DSH_CLAIM_MUTEX_REVERSE=3 …   # BEGIN IMMEDIATE -> BEGIN      -> 不稳定（3 红 / 2 绿）
```

登记口径：R-W3-1（lease 预检）与 R-W3-2b（SELECT 状态判据）是 MUST-RED；R-W3-2（UPDATE 守卫）在
`BEGIN IMMEDIATE` 下不可达，登记为 **PROBE**，不算覆盖；`=3` 不稳定同样登记为 PROBE。

### 5.2 W6 唤醒三分支（提交 `19b43e0`；retire/rebind 的 action 见 5.3）

```text
$ node --test test/wake.test.js
# tests 8 / # pass 8 / # fail 0

先红（旧实现 lib/index.js#wakeLine 的 if (row.lifecycle !== 'hibernating') return { …, already: true }）：
P1-A：Session 不在本进程且本实例无租约，wake 不得返回 already:true；
实际={"line":"fake","lifecycle":"active","already":true,"sessionId":"sess-worker"}
（与 Lead 复现器 p1a-fake-wake.mjs 的输出逐字一致）

反向（把 needsRestart 分支改回 already:true）：anchor hits=1 ｜ child rc=1 ｜ # fail 3
  not ok 1 P1-A：… 不得返回 already:true
  not ok 2 分支2：Session 活着但租约在别的实例 -> needsRestart/lease-not-held
  not ok 3 分支2：本实例租约有效但 Session 不在进程 -> needsRestart/session-missing
```

### 5.3 P3-A already/action 分离（提交 `c9ccf05` retire、`49a5c74` rebind）

```text
p3-triad-v3（加强后判据）：
  P3-A 第一次 hibernate = {"already":false,"action":"hibernated",…} 第二次 = {"already":true,"action":"none",…}
  P3-A retire  第一次 = {"already":false,"action":"retired",…}    第二次 = {"already":true,"action":"none",…}
  P3-A_SAME_FIELD_TWO_FACTS = NOT_REPRODUCED ｜ P3-A_RETIRE_AMBIGUOUS = NOT_REPRODUCED
rebind（test/restart.test.js 内）：首次 action='rebound'/already=false；同 Session 二次 action='none'/already=true
```

### 5.4 W7 line_send 投递三态（提交 `be932f7`）+ 契约文档（`fbceb4a`）

```text
$ node --test test/send-delivery.test.js test/dedupe.test.js
# tests 19 / # pass 19 / # fail 0

$ DSH_SEND_DELIVERY_REVERSE=1 …   # delivery 恒 'pending'（不看 targetLeaseLive）-> rc=1 ｜ # fail 3
$ DSH_SEND_DELIVERY_REVERSE=2 …   # 去掉 idempotency_key 唯一索引             -> rc=1 ｜ # fail 1
  失败原文：同 idempotencyKey 并发后表内必须只有 1 行，实际 2 行（2 !== 1）

$ node plugin-team/tools/repro/p1b-silent-queued.mjs <worktree>
P1B_SILENT_QUEUED = NOT_REPRODUCED ｜ rc=0（返回已带 delivery/targetLeaseLive/targetLive）
```

契约变更（Lead 05:38 指出）：目标不存在由「抛 `LINE_NOT_FOUND`」改为 `delivery:'refused'` + `reason:'not-found'`；
已在 CHANGELOG(0.14.4 段) / AGENTS.md line_send 契约行 / PROTOCOL 生命周期段写清，`LINE_NOT_FOUND` 仍由库层
`store.send` 与其它 lifecycle 工具抛出。文档门禁 `PASS (23 checks)`。

### 5.5 P3-B 第 28 个工具 line_restart（提交 `33410bc`）

```text
$ node --test test/restart.test.js
# tests 6 / # pass 6 / # fail 0

反向（删掉「真醒短路」= 每次 restart 都重建会话）：anchor hits=1 ｜ child rc=1 ｜ # fail 1
  not ok 2 - line_restart：真醒着 -> action=none/already=true，且一次会话创建都不发生

p3-triad-v3：工具数 = 28 ｜ 有 line_restart = true ｜ P3-B_NO_RESTART = NOT_REPRODUCED
```

### 5.6 W8 收件与确认四件套（提交 `34d5682`）

```text
$ node --test test/inbox-ack.test.js test/protocol.test.js
# tests 10 / # pass 10 / # fail 0

$ DSH_INBOX_ACK_REVERSE=1 …   # line_ack 改成「确认即删除消息」-> rc=1 ｜ # pass 3 / # fail 1
  失败原文：line_ack 不得删除消息：messages 行数必须 6 行保持不变，实际 5 行
$ DSH_INBOX_ACK_REVERSE=2 …   # line_redeliver 改成任意状态可重投 -> rc=1 ｜ # pass 3 / # fail 1
  失败原文：queued 重投必须被拒，实际成功返回 {"…","redelivered":true}
  说明：闸门在 store#redeliver，变异落在临时副本，仓库 lib/ 零改动
```

### 5.7 W12-doc / P3-D 时间字段口径（提交 `9a03fe6`）

```text
$ node --test test/w12-doc.test.js
# tests 2 / # pass 2 / # fail 0

反向：整树复制 -> 删掉 PROTOCOL.md「时间字段口径」整节 -> 门禁
  gate_rc=1
  C19 时间字段口径: missing: docs/PROTOCOL.md 节标题, docs/PROTOCOL.md last_seen=step 边界,
                                 docs/PROTOCOL.md lastActivityAt 不代表进程活着, docs/PROTOCOL.md 无 turn 时长字段句
```

### 5.8 本段仍未实测（登记，不得当作已覆盖）

```text
W9  迁移（J-M1~M5）+ line_move_workspace    进行中（零迁移口径：不许改 lib/）
W10 查询与观测 6 个工具                       进行中（同上）
W11 生命周期/角色/看板桥/交接 10 个工具        进行中（同上）
机制台账第 34 条 tool:line_restart            未登记（台账 md5 是 V1 基线锚，须 Lead 或授权后改）
R-W3-2（UPDATE 守卫独立转红）                 PROBE，不可达（BEGIN IMMEDIATE 下），不计覆盖
看板快照透传（health/stalled 进 /api/board）    按裁定属 0.14.5，本版不做
```

