# 反向证据（P3/B1 2026-12-06）：CHANGELOG 状态词中英互锁——C20

被测版本：0.15.1（p9/0.15.1 分支，P3 施工中树）
判据：C20 changelog zh/en state-word parity——check-docs-consistency.mjs
反向开关：DSH_DOCS_STATE_WORD_REVERSE=1|2（w12 STATE_WORD_MUTATIONS 族）

## 口径裁定（实测存量形态后定，与初版设计差异如实记）

标题括号 = 日期 + 可选状态词 + 可选扩展注（0.14.3「已打 tag；GitHub Release 为预发布」、0.11.6「未单独发布；内容并入 0.12.0」是合法复合注）——严格封闭枚举会误伤存量，故：词表内词 = 该态；词表外 = unspecified（与真未声明同态面）；红锚 = 异态（一侧改了另一侧没跟）。0.11.6 zh 侧补「已发布」词面与 en「released」对齐（语义等价补词，非改事实）。

## 正向基线（实测）

- node scripts/check-docs-consistency.mjs ⇒ PASS (26 checks) rc=0；C20：PASS (61 versions, all aligned)
- node scripts/check-docs-consistency.mjs --json ⇒ npmTruth=ok unverified=0 checks=26 ok=True
- node --test test/w12-doc.test.js ⇒ rc=0 12/12（G-P3-a/b/c 含）

## 反向 R-P3-1（实测：状态比对被删——一侧改了不再红）

命令：DSH_DOCS_STATE_WORD_REVERSE=1 node --test test/w12-doc.test.js
结果：rc=1，10 pass / 2 fail
红用例原文：
not ok 10 - G-P3-a 只改 CHANGELOG.md 一侧状态词（en 不跟）⇒ C20 必红
not ok 11 - G-P3-b 词表外状态词不入合法面（zh 非法词 + en released ⇒ 异态必红）
——变异删除同态比对行后，zh 待发布→已发布（en 不跟）与 zh 马上发布/en released 两形态都装绿，两断言失守。

## 反向 R-P3-2（实测：枚举放开+非法词映射装合法）

命令：DSH_DOCS_STATE_WORD_REVERSE=2 node --test test/w12-doc.test.js
结果：rc=1，11 pass / 1 fail（精确红锚）
红用例原文：
not ok 11 - G-P3-b 词表外状态词不入合法面（zh 非法词 + en released ⇒ 异态必红）
——变异把「马上发布」塞进词表并映射 released：夹具 zh 马上发布/en released 被装成同态绿，断言「C20 必红」失守；P3-D/C19/G-P2-c 主仓面全绿（变异不扰门禁整体）。

## 施工排障记录（实测）

- for 解构逗号声明取到整数组（e 数组 toString 成怪串）——拆两行 const [, e] = he[i] 修复。
- 反向 from 锚两次失配（换行转义差 + 旧严格版行）——改行级定位构造。
- =2 初版 to 撞原 zhMap 行产生重复 const 声明（门禁语法崩六用例连红）——from/to 改三行对三行。
- b 夹具初版单侧改无法演示「装合法」（=2 全绿假象）——补 en 侧 released 双写形态。