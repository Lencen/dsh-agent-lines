# 反向证据：B3 F2 交付闸 D 段（R-F2）

- 日期：2026-12-07（B3 施工期）
- 判据文件：`test/w15-rerun-consistency.test.js`（正向 G-F2-a / G-F2-a2 / G-F2-b；反向 R-F2）
- 反向开关：`DSH_RERUN_COMPARE_REVERSE=1`（把 D 段退化成只比 rc，复现 0.15.1 的漏判形态）

## 变异与实测

| 项 | 内容 |
|---|---|
| 变异 | D 段一致性判定从「归一化结论集合相等」退化为「rc 相等」|
| 目标判据 | G-F2-b（两模式结论不同但 rc 相同 ⇒ 必须报 NON_DETERMINISTIC、rc=1）|
| 实测红集 | 只有 G-F2-b（G-F2-a/a2/R-F2 仍绿）|

## 实测输出（2026-12-07 17:40 施工机）

正例（稳定被验物，两模式一致）：
```
RERUN_TARGET: scripts/check-pack-contents.mjs
RERUN_MODE_A: rc=0 verdicts=1
RERUN_MODE_B: rc=0 verdicts=1
RERUN_DELTA: none（两模式结论集合一致）
RERUN_CONSISTENCY: PASS (1 verdicts, rc 0/0)
```

docs 门禁人读 vs --json：`RERUN_MODE_A: rc=0 verdicts=29` / `RERUN_MODE_B: rc=0 verdicts=29` / `RERUN_CONSISTENCY: PASS (29 verdicts, rc 0/0)`。

反向（只比 rc）下 G-F2-b 红原文：
```
G-F2-b：集合不同必须 rc=1（NON_DETERMINISTIC）；实际 rc=0；尾=RERUN_TARGET: …/flaky-verifier.mjs
RERUN_MODE_A: rc=1 verdicts=2
```
即：两次 rc 都是 1（语料前提成立），只比 rc 时判定 PASS ⇒ 漏判被反向用例咬住。

## 口径说明

1. 归一化只取「结论 + 名字」，细节（耗时/数字/路径）不进集合——否则两种模式天然不同，判据必然假红。
2. 支持两种判定行形态：`PASS <name>  detail`（文档门禁）与 `<NAME>: PASS (detail)`（pack/bento 等）。
3. 交付物 `scripts/check-rerun-consistency.mjs` 本身可被对方亲手复跑：`--target <脚本> [--mode-b=--json]`。

## 引用

- 实现：`scripts/check-rerun-consistency.mjs`
- 判据：`test/w15-rerun-consistency.test.js`
- 台账：`criteria/mechanism-ledger.json` → `m-delivery-rerun`
