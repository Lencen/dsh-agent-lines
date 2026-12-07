# 反向证据（B1 四修 2026-12-07）：P3-B / P3-A / P2-① / P2-②（Lead 09:42 唤醒，终报不予验收的返工）

四修总纲：每项一 commit（禁 amend）；a 恢复 0.11.6 原史+补映射；b 词表外状态位词 fail-closed 红锚；c 补 mode3（不可达→当已发布）⇒ G-P2-b 必红；d mode2 附带红隔离声明。

## a) P3-B：0.11.6 恢复原史 + C20 映射（不改历史）

改动：CHANGELOG.md:282 由「## 0.11.6 (2026-11-11，已发布；未单独发布；内容并入 0.12.0)」改回原史「## 0.11.6 (2026-11-11，未单独发布；内容并入 0.12.0)」；C20 词表/映射补「未单独发布」→ unreleased（与 en 原史 unreleased; folded into 0.12.0 同态）。

施工中发现并修复的真根（实测）：EN_WORDS 原 ['released','pending release','unreleased'] 顺序下，findEn 对「unreleased; folded into 0.12.0」先撞子串 'released'（includes 无词边界）——0.15.1 全量期两侧恰好同判 released 而假对齐；恢复原史后暴露为 0.11.6 zh=unreleased en=released 红。修法：EN_WORDS 更序为 ['unreleased','pending release','released']（先匹配更具体的词），61 版全对齐。

实测原文：
- node scripts/check-docs-consistency.mjs ⇒ DOCS_CONSISTENCY: PASS (26 checks) rc=0；C20 … (61 versions, all aligned) ✅
- node --test test/w12-doc.test.js ⇒ 12/12 rc=0 ✅
- DSH_DOCS_STATE_WORD_REVERSE=1 node --test --test-name-pattern=G-P3-a ⇒ rc=1 精确红锚：not ok 1 - G-P3-a 只改 CHANGELOG.md 一侧状态词（en 不跟）⇒ C20 必红 ✅
- DSH_DOCS_STATE_WORD_REVERSE=2 node --test --test-name-pattern=G-P3-b ⇒ rc=1 精确红锚：not ok 1 - G-P3-b 词表外状态词不入合法面（zh 非法词 + en released ⇒ 异态必红）✅（=2 变异锚已随新词表同步：马上发布/very soon 入枚举+映射 → G-P3-b 断言失守红）

w12 STATE_WORD_MUTATIONS=2 的 from/to 与新词表同步（含「未单独发布」条目）；C20 块注释移至词表三行之上（保持 from 锚形态稳定——施工中两次锚失配均为此类，已修）。