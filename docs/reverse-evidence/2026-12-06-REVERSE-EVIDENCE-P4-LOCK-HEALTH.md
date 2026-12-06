# 反向证据（P4/B1 2026-12-06）：锁健康三支判定（死锁要认尸）

被测版本：0.15.1（p9/0.15.1 分支，P4 施工中树）
判据：E5.3 锁三支（selftest 面）+ F16/F16b（readiness 面）——check-empty-state.mjs
反向开关：DSH_EMPTY_STATE_READINESS_REVERSE=21（readiness 21 号变异：stale 清理支被删）

## 0.15.1 缺陷形态（实测复现与真相修正）

- 实验原始记录：造锁 /tmp/dsh-empty-state-chrome.lock 内容非纯 JSON pid ⇒ 门禁白等 91s 后 CDP_LOCK_TIMEOUT rc=1 且不清锁，错误行 holder=NaN。
- 真相精化：真死 pid（锁 JSON 完好）在 0.15.1 会被既有 ESRCH 分支清掉；白等形态专指「锁内容不可判（NaN/非正整数）」——JSON 解析炸后回退 Number(整串)=NaN ⇒ :257 跳过清理 ⇒ 白等满额。另 cmdline 读不到（:261 注释「按存活处理」）也是白等形态。

## 三支口径（复用 lions，不二实现）

判定函数 judgeLockHealth 三态：ok（本判据进程真占用）/ stale（ESRCH 死 pid、或 cmdline 非本判据、或 cmdline 不可读时 lions 单向口径 procStart > lockMtime+2s ⇒ 老锁）/ undecidable（pid 不可判、锁不可读、三源尽失）。口径源 lions/scripts/check-instance-lock.cjs:104-118（TOLERANCE_S=2、单向比较、三态），本仓带溯源头的最小实现，不跨仓 import；E5.4 漂移对账把守上游同值同向（上游缺失 = selftest 面诚实红，非源仓环境不白名单装绿）。

## 正向基线（实测）

- node scripts/check-empty-state.mjs --selftest ⇒ rc=0；E5.3 三支全 PASS：dead-pid=stale（实测 stale）/ pid不可判=undecidable（实测 undecidable——NaN 白等 91s 缺陷已堵）/ self=ok；E5.4 锁口径漂移 vs lions：tolerance=2s 单向一致 PASS。
- timeout 200 node scripts/check-empty-state.mjs --repo . ⇒ EMPTY_STATE: PASS (114 checks) rc=0 judged=114/114 preinstall=1 skipped=2 selftest=12（E5.3/E5.4 走 selftest 面，不进 judged，不碰 QA 的 criteria/empty-state-blocks.json）。

## F16/F16b（readiness 面，实测）

- F16 死 pid（锁内容=999999 裸 pid 串）⇒ 三支判定 stale 清理，INFO 留痕，rc=0，不白等。
- F16b pid 不可判（锁内容=garbage-not-a-pid，NaN 形态）⇒ undecidable ⇒ UNVERIFIED rc=2，显式 EMPTY_STATE_LOCK_UNDECIDABLE 行点名缺对象:锁内容可判性，不白等 91s。

## 反向 R-P4-21（实测：stale 清理支被删）

命令：DSH_EMPTY_STATE_READINESS_REVERSE=21 node --test test/empty-state-readiness.test.js
预期红锚：F15/F16 白等形态复现（清理支删 ⇒ 死 pid/僵尸 pid 全部等满锁预算超时），F16b undecidable 支不受 stale 删影响仍绿。

## 施工排障记录（实测）

- E5.4 初版挂主判面因不在 QA 判据注册表（--only=E5.4 ⇒ UNKNOWN_ONLY rc=1）——改挂 selftest 面。
- unverifiedSkips 原声明在主判函数内、acquireLock（锁三支）先于声明运行 ⇒ TDZ ReferenceError 连红 F15/F16/F16b——上移模块顶层。
- selftest 账目差 4（PASS 行数 127 vs judged114+preinstall1+selftest8=123）——COUNTS selftest 改 12，账目平（防「删判据+加自测」抵消）。
- F11 在导出树跑 docs 门禁：导出树 CHANGELOG 双文是 0.15.1 旧版（无 C20 词面对齐/声明句）⇒ C20 真红——夹具补拷源仓双 CHANGELOG（门禁与文档配套原则）。
- 与 PLAN-0.15.2 §2 P4 的两点有意偏差：① undecidable 的 LOCK_LIVENESS_MS 等待窗（≤15s）不在本项落地，P5 拆预算时一并落地（P4 先立即诚实红，行为更严不更松）；② cmdline 读不到时本项直接走 lions btime/starttime 单向兜底而非依赖锁内 argv 拼（更稳：argv 不含脚本名的坑被绕开）。