# 反向证据（P5/B1 2026-12-06）：活性检查与计时解耦（锁预算与端口预算拆分）

被测版本：0.15.1（p9/0.15.1 分支，P5 施工中树）
判据：F17-a/b/c（readiness 面）+ resolveBudgets/WARN DEPRECATED（门禁面）——check-empty-state.mjs
反向开关：DSH_EMPTY_STATE_READINESS_REVERSE=22|23（readiness 22/23 号变异：两路预算并回总预算）

## 解耦口径（PLAN-0.15.2 §2 P5）

:278 的 WAIT_TIMEOUT（env DSH_EMPTY_STATE_CDP_LOCK_MS，默认 90000）被锁等待（:366 acquireLock）与端口轮询（:374 DevToolsActivePort）共用——一个常量驱动两路。拆 DSH_EMPTY_STATE_LOCK_LIVENESS_MS（默认 60000，锁路）与 DSH_EMPTY_STATE_CDP_PORT_MS（默认 30000，端口路）；WAIT_TIMEOUT 保留兼容别名=两路之和；老 env 设置时按 2/3+1/3 拆分（总预算不变，行为等价）并打 WARN DEPRECATED 一个版本。显式新 env 优先于 legacy 别名（P5 修：否则测试基座注入的 CDP_LOCK_MS=180000 会压掉夹具显式预算，F17-a 实测 120s 膨胀即此）。

## 与 P4 的接缝（PLAN §2 P4 的 LOCK_UNVERIFIABLE 出口在本项落地）

undecidable 支从 P4 的「立即诚实红」升级为「LOCK_LIVENESS_MS 窗内每 200ms 复判，窗满才 UNVERIFIED rc=2」——CAUSE=EMPTY_STATE_LOCK_LIVENESS_TIMEOUT，与端口路 CDP_PORT_TIMEOUT 不同名（G-P5-c 双 CAUSE 分流）；锁路真活锁占用超时 CAUSE=LOCK_LIVENESS_TIMEOUT（原 CDP_LOCK_TIMEOUT 改名，两路各自超时必须给出不同 CAUSE）。

## 正向基线（实测）

- timeout 200 node scripts/check-empty-state.mjs --repo . ⇒ EMPTY_STATE: PASS (114 checks) rc=0 judged=114/114（默认 60000+30000 无 DEPRECATED 警告，行为等价总预算）
- node --test --test-name-pattern=F17 ⇒ 3/3 rc=0：F17-a（5s 锁窗实测快红 dur<8000ms）、F17-b（静态：acquireLock(BUDGETS.lockMs) 与 while < BUDGETS.portMs 双引用）、F17-c（双 CAUSE 并存）

## 反向 R-P5-22（实测：锁路预算并回总预算）

命令：DSH_EMPTY_STATE_READINESS_REVERSE=22 node --test --test-name-pattern=F17
结果：rc=1，红集 F17-a + F17-b
红用例原文：
not ok 1 - F17-a P5 预算解耦：不可判锁等待窗走 LOCK_LIVENESS_MS（5s 预算实测快红，不得膨胀到总预算）——变异版 acquireLock(WAIT_TIMEOUT)=10000（夹具两新 env 之和）⇒ dur 实测 ~10s > 8000ms 阈值红（窗口膨胀被时序锚抓住）
not ok 2 - F17-b P5 预算解耦（静态面）——变异树源码不再含 acquireLock(BUDGETS.lockMs)（静态面顺带抓锁路并回，如实登记：=22 红集为 a+b）
F17-c 绿（CAUSE 名不受 :366 变异影响）。

## 反向 R-P5-23（实测：端口路预算并回总预算）

命令：DSH_EMPTY_STATE_READINESS_REVERSE=23 node --test --test-name-pattern=F17
结果：rc=1，精确红锚 F17-b（1 red / 2 green）
红用例原文：
not ok 2 - F17-b P5 预算解耦（静态面）——变异树 :374 改回 while (Date.now() - started < WAIT_TIMEOUT) ⇒ 源码不再含 BUDGETS.portMs，静态断言红
F17-a/c 绿（锁路与 CAUSE 名不受 :374 变异影响）。

## 施工排障记录（实测）

- F17-a 三面同红首因：readiness 基座 env 注入 DSH_EMPTY_STATE_CDP_LOCK_MS=180000，resolveBudgets 初版 legacy 无条件覆盖显式新 env ⇒ lockMs=120000（实测 dur 120191ms）——改「显式新 env 优先，legacy 只在两新 env 均未设时拆分」。
- F17-b/c 初版读 ROOT（原仓）源码 ⇒ =22/23 变异树永不红——改读 TREE_ROOT（prepareTree 副本；初改 TREE 误名 ReferenceError，实名 TREE_ROOT）。
- F17-a 阈值 20000 收紧为 8000：=22 下 WAIT_TIMEOUT=夹具两新 env 之和 10000，dur ~10s 需在阈值外才红（正向 5s 窗 dur ~5.2s 在内）。