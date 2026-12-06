# 反向证据（P6/B1 2026-12-06）：空表不算全绿（空集比率不许 0.00 装数）

被测版本：0.15.1（p9/0.15.1 分支，P6 施工中树）
判据：E3.5（judged 面，五页五条）+ F18（readiness 面）+ P6a/P6b/P6c（board2-views-smoke 面）
反向开关：DSH_EMPTY_STATE_READINESS_REVERSE=24（readiness 24 号变异：board2-gap.js:198 空表比率兜回 0）

## 口径（PLAN-0.15.2 §2 P6：空表 ≠ 全绿）

0.15.1 的比率面在分母为 0 时兜 0：board2-gap.js:198 `var ratio = N > 0 ? M / N : 0`（渲染 data-gap-ratio="0.00"）与 board2-core.js DEFAULT_WF 合成路径 pct=0——空集被渲染成「合格数值 0.00」，与真实零缺口的视觉不可分，非全绿被装成全绿。P6 口径：分母 0 ⇒ 比率不存在（null），渲染「未采集」（P1 words.emptySet 同源）；合成示例不参与计数。

## 施工面（三处）

- web/vendor/board2-gap.js:198-201：ratio 三元改 null 兜底；thr50 加 `ratio !== null &&` 守卫；data-gap-ratio 属性 null 时出「未采集」。
- web/vendor/board2-core.js:64-68：DEFAULT_WF 合成路径 pct=null（synthetic 时），进度文本「阶段 示例（不计进度）」——示例数字不冒充真实百分比。
- scripts/check-empty-state.mjs 门禁侧 :899-:910：E3 系同口径（ratio null+未采集+thr50 守卫+thrDetail 未采集词面）；新增 E3.5「空表比率必须未采集（分母 0 不许 0.00 装数）」；BASELINE_JUDGED 114→119（E3.5 每页一条，五页 +5）。
- scripts/board2-views-smoke.mjs：P6a（gap.js null+未采集静态）/P6b（core.js synthetic 不计进度）/P6c（全仓比率 0 兜底命中必须逐条登记，白名单：board-legacy.html:474 旧壳 demo 冻结页豁免）。

## 正向基线（实测）

- timeout 200 node scripts/check-empty-state.mjs --repo . ⇒ EMPTY_STATE: PASS (119 checks) rc=0 judged=119/119 preinstall=1 skipped=2（E3.5 五页：overview ratio=0.13 / tasks ratio=0.00 / workitem 0.88 / workitem-task1 0.88 / member 0.63——非空页走数字面断言）
- node scripts/board2-views-smoke.mjs ⇒ BOARD2_VIEWS_SMOKE: PASS (43 checks) rc=0（含 P6a/P6b/P6c）
- node --test --test-name-pattern=F18 ⇒ 1/1 rc=0（静态：gap.js null 形态+未采集渲染；运行时：E 系全绿+E3.5 五页全过）
- node scripts/check-docs-consistency.mjs ⇒ DOCS_CONSISTENCY: PASS (26 checks) rc=0
- node --test test/w12-doc.test.js ⇒ 12/12 rc=0
- node scripts/check-mechanism-coverage.mjs --ledger criteria/mechanism-ledger.json ⇒ rc=0
- node scripts/check-pack-contents.mjs ⇒ PACK_CONTENTS: PASS (110 files, internal 0, public-base 11/11) rc=0

## 反向 R-P6-24（实测：空表比率兜回 0 装数）

命令：DSH_EMPTY_STATE_READINESS_REVERSE=24 node --test --test-name-pattern=F18
结果：rc=1，精确红锚 F18（1 red）
红用例原文：
not ok 1 - F18 P6 空表不算全绿：比率 null 面（源码静态）+ E3.5 五页运行时全绿；0.00 装数必红
断言：assert.match(src, /\? M \/ N : null/) —— 变异树 :198 兜回 :0 后源码断言红（静态红锚）。运行时面 gap.js 的 data-gap-ratio=0.00 在空表页被 E3.5 抓（total=0 ⇒ ratio 必须「未采集」）。

## 诚实登记（未做/留待）

- E3.5 空表分支（total=0）的运行时页面无稳定造法：drop-blocks 大范围（--drop-n=99 实测）删结构容器会连带伤 E1.x 判据；live503 触发 E5 白名单路径。故运行时空表面留待 QA 板块数据夹具（可稳定造 total=0 页时补跑），P6 以静态源断言+反向 24 红锚+judged 面 E3.5（非空页数字面）三层把守——如实登记，不装绿。
- P6 判据编号取舍：board2-views-smoke 的 V 号空间已被占用至 V40+，P6 三条改用 P6a/P6b/P6c 前缀（语义不变）。
- 施工中两处中途形态被推翻：①合成进度文本先试「阶段 未采集（示例）」被 E1.5 裸未采集禁令红、加 bd-unavailable 类又被 E1.1（data-unavailable+data-reason 属性）连锁红——终形「阶段 示例（不计进度）」（不触 E 系、pct=null 不装数）；②--drop-n=99 造空表实测伤结构判据。全部过程留痕于此。
- BASELINE_JUDGED 首版错设 115（按 +1 条估），实测 E3.5 每页一条五页 +5，修正为 119（judged=119/119 账目平）。