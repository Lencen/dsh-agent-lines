# 0.15.2 发布序列建议（release 线执行；本线不发版）

> 状态：2026-12-08 已执行完毕（v0.15.2 已发布，npm latest=0.15.2）；本文件保留为序列记录，不再更新。

> 出处：Lead 2026-12-07 15:41 发布就绪审计第 5 条——「状态词翻『已发布』后 publish 前 C14d 必红」。
> 本文件只给序列与理由；**tag / publish / push 一律由 release 线执行**（D794 归口），本线零发布动作。

## 1. 冲突是什么

`C14d npm truth` 的语义是「文档若声明某版本已发布，registry 就必须真有该版本」。
发布前后的三个时点里，只要顺序不对，必然有一段是「文档说已发布、registry 还没有」：

| 时点 | CHANGELOG 状态词 | registry | C14d | 说明 |
|---|---|---|---|---|
| 施工期（发布前） | 未上 npm | 无 0.15.2 | SKIP-EXPECTED（已登记 C21） | 正常，不装绿 |
| 若先翻词再 publish | 已发布 | 无 0.15.2 | **RED（mismatch）** | 这就是审计点名的冲突 |
| 先 publish 再翻词 | 已发布 | 有 0.15.2 | PASS（ok） | 无红窗口 |

## 2. 选定方案（推荐）：固定序列 tag → publish → 翻词 → 终局门禁

```text
① 前置：本线交付 tip 全链绿（npm test rc=0、docs PASS_WITH_SKIPS）
② git tag v0.15.2（annotated）        <- release 线
③ npm publish（0.15.2）              <- release 线
④ 翻状态词（四类文本同批，缺一即 C20/C15 红）：
     CHANGELOG.md / CHANGELOG.en.md 首节状态词由「发布前」翻为「已发布 / released」
     README.md 两处、README.en.md 两处：当前发布 0.15.1 → 0.15.2（回退位 0.15.1）
     docs/index.html + docs/en/index.html：去掉发布前限定，改为「当前发布 v0.15.2」
     docs/philosophy*.html 四页版本脚（C12/C12b 绑定 package.json，已是 0.15.2，无需动）
⑤ 终局门禁（改词后立刻跑，不许跳）：
     node scripts/check-docs-consistency.mjs      # 期望 PASS（C14b 对 tag / C14d 对 registry 真值）
     node scripts/check-docs-consistency.mjs --json | python3 -c 'import json,sys;json.load(sys.stdin)'  # 纯 JSON
     npm test                                     # 全链
⑥ 回退位：若 ③ 失败，②tag 可删、④不动；若 ④后门禁红，先查 tag 是否真打了 / publish 是否真上 registry。
```

理由：④ 之前 registry 已有该版本，C14d 从「发布前豁免」直接走到「ok 对账」，不存在红窗口；
同时 C14b 在 ④ 之后才有 tag 可比（②已打），也不存在「已发布却无 tag」的红窗口。

## 3. 备选方案（不采纳，仅备案）

给 C14d 增「已发布但 registry 未见」的显式窗口态（WARN / UNVERIFIED，不得 PASS 装绿）。
**不采纳的原因**：B1 的 P2 判据正是为「声明已发布而 registry 没有」这个洞建的（G-P2-a 反向），
把它降成 WARN 等于把该洞重新打开；顺序问题应当用顺序解决，不应削弱真值判据。

若 release 线坚持要窗口态，判定入口已就绪：`scripts/lib/npm-truth.mjs` 的 `decideNpmTruth` 是纯函数，
加返回值只改一处，但**必须同步加反向对**（改回 strict 后 G-P2-a 必红），否则不放行。

## 4. 发布期需要盯的三处口径

1. **C21**：发布前豁免要求在翻词后失效——本次已按 C21 守卫**实际删除** expected-skips.json 里 C14d/C14b 两条 missing=发布前豁免词 的登记（6 条 -> 4 条），不留历史条目。
2. **C15/C7**：翻词后回到严口径——README「当前发布」必须等于 package.json，且发布前豁免字样必须清零。
3. **C14d 的 registry 口径**：`DSH_NPM_REGISTRY` 缺省 = https://registry.npmjs.org；publish 后若 registry 缓存未刷新，
   宁可重跑（最多等 60s）也不要用 `--npm-truth=off`——那是知情跳过，会在 PASS_WITH_SKIPS 里留痕，不应出现在终局门禁。

## 5. 边界

- 本线（dsh-plugin-dev）**不执行** ②③④⑤ 中任何发布动作，只交付可发布树与门禁绿证据。
- 版本面已升 0.15.2（package.json / CHANGELOG / README / docs 四类同值），属「发布前准备」。
