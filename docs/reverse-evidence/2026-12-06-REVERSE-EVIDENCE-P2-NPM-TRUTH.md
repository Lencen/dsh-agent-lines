# 反向证据（P2/B1 2026-12-06）：npm 真值——C14d

被测版本：0.15.1（p9/0.15.1 分支，P2 施工中树）
判据：C14d npm truth（registry 对账已发布声明）——check-docs-consistency.mjs
反向开关：DSH_NPM_TRUTH_REVERSE=1|2（w12 NPM_TRUTH_MUTATIONS 族）

## 正向基线（实测）

- node --test test/w12-doc.test.js ⇒ rc=0，9/9（含 G-P2-a/b/c）
- node scripts/check-docs-consistency.mjs ⇒ PASS (25 checks) rc=0；C14d ok：npm latest=0.15.1；声明 0.15.1 在 registry versions——真已发布
- node scripts/check-docs-consistency.mjs --json ⇒ npmTruth=ok unverified=0 checks=25 ok=True
- node scripts/check-docs-consistency.mjs --npm-truth=off ⇒ rc=0，C14d SKIP-EXPECTED（用户显式关闭，知情跳过）
- node scripts/check-docs-consistency.mjs --npm-truth=bogus ⇒ rc=3（值域校验：允许 auto|on|off）
- DSH_NPM_REGISTRY=http://127.0.0.1:9 node scripts/check-docs-consistency.mjs ⇒ rc=2，UNVERIFIED (25 checks, 1 unverified)；C14d SKIP 行：缺对象:npm registry 可达性（npm view 超预算——真值未检）

## 反向 R-P2-1（实测：查不到当已发布——mismatch 回写 ok 装绿）

命令：DSH_NPM_TRUTH_REVERSE=1 node --test test/w12-doc.test.js
结果：rc=1，8 pass / 1 fail
红用例原文：
not ok 7 - G-P2-a 版本三处同假值 9.9.9（现有判据已知洞）⇒ C14d 必点名 mismatch（不许静默绿）
——夹具三处版本改假值 9.9.9（package.json + 中英 index.html），变异把 mismatch 分支回写 ok：现有 C14/C14c 全绿的已知洞装绿形态被 G-P2-a 的 pass=false 断言抓住。

## 反向 R-P2-2（实测：registry URL 退回本地不可达——不再问 npm 真值）

命令：DSH_NPM_TRUTH_REVERSE=2 node --test test/w12-doc.test.js
结果：rc=1，6 pass / 3 fail
红用例原文：
not ok 7 - G-P2-a 版本三处同假值 9.9.9（现有判据已知洞）⇒ C14d 必点名 mismatch（不许静默绿）
not ok 9 - G-P2-c 主仓正常跑 json npmTruth=ok（registry 可达真值形态）
not ok 2 - P3-D：门禁整体 rc==0（独立用例；版本对齐存量红期间此用例红，发布线对齐后自动转绿——不挟持 C19 单项）
——变异把 registry 退回 127.0.0.1:9（不可达）：mismatch/ok 两形态均被 na 破坏，G-P2-a/c 必红；P3-D 是变异树整体 rc=2 的次生红（如实列）。G-P2-b 夹具本就期望 na/rc=2，与变异形态同形，不构成独立红锚（登记时如实注明）。

## 施工排障记录（实测）

- npm view 全量 packument 超 spawnSync 默认 1MB maxBuffer ⇒ stdout 截断 JSON.parse 炸 ⇒ 误判 na——改字段版（version+dist-tags+versions）实测 631B 命中，并扩 maxBuffer 8MB。
- C14d 初版插在 C14 块外引用块内局部 pkgVersion ⇒ ReferenceError 被 try/catch 吞成 na——块内自取版本修复。
