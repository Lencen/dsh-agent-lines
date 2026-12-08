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
## b) P3-A：词表外状态位词 fail-closed（两侧同改非法词必红）

改动：C20 加 STATUS_DOMAIN（/发布|release|tag|pending|soon/i）+ KNOWN_NOTES 登记扩展注 + scanStatus 段级扫描——段含状态域 token 但既非词表词也非登记扩展注 ⇒ 红「词表外状态位词」（与「状态不同」并列独立红锚）；w12 补 G-P3-d 用例（Lead 09:42 复现形态：zh 0.15.1 加「马上发布」/ en 加「very soon」）。

登记扩展注（真实语料 61+61 头全量枚举实测，词表外状态位段仅此四段）：zh「已打 tag」「GitHub Release 为预发布」；en「tagged」「npm pending」。

实测原文：
- node scripts/check-docs-consistency.mjs ⇒ DOCS_CONSISTENCY: PASS (26 checks) rc=0（61 版零误伤）✅
- node --test test/w12-doc.test.js ⇒ 13/13 rc=0（含新 G-P3-d）✅
- DSH_DOCS_STATE_WORD_REVERSE=2 … G-P3-d ⇒ rc=1（=2 枚举放开下 G-P3-d 经「状态不同 released vs very soon」仍红——断言成立，=2 红集保持精确）✅
- DSH_DOCS_STATE_WORD_REVERSE=1 / =2 定点红锚不因本修漂移（G-P3-a/G-P3-b 各自精确红）✅

施工排障（实测）：w12 全量两轮各 2 红（G-P1-a/b、P3-D/G-P2-a）均系 C14d npm view 网络瞬断（UNVERIFIED 计数+1 / na≠mismatch）——单跑复验全绿，同 F2/F16 时序假红规则记档，非本修缺陷。
## c) P2-①：mode 3「不可达→当已发布」⇒ G-P2-b 必红

改动：NPM_TRUTH_MUTATIONS 补 3 号变异 R-P2-3——C14d 的两条 na 分支（ETIMEDOUT 超预算 + err 不可达）整体变异为 npmTruthResult='ok' + ok() 装绿（registry 不可达也当已发布）；反向开关守卫放行 NPM_TRUTH 1|2|3；ledger m-empty-state.reverse[] 挂 R-P2-3（len=12）。

施工排障（实测三轮）：①初版 from 只变异 err 分支——G-P2-b 夹具实测 duration 12.9s（>8s spawnSync 预算），失败形态走 ETIMEDOUT 分支而非 err 分支，变异不命中 ⇒ =3 下 G-P2-b 仍绿（假锚）；②from 字面量 err.split 的 \n 转义在 JS 双引号串里被解析为真换行（与 gate 源文本字面反斜杠+n 不匹配 ⇒ anchor-hit=0）——双反斜杠定形；③表结构闭合行两次错位（行级插入的闭合与缩进），逐一定形。终版双分支全变异——无论夹具走超时还是拒绝连接都装绿 ⇒ G-P2-b 必红。

实测原文：
- env DSH_NPM_TRUTH_REVERSE=3 node --test --test-name-pattern=G-P2-b ⇒ rc=1 精确红锚：not ok 1 - G-P2-b registry 不可达（等价断网）⇒ UNVERIFIED rc=2 + json npmTruth=na（不许 PASS）——rc=2/UNVERIFIED/na 断言在装绿形态下失守 ✅
- env DSH_NPM_TRUTH_REVERSE=3 … G-P2-a / G-P2-c ⇒ 均 ok（mismatch/ok 路径不受双 na 分支变异影响，=3 红集精确）✅
- node --test test/w12-doc.test.js ⇒ 13/13 rc=0 ✅
- =1 红 G-P2-a、=2 红 G-P2-a+G-P2-c（旧锚不漂移）✅
## d) P2-②：mode2 附带红隔离声明（P3-D 整体 rc 用例）

背景（实测枚举）：DSH_NPM_TRUTH_REVERSE=2 是树级变异（registryBase 退本地不可达）——凡跑 gate(TREE) 且断言整体 rc 的用例都被连带。修复前全量 =2 红集：G-P2-a、G-P2-c（设计锚）+ P3-D「门禁整体 rc==0」（附带红）；G-P1-a/G-P1-b 用例显式 --npm-truth=off 不受影响（此前一轮红系 npm view 网络瞬断，与本变异无关，单跑复验绿记档）。

处置（隔离方案，Lead 09:42 d 项两可之「或隔离」）：P3-D 整体 rc 用例加条件 skip——DSH_NPM_TRUTH_REVERSE === '2' 时跳过，skip 文本写明「mode2 树级变异连带 C14d na rc=2——非本变异对象；已知附带红，隔离声明」；其余模式（正向/=1/=3）零影响。

实测原文：
- env DSH_NPM_TRUTH_REVERSE=2 node --test test/w12-doc.test.js ⇒ rc=1，红集= G-P2-a + G-P2-c（两条设计锚，精确）；skipped 1（P3-D 带声明文本）✅
- node --test test/w12-doc.test.js ⇒ 13/13 rc=0 skipped=0（正向不受隔离条件影响）✅
NaN
## 连锁（四修 a 引发，独立 commit 落链）：F11 导出树 0.11.6 目标态同步

现象（npm 全链实测 363 pass 1 fail）：F11 断言 PASS_WITH_SKIPS 失守，导出树门禁 C20 红「0.11.6 状态不同: zh=released en=unreleased」。

根因：F11 夹具每跑将源仓门禁脚本同步进导出树（四修 a/b 后为新版：EN 更序+未单独发布映射+fail-closed）；而夹具的 0.11.6 patch 目标态停在 P4 时代 patched 形态「已发布；未单独发布」（导出树共享文件残留该态）——新门禁下 zh=released vs en=unreleased 异态。

修法：夹具目标态改为源仓原史「未单独发布；内容并入 0.12.0」（四修 a 口径：原史+映射吸收复合注）；旧 patched 态自动还原；幂等。

实测：timeout 300 node --test --test-name-pattern=F11 ⇒ 1/1 rc=0（PASS_WITH_SKIPS (26 checks, 1 skipped)、C20 60 versions aligned）；npm 全链复跑见终报。