# PLAN-0.15.2 —— 0.15.2 立项方案（定稿 · 登记态）

> **批准件两句**（原文摘录；出处 /media/xiaoqi/数据/tmp-work/plugin-line/D-RULINGS.md）
>
> **D929 ｜ 2026-12-03T11:37:03+08:00**：「★★★0.15.2 立项签字：QA 收口轮 ❌=0 通过（P4 报告），Lead 签前现取抽验四项全过……定稿=e32127e+批准件两句+§10.1 重刷，由 dev（唯一写者）落 p9/0.15.1 docs/PLAN-0.15.2.md 登记态，先门禁后 commit，报 tip/sha256 我对表。」
> **D934 ｜ 2026-12-03T11:50:56+08:00**：「★差异单认讫+签字基准切 354c881……11 hunk 集外=0，『判集外即 revert 不辩』条款入审计样板……引用三件套（commit+行数+md5-16）升为全线标准。」（D935 11:53:39 追认 v0.12 并下收口铁律：下一笔 commit 只许是定稿落树，P5 靶=落树报告的 tip+sha256）

**落树三件套（D934 全线标准 + F4 口径：名字 / 哈希 / 时刻同行）**

```text
定稿来源     /home/xiaoqi/DSH使用/plugin-team/dev/2026-12-03-PLAN-0.15.2-draft.md
来源 commit  plugin-team f88c9cf  现取 2026-12-03T11:58+08:00  porcelain=0
来源身份     522 行 / md5=ddf454ef29fbd82eaffca559726e2c5b
签字基准沿革 e32127e(v0.9.1 冻结) → 3ceb39e(v0.10) → 354c881(v0.11) → aaf6e2d→b475ffe(v0.12 amend 取代) → f88c9cf(差异单同步)
执行仓基线   p9/0.15.1 tip=f41d68a（11:07，porcelain=0）｜范围事实源 docs/ROADMAP-0.15.2.md sha256=93fff7ce…（53 行）
复跑包       §10.1 五项现取 2026-12-03T11:49:46+08:00（dev 实跑：门禁 rc=0 PASS 24 checks／棘轮 rc=0 但存量 RED 33 项／自检 rc=0 E1.2 5 样本）
落树纪律     先门禁后 commit；落树笔 8ac60c1（12:00:08，sha256=f108d470…）；**修订 1 为 D946 追认的定稿后勘误 commit**（十处并改一笔，见 §6 拆态与 §1 第 11、12 条）
```

**锁定态声明（D929）**：0.15.2 的范围、判据、反向行、迁移口径（additive-only）、饥饿两式、白名单四类已全部锁死；写码等用户「解闸」，本线无权自行开工。

> **C7 拆写脚注（落树时新增，非草案内容）**：本文件凡出现 C7 黑名单的那个四字状态词（CHANGELOG 中英对照里中文侧的用词），一律拆写为「待·发布」——中间点为防子串命中而加，语义与原文一致。
> 
> 原因不是绕闸，而是**当场实证**：本方案 §3 P3 与 §9 D-6 预判「P3 引入的中文状态词与 C7 黑名单同词 ⇒ 判据互咬」。11:58 落树跑门禁时 C7 真的咬了本文件 4 次（FAIL C7：docs/PLAN-0.15.2.md contains 该词）；拆写后 11:59 第二次跑又咬 2 次——**第二次是脚注自己重述原词造成的自噬**。两段都记入落树报告，作为该风险的第一、第二次现场复现。
> 
> 处置归落：不改判据，只改本文件措辞（属 §1『判据改动分三档』条〔现第 9 条；a18b5d5 时为第 8 条〕的 (a) 档：消歧改措辞，谁种谁自办）；判据本体的互咬修法仍在 §3 P3 与 §9 D-6，本脚注只是让登记态文档能通过现有门禁。

---
# 0.15.2 立项方案（草案 v0.1）

> 起草：dsh-plugin-dev ｜ 2026-12-03 ｜ 范围事实源：`/media/xiaoqi/数据/tmp-work/p8-vendor/docs/ROADMAP-0.15.2.md`（sha256 f4ca635402c668c7…，blob 20c4b4c7，16 项三组，登记态在 p9/0.15.1）
> 本文件只做四件事：给每项**目标一句话 / 方案与取舍 / 验收判据细化 / 反向测试对**，并过 8 维。**不含代码**。
> 状态：草案，未过 QA；执行冻结期内不建开发分支、不派工单、不写产品代码（解闸等用户令）。

## 0. 身份头（报告自带上下文，纪律 31）

```text
被测对象  dsh-agent-lines 0.15.2（未开工）；当前已发布 v0.15.1（tip=bae3969 收口，tag 已打）
执行仓    /media/xiaoqi/数据/tmp-work/p8-vendor  分支 p9/0.15.1  tip=f41d68a（取样期间五次前移：1c7cd99→494cfa9→050b56f→95f0999→f41d68a，末笔是 QA 维 7 升级后的 P4 口径纠偏）porcelain=0；范围事实源 sha256=93fff7ceda5afc75a18deb803b9743828c71e04564048a1358e1b08514ed92a0
主检出    /home/xiaoqi/DSH使用/dsh-agent-lines   分支 main  tip=bae3969（main 内无 ROADMAP-0.15.2.md）
证据仓    /home/xiaoqi/DSH使用/plugin-team       tip=b6e2366（本方案 v0.3 提交；前一笔 2ce4e95=v0.2）porcelain=0
平台侧    /home/xiaoqi/lions（prio/信封/发送工具在此仓，非插件线所有）
取样时刻  2026-12-03T10:30:46+08:00（date 现取）；初稿 v0.3 修订于 10:56（补 §4/§6/§8/§9/§10 与 D-2/D-8 取证结论）
```

## 1. 全局约定（16 项共用法，先定再写单项）

1. **判据四档 rc**：0 PASS / 1 业务 FAIL / 2 无法判定 / 3 调用方用错。判据 main 开头 `failOnUnknown(name, argv, {flags, prefixes})`，未知参数 → 2，不许静默当 0。
2. **空集 fail-closed**：`total == 0 ⇒ 红`（或按 P1/P6 口径显示「未检」并降 INFO）——四种形态（静默跳过/静默空集/静默少判/静默覆盖）一律不许出现。
3. **FAIL 行必须打条目名**：只报 `FAIL (1/92)` 视同没报；时序失败与内容失败**分列计数**，汇总行不合流。
4. **报数两段式**：审多少 / 需修改多少；分母不由被审方自己改；PASS 项不得记成「已改」。
5. **反向测试对四要素**（每项至少一对）：做坏动作（文件:行 或 开关=<n>）／预期红**落在哪一条用例**（不许全量一起红）／开关或 diff 位置／复跑命令。开关沿用仓内惯例 `DSH_<面>_REVERSE=<模式号>`＋表名 `REVERSE_MUTATIONS`（name/expect/file/from/to）。**现存量实测：16 个真开关 + 55 个带编号突变点 + 16 个旁挂 diff 夹具**（`DSH_REVERSE_BASE` 是副本基址、不是开关，我初稿写「17 个」把它算进去了，已更正）。清单与读取点见 §9.1 附录 A。
6. **覆盖声明三维**：类型维（不测哪类问题）／来源维（实测 vs 源码推理）／版本维（哪条不在这个包里）。任何「N/N 全绿」必须同屏给这三行。
7. **编号不共用**：本方案引用旧批次项一律写「U-PLUG-04（0.14.4 编号系）」或带文件锚，**不得裸用 P5/P6**——0.14.4 的 P5=busy 短退避、P6=心跳降频（已落地，lib/delivery.js:21-22/:75-83/:120-123〔实〕），与 0.15.2 的 P5=活性/计时解耦、P6=空表分母**同号不同物**（Lead 2026-12-03 撞名警告，D905/D906 数数案同族）。16 项一个不减。
8. **标识即冻结**：commit 号一律 `tip=<sha9>`（send 侧锚校验按本仓解析 `HEAD=`，跨仓会拒发）；远端态引用前当场 `ls-remote`；证据引用 manifest 行（名字+内容哈希+时刻同一瞬间）。
9. **判据改动分三档，档位决定归属与批次**〔源：Lead 2026-12-03 10:39 对 C7 假红的 (a)(b)(c) 裁定〕：**(a) 消歧**＝只改措辞/词表命中，判据本体不动 ⇒ 谁种的红谁当场自办（本方案里 D-6 即此档）；**(b) 修判据**＝改扫描面/判定逻辑 ⇒ 必须配自己的反向对，且**不得混进已封顶的功能批次**，登记为维护期候选；**(c) 开豁免**＝给判据加上下文例外 ⇒ 默认否决（判据自己造洞）。凡本方案 P 系列出现「判据红但业务没坏」，先问落在哪档，再谈谁做、排哪批——禁止把 (b) 说成 (a) 顺手带过。
10. **状态类断言交件前重取**：凡引用 rc / tip / porcelain / 台账是否为空一类会变的值，必须在**交件动作前最后一次**现取并标时刻；`上一轮实测`不等于当前事实。本方案自纠一次：我 10:52 交初稿时引用的门禁 rc=1 是 10:36 的采样，而 Lead 10:39 已修毕 ⇒ 陈旧 13 分钟，被 Lead 10:53 指正（这是 F3「远端事实必现取」的本地同族，不是 F5 抄错数）。**后半句（Lead 12:02:29 口述定形，修订 4 落）**：凡引用 commit 标识，**取指动作必须发生在发信动作之前一步**；amend/rebase 使旧标识作废——**作废不丢人，引用作废才是**。〔本句诞生于其作者自己的第 2 次违例：Lead 10:43 未声明搜索范围、11:22 转抄 QA 旧值（后者经 git 复现改定性为陈旧引用，见附录 B 终形）；本线同族违例＝12:33「ROADMAP 复计数句=0」声明范围不足。12:02 批准、13:05 才发现没落——**已批未落本身即本条的第一判例**。〕
11. **对齐上级口径=并集，不是替换**〔源：dev 2026-12-03 12:12 自曝 + D945 裁定入 §1〕：照抄上级（ROADMAP / Lead 信）口径句时，**上级句常是本线句的下限而非上限**；对齐动作必须取本线旧文与上级句的**并集**，删掉本线更强机制即构成判据退化。防法（P7 方法）：改前对上一版 `git diff` 或 `git log -S '<能力词>'`，改后按**能力词表**逐词 grep——缺词＝退化，目测引用句作废。本案实证：v0.7 对齐 f41d68a 三分口径时删掉了 btime+starttime 二次判／勿复制第二份实现／LOCK_UNVERIFIABLE 出口（git 2ce4e95 加、014d043 删），两轮审视均未对旧版 diff 故放行。
12. **§1 条目签发后禁插号**〔源：dev 12:14 自曝编号位移错配 + D947 批准〕：条目一经签发不在中间插号，新条一律追加到本节末尾；正文与他线引用一律按**条目名**或「名+号」双写（例：§1『判据改动分三档』条〔现第 9 条；a18b5d5 时为第 8 条〕）。理由：判据正文的编号是**外部接口的地址**，中途插号＝改地址不通知，上级按下级编号写引用天然悬空。本两条即按本约定追加于末尾。**跨文档引用两制〔D952 定形，本条即其首次适用〕**：① **活引用**只写「文件名＋判据/条目名」，**禁行号、禁复述原文**——复述等于把活文抄成死文，对方一改我就陈旧（本案 D-12 行抄了 ROADMAP 句子+行号，:48/:49 漂一位即由此来）；② **快照引用**可带原句，但必须标〔as-of commit＋时刻〕声明当时态——取证句是证据本体，一刀切禁复述即毁证。旧哈希（如 93fff7ce）按 **D953 封存制**处理：历史裁文里当时为真者不追改（旧而不假，追改日志才是造假），**现值唯一居所＝§10.1「只作现取」行**。**生效域与存量基线（防本条把自己写成常红判据）**：本制自修订 2 起对**新增引用**生效；正文既有跨文档行号引用共 **8 处**（短式 ROADMAP 第 8／17／18×3／50 行，绝对式 docs/ROADMAP-0.15.2.md 第 18／49 行）列为**存量基线**——本句刻意用「第 N 行」写法，否则基线声明自身会命中自己的测量口径（今日第三次自噬：C7 字面两次、此一处），按 D954 硬顶进 QA P7 意见单，收口前不追改、**禁止新增**，改一处减一处（与 mechanism-coverage 同族棘轮口径）。理由：一条正文自己违反 8 处的绝对禁令＝永不转绿的报警器，等于没有判据（修订 3 把本句数字与上文「8 处」对齐——原写「10 次」系修订 2 自引入的自相矛盾）。**封存制与更正制并立（D966 定形，修订 3 入）**：**旧真值封存**——历史裁文里当时为真者不追改（D953）；**当时即为错的判断就地改**，改处必须留〔勘误＋原句所在 commit〕指针（本案首例＝附录 B 那条「手抄偏差」，意见单 #14）。一句判据：**封存的是历史，不是错误**——否则封存制沦为错判的保险箱。同批刷：本条上文「存量基线」为 **8 处**，句尾旧写「违反 10 次」系修订 2 自引入的数字矛盾，属 #12 同类（计数必须等于现读）。**计数亦是引用，同受两制**〔Lead 12:50 ⑤ 明令入本条尾；13:05 未落、13:19 QA 复核 grep 四词全 0，按 D976 三问表「欠→清」自落，不再候字〕：**活计数须可复跑**——能由命令现算、随正文同变的数（如台账行数、八维 ✅/⚠️ 数）；**快照计数须标 as-of**——〔as-of commit＋时刻〕并注明「此为当时态，现值以本体为准」。本案两个搅乱全场的数（ROADMAP「16 对反向」、门槛「⚠️=5」）根子同款：**计数被当成结论抄，而没人给它跑复跑闸**。
13. **patch 锚定与尾巴断言**〔源：dev 12:0x 自请 ＋ Lead 12:08:29 批准（(a) 档，不占 16 项）＋ D976 定容入修订 4〕：凡脚本化改文档/代码，锚必须是**整行唯一匹配**（命中数 ≠ 1 即中止且**不写盘**）；改后必须跑尾巴断言——**旧句 grep = 0 且新句 grep ≥ 1**，不过即 revert；**禁止用行号当锚**（前一笔插入即位移）。〔案例注脚三笔，全为本线自曝：① 修订 3 首跑 op2 以行号定位 MISS（前笔插入 2 行致全表偏移），中止后现取行数仍 556、sha256 前缀仍 9c7ce1db、目标句命中 0 ⇒ **「全成才写盘」实证成立**，本条反向对首战即此；② 同日「声明无本体」一口——提交信息写「同批刷 10 次→8 处」而活句未改；③ 探针假 0 一口——函数调用外多套一层转义引号致 20 词全 0。**提案人兼违例人**：本条由 dev 自提、自请落 §1、且自曝「我自己提的规则我自己没落」，系 §1 第 10 条双向性的最后闭环。〕

## 2. §1 判据补强 P1–P6（六项，来自 0.15.1 实战暴露）

> 行号全部现取自 /media/xiaoqi/数据/tmp-work/p8-vendor（tip=494cfa9，2026-12-03T10:36:03+08:00）。
> 标注：〔实〕=读盘/复跑实测；〔推〕=源码推理未实测。下面每条判据都写清「正向怎么绿、反向怎么红」。

### P1 缺数据不许装绿
- **目标一句话**：让「没东西可检」从 PASS 里消失——显示「未检」，计入独立计数，不参与百分比。
- **现状〔实〕**：SKIP 有显示但仍按通过计。装绿面 `scripts/check-docs-consistency.mjs:363`（无 tag → `checks.push({pass:true, detail:'SKIP…'})`）、`:606-611`（有 SKIP 只把总结降为 PASS_WITH_SKIPS，rc 由 :614 决定=0）；`scripts/check-empty-state.mjs:190-191`（找不到 Chrome → SKIP 且 exit 0）、`:1007`（exitCode 完全不看 skips）。已有正例面（可抄）：`scripts/board-line-tasks-fixtures.mjs:38-39/:44-45`（--require-all→rc=2）、`scripts/check-test-set.mjs:25-27`（0 单测→rc=1）。
- **方案与取舍**：新增第四态 `UNVERIFIED`（rc=2，不进 PASS 计数），SKIP 行必须写「缺哪个对象」。**取舍**：正常全量跑历史上就有 skipped=2~4（0.15.1 台账），一律降 rc=2 会把门禁做成常态红 ⇒ 分两类：**预期跳过**（在夹具白名单里登记，计 INFO，rc 仍 0）与**意外跳过**（未登记 → rc=2）。白名单落 `criteria/`，与 P6 共用一份「被检对象事实源」。
- **验收判据**：G-P1-a 删除被测对象 → 该行显示 UNVERIFIED 且 rc=2；G-P1-b 总结行 skipped>0 而 FAIL=0 且未登记白名单 → 必红；G-P1-c `--json` 出口含 `unverified=N`（沿用 0.15.1 ⑫ 取证接口，发布前必跑）。
- **反向对 R-P1**：把 :1007 改回「不看 skips」→ G-P1-b 必红；把 :363 的 UNVERIFIED 写回 `pass:true` → G-P1-a 必红。开关建议新增 `DSH_UNVERIFIED_REVERSE=1|2`（现有 17 个开关无一覆盖此面〔实〕）。

### P2 声明与现实对账（npm 真值）
- **目标一句话**：文档敢说「已发布 vX」，就去 npm 问一次真值，问不到就算「未检」，不许自己跟自己盖章。
- **现状〔实〕**：全仓零 npm 真值调用（grep `npm view`/`registry.npmjs` 在 scripts 内 0 命中；scripts 里的 fetch 只有 127.0.0.1）。现有代理链：C14 三处同值（:315-332）、C14c market-index（:334-348）、**C14b released==最高 git tag（:354-371，本地 tag 代理）**、C15/C16（:398-442）。
- **方案与取舍**：新增 C14d「npm 真值」：`--npm-truth=auto\|on\|off`，auto=可达则查、不可达则 **UNVERIFIED**（走 P1 口径）。**取舍**：门禁本体是纯静态的，引入网络调用要防两件事——离线必红（用 UNVERIFIED 消解）与慢网拖时（预算 5s，超时即 UNVERIFIED 并报数值）。
- **验收判据**：G-P2-a 三处版本号+tag 一起改成 npm 不存在的值 → 现有判据全绿（已知洞），加 C14d 后必须点名；G-P2-b 断网/npm 不可达 → 必须 UNVERIFIED 且 rc=2，不许 PASS；G-P2-c `--json` 含 `npmTruth=ok\|na\|mismatch`。
- **反向对 R-P2**：npm 分支写成「查不到就当已发布」→ G-P2-b 必红；C14d 的 registry URL 改回本地 tag → G-P2-a 必红。开关 `DSH_NPM_TRUTH_REVERSE=1|2`。

### P3 中英状态词互锁
- **目标一句话**：同一个版本在中英文里只能是同一个发布状态，一侧改了另一侧没跟，必须红。
- **现状〔实〕**：C4 只捕 `^##` 后的版本号，「，待·发布/已发布」后缀在捕获组外（:99-106）；C5 的 unreleased 只读 CHANGELOG.md 头行（:113-114），.en 不参与；C7 文件清单**明确排除 CHANGELOG**（:146-147）；C1 只保证互指链接可解析不判文本（:53-72）。实物对已经各说各话：`CHANGELOG.md:125`「(2026-12-01，待·发布)」vs `CHANGELOG.en.md:124`「(2026-12-01, pending release)」。
- **方案与取舍**：新增 C17 逐版本状态词对账——中英各自解析成同一枚举（released/pending/unreleased），按版本号 join 比对；**互指注释双向句纳入同一条判据**（ROADMAP 要求）。**取舍与连带风险（必须写死）**：本项引入的中文词「待·发布」与 C7 黑名单**同词**（:151），判据之间会互咬——见 §9 D-6，先定「CHANGELOG 是状态词事实源、C7 不得扫状态词」的优先级，否则 P3 一落地就制造新假红（今天 ROADMAP 的 C7 假红就是同一根因的另一面）。
- **验收判据**：G-P3-a 只改 CHANGELOG.md 一侧 → 必红（当前不成立〔实〕）；G-P3-b 中英同时改成非法状态词 → 必红（枚举白名单封闭性）；G-P3-c 互指双向句缺失 → 必红。
- **反向对 R-P3**：只改一侧门禁 rc 不变 ⇒ 反向对失败 = 该判据无效（ROADMAP 判据原话「故意只改一侧→必红」）。开关 `DSH_DOCS_STATE_WORD_REVERSE`。

### P4 死锁要认尸
- **目标一句话**：锁主判死要分「读不到」的两种原因——进程真死 vs 内核不让读（hidepid），前者清尸，后者不许当成死锁一刀切；不再白等 90 秒。〔口径源：docs/ROADMAP-0.15.2.md:18 @tip=f41d68a，Lead 11:07 按 QA 维 7 升级所改〕
- **现状〔实〕**：`scripts/check-empty-state.mjs:234` 机器级全局锁（tmpdir()/dsh-empty-state-chrome.lock）、:240 锁内容 JSON{pid,startedAt,tree,argv}、:254 kill(pid,0)、:256 读 /proc/pid/cmdline、**:257 `if (holderCmd && !holderCmd.includes('check-empty-state')) alive = false`**、:259-263 清尸留痕、:266-268 删不掉→FAIL rc=1、:274 CDP_LOCK_TIMEOUT。缺口正是 :257 的 `holderCmd &&` 短路：**cmdline 为空或读不到 → 判活 → 白等**。
- **附带新风险（取证子 agent 实读发现，必须入单）**〔实〕：:250 `holderCmd = j.argv.join(' ')` **不含脚本名**；/proc 不可读（hidepid）时 :256 保留该值 → :257 判 `alive=false` → **把活着的持锁者判死并抢锁 = 双持 chrome**。即这一行同时在「空」方向拖时间、「非空无名」方向抢错锁。
- **方案与取舍**：:257 改**三分支判活**（与 ROADMAP 新口径逐字对齐）——① process.kill(pid, 0) 抛 ESRCH ⇒ 锁主已死，判死清理；② /proc/<pid>/cmdline 可读且 argv 拼串不含判据名 ⇒ 抢占了别人的锁，判死清理；③ cmdline 不可读（hidepid / 权限受限）⇒ **不判死**，且不得就此止步：先用锁内 JSON 的 tree+startedAt 与进程 **btime+starttime 二次判**（容差 2s，口径复用 /home/xiaoqi/lions/scripts/check-instance-lock.cjs:104-118，**勿复制第二份实现**）——二次判可识别 **pid 复用**（老 pid 已回收给新进程），可判者按活/死处置；仍判不了 ⇒ 锁龄在 LOCK_LIVENESS_MS 上界内等待 + 显式命名出口 **LOCK_UNVERIFIABLE**（≤15s；**即 ROADMAP:18 三分口径「显式 INFO」带内出口的具名实例，两文档同一机制同名同层，防两张皮**）；超上界才判死 + 报因。取舍：不能一刀切判死——那样会误清活锁导致**双持 chrome**（比原缺陷更坏，D-10）；也不能一律等待（90s 白等回来）。与 P5 接缝：等待时长与锁存活判定分属两条判据，改动不得让 :231 的 WAIT_TIMEOUT 变成两件事共用同一个数。
- **验收判据**：G-P4-a 预置空 cmdline 僵尸锁（/proc/1/cmdline 即空）→ 修复前基线白等并留日志、修复后 INFO 清尸 rc=0；G-P4-b SIGKILL 夹具留锁 → 下一位在 ≤N 秒内取得锁；G-P4-c hidepid 模拟（argv 非空不含名）→ **不得**清尸（防抢活锁，双向都要有）；**本机无 hidepid 挂载（现取 mount 表无 hidepid 选项，我与 QA 同口径），夹具以 cmdline 注入等价模拟**——把 argv 置为不可读等价态，断言同一条：不得清尸〔Lead 11:07 §1 末句；⚠️ 到期锚＝B1 交付时实测三分支，见 §7 五行清单维 7〕。
- **反向对 R-P4**：现有 `DSH_EMPTY_STATE_READINESS_REVERSE=20`〔实，test/empty-state-readiness.test.js:194-200 删的就是 :257〕覆盖「删校验」，但**无一条覆盖空串分支** ⇒ 新增 mode（建议 21）+ G-P4-c 的反向（把三分支退化为两分支 ⇒ 必红）。⚠ F15 用例会写 /tmp 全局锁并起 Chrome，**同树禁止并发**（章程红线）。

### P5 自检别挠自己（活性检查与计时解耦）
- **目标一句话**：测锁活性和测超时必须是两条互不扰动的路，不能一个常量同时驱动两路。
- **现状〔实/推〕**：:231 `WAIT_TIMEOUT`（env DSH_EMPTY_STATE_CDP_LOCK_MS，默认 90000）被 :274（锁等待计时）与 :287（DevToolsActivePort 轮询计时）**共用**，而活性检查 :252-258 就嵌在这个循环体内；捆绑面实证：test/empty-state-readiness.test.js:255 统一抬 180000、:534 F15 又压到 15000〔实〕。无任何独立性探针〔实 grep〕。
- **方案**：拆 `DSH_EMPTY_STATE_LOCK_LIVENESS_MS` 与 `DSH_EMPTY_STATE_CDP_PORT_MS` 两个预算（WAIT_TIMEOUT 保留为兼容别名=两路之和，打 DEPRECATED 警告一个版本）；活性检查移出计时循环。
- **验收判据**：G-P5-a 只调 lock 预算 → port 路实测耗时变化 < 容差；G-P5-b 只调 port 预算 → lock 路同理；G-P5-c 两路各自超时必须给出**不同**的 CAUSE 名。
- **反向对 R-P5**：把 :287 改回引用 WAIT_TIMEOUT ⇒ G-P5-a/b 必红。

### P6 空表不算全绿
- **目标一句话**：分母为 0 得出的百分比不许存在，只能显示「未采集」。
- **现状〔实〕**：装绿面 `web/vendor/board2-gap.js:198`（`ratio = N > 0 ? M / N : 0`）→ :202 打成 `data-gap-ratio="0.00"`、:201/:209 空表 banner 直接 hidden；更隐蔽的是 `web/vendor/board2-core.js:63-64`——真实阶段为 0 时用 :42 的 DEFAULT_WF **合成 7 阶段**，:67 的分母来自示例数据，:71 照渲染 pct%，只靠 :70「示例」badge 说明。门禁镜像同病：`scripts/check-empty-state.mjs:790-795`（E3.1/E3.4 期望 show=false ⇒ 空表判 PASS）、:840（E3.3 detail 打 '-' 而非「未采集」）。已合规面（可抄）：`web/member.html:410`、`web/workitem.html:424-425`、`scripts/check-empty-state.mjs:940-948`（⑦ RED_EMPTY_SET）。
- **方案与取舍**：`N===0 ⇒ ratio=null`，渲染层对 null 出「未采集」（与 P1 同一词表，别造第二个词）；**DEFAULT_WF 合成路径必须把该卡标为「示例数据」并从分母剔除**，而不是让示例数字冒充真实百分比。**取舍**：彻底移除示例合成会让空看板变成一片「未采集」，观感倒退 ⇒ 保留合成但**不参与任何比率与判据计数**，看板角标写明「示例」。
- **验收判据**：G-P6-a 清空夹具某页数组 → 该卡必须显示「未采集」且判据出 UNVERIFIED，不得 PASS；G-P6-b 全仓扫描 `? x / N : 0` 型 0 兜底，命中清单必须为 0 或逐条登记；G-P6-c 静态冒烟（`scripts/board2-views-smoke.mjs`，实测 PASS (40 checks) rc=0）新增 V 条盯 null 渲染。
- **反向对 R-P6**：把 board2-gap.js:198 的 `:0` 改回 `:null` 的反向（即 :0）⇒ G-P6-a 必红；把 board2-core.js:67 的分母改回 DEFAULT_WF 长度 ⇒ G-P6-b 必红。

> 六项小结：P1 部分｜P2 未实现｜P3 未实现｜P4 部分（+抢活锁新风险）｜P5 未实现｜P6 部分。
> **落判据前置**：现 tip 门禁本体红（C7 假红，见 §9 D-6），不处理则「正向全绿」在这条树上做不到。

## 3. §2 流程与工具纪律 F1–F5（五项）

> 归属先划清：**F1/F3/F4/F5 的机制主体在 lions 平台仓**（scripts/macs-line-send.cjs、repo-lock.sh、check-instance-lock.cjs），插件线无权改（章程第 4 节）。本线对这几项的交付物只有两种：**方案与判据设计** + **给平台线的反馈单**；能在本线落地的只有插件仓/协作仓内的验收器与夹具。F2 本体在 plugin-team，本线可直接落。
> 〔实〕=读盘实测（行号/文件/行数/md5）；〔推〕=源码推理未实测（按只读令未跑任何 check-*.cjs 与 send --selftest）。

### F1 强杀留脏环境
- **目标一句话**：谁被 SIGKILL 打死，都不许把下一位拖住。
- **现状**：插件侧锁 liveness 已落地（check-empty-state.mjs:246-272〔实〕，两树 md5 同值 384dab41…〔实〕），反向件 mode20 删的就是 :257；平台侧成熟口径 check-instance-lock.cjs:13-21/:104-118（proc_start vs 锁 mtime，容差 2s）〔实〕、repo-lock.sh:346-372 STEAL〔实〕；但 macs-dsh-web-wake.cjs:40-42/:525 明写「SIGKILL 跳过 finally{unlock()} 留 stale lock」而其 selftest :55-77 **只测 SIGTERM**〔实〕；「重型运行一律后台化」在 lions/AGENTS.md grep「后台」=0 命中〔实〕＝**无规程件**。
- **方案与取舍**：判据点名的「holderCmd 空判死」= 与 P4 同一处改动（合并施工、判据分列，避免两条单改同一行打架）；夹具仿插件仓 test/crash-injection.test.js:54 的 `child.kill('SIGKILL')`。**跨仓件**：SIGTERM/SIGKILL 双模夹具属平台 selftest，本线只出反馈单 + 可移植夹具写法。
- **验收判据**：G-F1-a SIGKILL 留锁 → 下一位 ≤15s 取得并打印清尸留痕；G-F1-b 夹具跑完必须断言 `test -e /tmp/dsh-empty-state-chrome.lock` = FREE（无残留）；G-F1-c 「后台化」规程件落 AGENTS 后，抽查 3 条重型命令必须带后台化写法（只报不拦）。
- **反向对 R-F1**：删 :257 → mode20 反向已红（存量）；把「空 cmdline → 判死」改回「判活」→ G-F1-a 必红。

### F2 说做了要有本体
- **目标一句话**：交付必须附对方**亲手可复跑**的东西，且复跑两种模式结果一致。
- **现状**：出厂判据 A/B/C 已成文（CRITERIA-DEFECTS-0.15.1.md:294-302〔实〕，另有 D/E 两段在 tasks/2026-12-02-0.15.1-CONSOLIDATED.md:33-49〔实〕）；反向突变件 15 枚 mode{5..20}.diff〔实〕；「两种模式一致」**只有个例**——verify-release-0151.sh:6-8 已知答案门、tools/repro/verify-c19-pair.cjs:38-41 的 expect=prefix\|postfix〔实〕；tools/verify-release-asset.mjs 的 --mode-policy 已证「同一 commit 两政策出两 sha，须显式归因」〔实〕；探针 132 个仅 3 个有 selftest 入口（probes-selftest-判据-移交devops-2026-12-02.js:12-13〔实〕）。
- **方案**：给验收器加 **D 段=非确定性门**：同 REPO 连跑两次，归一化后比 FAIL/PASS **行集合**（不比 rc——0.15.1 已证 rc 相同不代表集合相同），不等即 `bad NON_DETERMINISTIC_VERDICT`；check-empty-state 自检加「--print-check-count 与全量跑 judged 计数一致」双模式对账。
- **验收判据**：G-F2-a 同一交付件被验物连跑两次集合必须一致；G-F2-b 故意注入一条环境相关断言 → D 段必须报 NON_DETERMINISTIC；G-F2-c 交付信缺「本体」（无可复跑命令/无文件锚）→ 抽查记形态。
- **反向对 R-F2**：D 段改成只比 rc ⇒ G-F2-b 必红（比 rc 相同而集合不同 ⇒ 漏判）。
- **交付面扩两句**〔Lead 11:34 批准件；D962/D966 裁入修订 3。此二句本为 D929 ① 签字要素之一，11:37 签字时我未落，差额由 dev 12:43 重读签字件发现——见意见单 #11〕：**断言对象含「线自己的报告文本」**——凡 present 态声明（「已落／已记／已入册／见 :N」＋文件或 commit 指针）所指锚点，必须在本体中命中，否则该声明视同**无本体交付**（与「说了没做」同罪，不是同轻）。
  第二条：判别只打 present 态。**引用态**（带〔as-of …〕的转抄，见 §1 第 12 条快照制）与**将来态**（「将落到／拟／待」）**不判**；豁免词表封闭，扩词须配自己的反向对。反向对照 **R-F2-c** 三向（假锚点必拒发且 outbox 零新件／真锚点对照必投／改将来态必不判）；rc 语义四档规格见意见单 #9，平台半边已由 Lead 12:42 转商业线工单（`plugin-line/outbox/commercial-f2ticket.md`）。
- **F2 案例栏（修订 4 补，D976 §2 令原样入）**：「**我自己提的规则我自己没落**」——§1 第 13 条由 dev 12:0x 自请、Lead 12:08:29 批准「落进 §1 或 §3 F2 交付面都行」，至 13:11 现取七词全 0（整行唯一／唯一匹配／唯一子串／整行匹配／替换后／机检尾巴／锚点错位）。它比 16-A 更难辩解，也正适合当 F2 的收口样本：**present 态声明的锚点，可以就是自己刚批准的规则**。

### F3 远端事实必现取
- **现状**：send 有**时刻防伪**两道真闸（:1193-1207 具名时刻晚于 now+60s → rc=3；:1216-1225 裸写「现取 HH:MM」超容差 → rc=3，容差 LIONS_CLAIM_TOL_SEC 默认 60s〔实〕）；但「**必须含现取行**」=零——不写时刻的裁文照发；且首行 HH:MM 闸只对 devops-line fail-closed（:1015 STAMP_SELF_LINES），其它线含本线只 WARN〔实，本次我发信就吃了这条 WARN〕。格式规范已在 CRITERIA-HEADER-SPEC-20261202.md:17-23/:42-45〔实〕，机检 check-criteria-header.cjs 迁移刚起步（population=668/full=2〔文档自述，推〕）。
- **方案与取舍**：**缺口不是「时刻写假」而是「可以没有时刻」。** 落点两条：(a) 平台侧 judgeNowlinePresence() 复用 :1015+:1452-1463 的双出口模型（扩线需商业线裁，:1007 注释写明）；(b) **低成本本线先做**——协作仓 tools/send.mjs 已有 {T}/{TS} 现取与 GATE_REF（mid+created_at+|d|s）〔实〕，把「派单必须含现取行」做成 Lead 侧包装件的 WARN+routing-tag 留痕，不动 lions 主干。
- **验收判据**：G-F3-a 派单正文无现取行 → 记形态（WARN+tag），抽查 N 条给出命中率；G-F3-b 引用远端态（origin/*、npm、GitHub release）而 ±1 行内无现取命令 → 必点名为违规；G-F3-c 现取时刻写成未来值 → rc=3（存量已成立，纳入反向对照）。
- **反向对 R-F3**：把「缺现取行」的出口写成静默放行 ⇒ G-F3-a 必红（回归为无检测）。

### F4 引用必须冻结
- **现状**：报文侧 manifest = **0**〔实 grep〕；最接近的是 send :1111 `_sum{file,file_sha256,lines,claims,…}`——**缺时刻**，而 :940 已有 isoTz() 可补〔实〕。判据层三元组已成型：check-identity-anchor.cjs:60-67 fileAnchor()=sha16+size+at、:99-108 judgeFile()（缺 --at → MERGE-SUSPECT rc=1；prev-sha16 不等 → DIFF-ANCHOR「两个 sha + 两个时刻都要留」）〔实〕。反例实证：CLOSEOUT-3ITEMS-2026-12-02.md:12-13 基点从 612 行/dbe1985… 漂到 614 行/a8ef3c6…〔实〕。**历史 manifest 归档 = 无**，所以「覆盖重跑后旧引用仍可对上」目前不可判〔实〕。
- **方案**：新增 append-only `run/manifests/<日期>.tsv`（名字+内容哈希+时刻+取数命令，同一瞬间落盘），引用只引 manifest_id；标记词并入 anchorClaimsOf :437 的正则族（HEAD|锚 → 加 证据|文件|快照），**必须沿用 :416-429 的引用态/讨论态豁免**，否则假拒会让人删锚（该文件 :407-409 语料实证过这条后果）；check-delivery-manifest.cjs:27 的「生成时刻」从引用单位降为辅助字段。
- **验收判据**：G-F4-a 覆盖重跑后，旧引用必须仍能在 manifest 里对上原哈希；G-F4-b 报文中每条 sha/md5 若无对应 manifest 行 → 记 UNANCHORED；G-F4-c 时间戳出现在「引用单位」位置（而非辅助字段）→ 点名。
- **反向对 R-F4**：manifest 落盘改成用 mtime 当内容指纹 ⇒ G-F4-a 必红（0.15.1 D890 已实证「md5 能救引用、mtime 救不了」）。

### F5 数字不许手抄
- **现状**：规矩齐全（LEAD-DISPATCH-2026-11-26.md:34/:98 报数四件套；SELF-CHECKLIST-lead §一/§四 两条事故；~/.dsh/AGENTS.md 通用纪律 1）〔实〕；机器件全在报表侧（check-flywheel-business.cjs:96「独立算 vs 快照数不等即 FAIL」= 同信两数的机器形态、check-agents-margin-trend.cjs:35-41 声明数须与现算字节一致、check-criteria-schedule.cjs:478-497 规则 135/136）〔实〕；**发送侧对数字零检测**〔实 grep：同信/两数 = 0 命中〕。
- **方案（与判据自洽：机器拦不住先规矩拦）**：send 加 judgeNumericClaims()——抽「数字+单位」为 claims，同行 ±1 行找锚，**锚正则从 check-count-identity-anchor.cjs:36-39 抽成 lib/numeric-claims.cjs 两边 require**（禁复制第二份，纪律 14）；同名指标两值 → WARN「退回重报」不阻断 + `--routing-tag verdict:num-two-values` 留痕；事后由判据升级为红。
- **验收判据**：G-F5-a 同一指标两个值 → WARN+tag，抽查记形态；G-F5-b 关键数字无现取处 → UNANCHORED；G-F5-c 引用态/讨论态里的数字不得咬（防假拒）。
- **反向对 R-F5**：把豁免面去掉 ⇒ G-F5-c 必红（假拒）；把检测改成静默 ⇒ G-F5-a 必红。⚠ 本次取证子 agent 自己手打过一次取样时刻并当场撤回补正——该实例应作为反例进方案附录（活样本，不是编的）。

> 五项小结：F1 半个本体（缺 holderCmd 空判死 + SIGKILL 夹具）｜F2 A/B/C 已成文、两模式一致仍是个例｜F3 防伪有、必现取无｜F4 报文侧从零但复用件齐全｜F5 规矩齐、机器件在报表侧。

## 4. §3 组织与协同治理 A / B / C / G9″（G12 见 §5）

> 现取时刻 2026-12-03T10:37:55+08:00，全部〔实测〕；标〔推〕处为源码推理未实测。四项机制主体都在 **lions 平台仓**，本线交付=方案+判据设计+反馈单（章程第 4 节），插件仓内可自落的只有 G9″ 的看板读取面。

### A 四源对账（registry ↔ 数据库 ↔ 运行实例 ↔ 会话绑定）
- **目标一句话**：四个权威源互相点名，改错任一处必须报差异（只报不拦）。
- **现状〔实〕**：五源真实数字——registry.json **members=21**（statusEnum active/seconded/project/retired）／charters **22 份 .md（21 实体 + README 模板，与 21 members 对齐）**／PG `lions_macs.agent_sessions` **70 行 / 37 个不同 label**／systemd `lions-client@`.service **25 实例且 25 active**／`~/.config/macs/lines/*.env` **25 个，DSH_SESSION_ID 25/25 有值且 ~/.dsh/sessions 目录全部存在**。现有件覆盖面：`check-team-consistency.cjs` rc=0 —— 只硬判 registry↔`etc/line-aliases.ownership`（:117），env↔registry 差集**是空实现**（:124 注释放行），**`dbAvailable` 硬编码 false（:145）⇒ DB 源永不接入**；`check-team-registry.cjs` rc=0；`check-team-naming.cjs` **rc=1**（3 条标题不符）。⇒ **A 是净新增：无任一脚本做四源互相点名。**
- **现场已躺着的差异（可直接当「故意改错」的替身证据）**〔实〕：① `dsh-plugin-core / dsh-plugin-frontend / dsh-plugin-release / dsh-plugin-uiux` **4 条线有 env+unit+DB 但不在 registry**；② **16 个 DB label 不在 registry**；③ `mind-line-3` registry 标 **retired** 且 note 写「client inactive/disabled」，实测 `is-active=active`、`is-enabled=enabled`、启动于 2026-12-03 10:04:16 —— **登记态与运行态相反，且 note 属不实声明**。
- **方案与取舍**：补齐 check-team-consistency.cjs:145/:124 两个死分支，再加 unit 与 env-DSH_SESSION_ID 两源。**关键取舍（不写死就会永久红）**：21 vs 25 的差集必须有**白名单口径**（retired 保留行、插件子线是否入册、终端型 agent 不算线），否则判据第一天就红且没人知道该不该修 —— 与 D906 计数案同族：**先定义合法差集，再上判据**。
- **验收判据**：G-A-a 改错任一源（如把某 env 的 DSH_SESSION_ID 改成不存在的会话）→ 对账必须点名该源与该条；G-A-b 四源各自数字必须在同一 manifest 行内给出（名字+哈希+时刻，同 F4）；G-A-c **只报不拦**：rc 只能是 0/1（报），不得出现 3（拦）；「只报不拦」的**出处待指认**（见 D-8）。
- **反向对 R-A**：把 :145 的 `dbAvailable:false` 改回 true 但 SQL 取不到 → 必须 UNVERIFIED 而非 PASS（P1 口径）；把差集比对写成永空 → G-A-a 必红。
- **约束「只校验不拦截」的引用形式（Lead 10:59 撤回其 10:43/10:53 的作废裁定，统一式已换）**〔取证 2026-12-03T11:14:11+08:00〕：正文一律写 `只校验不拦截（I5，PHILOSOPHY.md:73）`。⇒ A 项对账判据的 rc 上限仍是「报」（0/1），不得出现拦截档；G12 同受此约束——插值是**调度**不是**拦截**，「急件挤掉或丢弃普通件」的设计一律否决，配额超限只做本轮降级排序、不丢消息（§5.3 兼容四条）。
- **本条留档的理由：它推翻过一次上级裁定**〔Lead 10:59 自证并撤回〕：他现取 docs/PHILOSOPHY.md:69-75 ⇒ I1-I7 全表在、:73 I5 原文逐字对、:8 明示「破坏任意一条即为 bug」、且带机检列；而他 10:43 下「全仓查无」时只 grep 了三个文件，已在信里自记 first violation of 他自己定的「查无先声明搜索范围」（当天第二次，D912 是手懒、这次是嘴大）。留此条不是争对错，是把「编号作废」这个错结论的**可复跑否证**留在案上：`grep -n '^| I5' docs/PHILOSOPHY.md` ⇒ :73。**两仓结案词〔Lead 11:17 msg_cf4de0f1 正式采纳，D954 核收〕**：插件仓 I5＝有效定义（PHILOSOPHY.md:73 中英双侧 + DELEGATION-POLICY.md:109 回链，三证齐）；**lions 仓无此编号——任何在 lions 语境引 I5 的句子视同幽灵**。本案终形＝此句，「作废／撤回」两态均已被它取代。
- **白名单纪律（两分法——Lead 11:21 主动修正其 10:43「每项必须带到期日」的绝对表述，我原样落文会制造误红）**：① **临时豁免**必须带到期日，到期未复活自动报红；② **定义性长期豁免**（retired 终态行、终端型 agent）不带到期日——写到期反而在到期时误红，但必须写明依据 + 终态性质。四类差集落位：插件子线 4 条（core/frontend/release/uiux）＝非永久合法 → 裁为「B 项回写落地后补登记」，到期日＝0.15.2 收口复核（我方域）；retired 线保留行＝长期豁免（依据 B 项 G-B-b「退役不删行」）；终端型 agent＝长期豁免（定义性：不是团队线，永不入册）；16 个 DB label＝逐个归类（终端型→长期豁免，漏登记→带到期日补登记，归商业线侧，不用我动）。
### B 建线/退役回写名单
- **现状〔实〕**：建线 `scripts/create-line.cjs`（110 行）**全文无任何 registry 写入**（grep registry 仅 :51 无关行）⇒ 建线不回写；登记靠人工二跑 `macs-team-create.cjs --register --add`（:160-166，且 :161 要求 label 已在 lines/ ⇒ 顺序耦合）。退役 :167-171 置 `status=retired + dispatchable=false`、**保留成员对象不删行 ✓**、写回带 flock(`run/team-registry.lock`)（:174-177，仓内锁非 /tmp 全局锁）+ .bak 备份（:178）。字段集合 18 个里**无 retiredAt 之类结构化退役时间**；`git log -- registry.json` 实测仅 4 笔；退役日期只活在 note 文本与 charter 正文（`charters/mind-line-3.md:5-6`）。会话侧另有 `handover-line.cjs` 标题【退役YYMMDD】+ `check-handover-retire.cjs`（A1-A12，selftest 十条反例全红＝能红），但与 registry/systemd/env **三处零联动**（mind-line-3 即实证）。
- **方案与取舍**：给 create-line.cjs 加 registry 回写（幂等、带 flock）；加 `retiredAt`（additive，与 G12 迁移政策同批）。**取舍**：不引入 PG 表（名单唯一实体保持 git 文件，否则 git↔DB 又要一处对账）。
- **验收判据**：G-B-a 建线一次 → registry 行数 +1 且字段齐全；G-B-b 退役一次 → **行数守恒 + 状态字段变 + 不删行**；G-B-c 退役后 `systemctl is-active` 与 registry 状态必须一致，不一致即点名（A 的联动件）。
- **反向对 R-B**：删掉 create-line 的回写 → G-B-a 必红；把退役改成删行 → G-B-b 必红。

### C 章程空栏计数进验收面
- **现状〔实〕**：21 份章程**七节全齐**，标题后无正文的真空节 = **0**（README 模板自身 5 个）；但 `asset-line.md` 仍是占位版（**8 处占位词**，registry.placeholderUntil=2026-12-05，check-team-registry 实跑唯一 WARN）；`dsh-plugin-line.md` 1 处 todo + **6 处空表格单元**；design-line/doc-mgmt-line/github-maintenance-line/inject-ops/macs-test-harness 各 2 处命中但属「原占位版已补全」的**历史叙述文本**（如 design-line.md:3），非真空栏；`flywheel-line.md:30`、`platform-data-line.md:29` 的 `n/a` 是口径要求的合法写法。落点最近的是 `check-team-registry.cjs:37-38`（缺节数）/:40-45（占位超期）——**输出文本而非 N 值**；全仓**无「章程空栏」开工闸**。
- **方案与取舍**：N = 七节内「（待 owner 补充）」+ 空表格单元 + 缺节 之和；历史叙述文本必须用**位置约束**排除（只统计节内首行/表格单元格，不统计引用块与括注），否则又是 C7 那种「扫到陈述自己的句子」的假红（与 D-6 同根，纪律 15 反向路径缺位的同族）。**取舍**：空栏率作 INFO，空栏**硬闸**只对「本轮声明已填全」的章程生效 —— 分两段，别把覆盖率做成永久红（纪律 23）。
- **验收判据**：G-C-a 空栏 N>0 时开工闸必须点名（文件:节:类型）；G-C-b 填全 asset-line → N→0 转绿（可转绿的正向路径，不是只会报警）；G-C-c 「n/a」与历史叙述不得计入 N（防误伤，配正例对照）。
- **反向对 R-C**：把统计面扩到全文 grep → G-C-c 必红（误伤 5 条历史叙述）；把 N 恒置 0 → G-C-a 必红。
- **交付面追加（Lead 10:43 裁定，源自我方取证「三条 team 判据 hasTimer=false + owner=unassigned」）**：**对账类判据必须自带计时与 owner**，否则「报」也是摆设——没人到点看。落法：G-C-* 每条登记 owner + 复看周期（计时），缺任一字段 ⇒ 门禁判红；本条自身配反向对 R-C2：把 owner 置空或 hasTimer 置 false → 必红。

### G9″ 团队技能归档
- **现状〔实〕**：三处团队目录**都没有 skills/** —— `lions/docs/team` 只有 charters/decisions/workspaces；`plugin-team` 16 个子目录无 skills/ 且无 registry.json；`plugin-line` 只有 `skill-backup-2026-12-01/` 一次性备份 + outbox/ 里 4 个 *skill*.md 外发件。六件套定义在 `macs-team-create.cjs:129` 文本 + :192 `six=[README.md,TEAM.md,registry.json,charters,decisions,workspaces]`，建目录在 :141 ⇒ 加 skills/ 须同改 :141/:192/:129 三处并在 check-team-registry 新增校验（现不校验目录集合）。看板侧：`lib/team-workspace.js:11` REQUIRED_SECTIONS、:13-21 七节正则、:98/:149 状态枚举 ok\|section-missing\|file-missing\|read-error、:156 返回 charters/lines，出口 `lib/board-server.js:280/:298`；**`grep skills\|技能` 于插件 lib/ bin/ web/ 全仓 0 命中** ⇒ 「落一份技能文件 → 看板可见」必须新增读取与状态字段。
- **结构性坑（必须先进方案，否则实现必空跑）**〔实〕：`team-workspace.js:115` 读 `registry.lines`，而 lions registry 顶层是 **members**（实测 keys=schema,team,charterDir,statusEnum,members）⇒ **该映射恒空**，一直靠 lines 参数回退 charters/<label>.md。G9″ 若复用同一读取口，先对齐字段名，否则「技能不可见」会被当成新 bug 查半天。
- **方案与取舍**：skills/ 作为第七点五节进六件套（命名 `docs/team/skills/<topic>.md`），看板加 `skills` 字段与 `section-missing` 态；空态口径同 P1（无技能文件=「未采集」，不是 0 条=全绿）。**取舍**：不做技能自动沉淀流水线（Lead 记忆→资产的**人写**通道先通，自动提取属另一期）。
- **验收判据**：G-G9-a 落一份技能文件 → 看板字段可见且状态 ok；G-G9-b 目录缺失 → section-missing（不得静默空数组）；G-G9-c skills 空集 → 显示「未采集」并降 INFO（P1 口径）。
- **反向对 R-G9**：把空目录映射成 `[]` 且判 PASS → G-G9-c 必红；registry 字段名不同步 → G-G9-a 必红（映射恒空的复现）。


- **A 四源对账**现状（现取 2026-12-03T10:30:46+08:00）：`registry.json` members **21**（status: active 18 / seconded 2 / retired 1，绝对路径 /home/xiaoqi/lions/docs/team/registry.json）↔ `~/.config/macs/lines/*.env` **25** ↔ `systemctl --user list-units 'lions-client@*'` **25** ↔ active **25**。
  ⇒ **registry 与运行态差 4**，且 21 条 member **全部无 owner 字段**（owner 由别处派生）。判据必须先把「合法差集」白名单写死（retired 保留行 / 终端型 agent / 非团队线），否则这条判据第一天就红且没人知道该不该修。
- **C 章程空栏**现状：`/home/xiaoqi/lions/docs/team/charters/*.md` **22** 个文件，其中 **9** 个含 `待补|TODO|占位|未采集`（grep -rlE 现取）。空栏率 9/22 属**度量**（INFO），「开工闸门禁空栏」属**硬判据**——两者分开，别把覆盖率做成永久红（纪律 23 的 B11a/B11b 拆分）。

## 5. G12 急缓判断：可机检规则（专章，用户点名）

### 5.1 目标一句话
在不破坏 at-least-once 与 ack 状态机的前提下，把插件消息总线的**取件顺序**从纯 FIFO 改成「显式优先级 + 防饿死 aging」双键，并让急件占比与饥饿时长可观测、可判红。

### 5.2 现状事实（全部实测，非推理）
```text
排序现状  插件 claim() = 纯 FIFO：/media/xiaoqi/数据/tmp-work/p8-vendor/lib/store.js:518
          ORDER BY created_at ASC LIMIT ?（同型还有 :478 :628 :634）
表结构    messages（store.js:63-93）有 kind/state/expires_at/next_attempt_at/claimed_at/cc_manager/approval_state，**无优先级列**
索引      messages_to_state ON messages(to_agent,to_line,state,next_attempt_at,created_at)（store.js:100）
kind 语义 tools.js:402/424 enum = ['info','request','task','alert'] —— 是「意图」，不是「急缓」
状态机    queued -> claimed -> delivered -> acked，claim 在事务 + lease 独占内（store.js:511-537）
去重      dedupe_digest 窗口（store.js:449-450），与顺序无关
配置      index.js:85-91 pollMs=500 / leaseTtlMs=30000 / claimBatch=20 / claimTimeoutMs=30000
          （注意：delivery.js:21-22/:75-83/:120-123 是 **0.14.4 编号系**的 P5 短退避/P6 心跳节流〔实〕，
           与本期 0.15.2 的 P5/P6 同号不同物，本期两项仍是待办——见 §1 第 7 条）
报警去重  index.js:143-159 已有「同 line+reason 每 leaseTtlMs 至多一条事件」机制，可直接复用
平台侧    显式急缓字段**已存在于 lions 仓**：poller.py:1222 prio=(INTERRUPT|PRIORITY|NORMAL)、
          :1304 INTERRUPT 免 TTL 闸、:2032 _interrupt_instant_force 到达即投、
          macs-line-send.cjs:1689 --prio 三档白名单（未知 rc=3）；出自 B1-2 打断组 tip=9a212a658 / 2813fb025（2026-12-02）
```
- **G12 的真前置缺口不是「没有 prio 字段」，是「高优根本进不了取件窗口」**〔实：排序/字段；推：现场效应〕：服务端唯一排序键是 `ORDER BY seq`（chat/inbox.py:75/:112），PG messages **无 priority 列**（information_schema 实测 count=0），客户端每轮 `items[:max_batch]`（poller.py:4426-4430，默认 20）截断，且 `compute_cursor` 用 `min(defer∪pending)-1` 钉住游标（:2089-2120，推进 :5291-5299）⇒ **队首一条未 ack 的低优件会把 cursor 钉死，seq 更大的 INTERRUPT 落在 LIMIT 20 窗口外，本轮取不到**；200 条宽扫只在一次性 --replay-pending 分支（:4350-4398）。设计稿（docs/productization/0.6.11-打断组设计稿-…-20261202.md，71 行）§三只解决「取到之后何时消费」，**未解决「取不到」**。
- 其余现状：INTERRUPT 豁免只作用在两个消费点（TTL 闸 poller.py:1304-1307、忙窗不 defer :3834-3838）；`PRIORITY` 档**仅解析零消费**（全仓唯二命中=poller.py:1222 与 macs-line-send.cjs:1689〔实〕）；饥饿只有告警面（scripts/lib/defer-thresholds.cjs DEFER_MAX_AGE_MIN=30 / DEFER_MAX_COUNT=10；check-macs-wake-defer-age.cjs；check-pending-drain.cjs）**且三条 tier=按需人工、hasTimer=false**（etc/criteria-schedule.json:326/:421/:469）⇒ **无「低优不饿死」硬断言**；运行态现取 unit 里 `LIONS_TTL_GATE=0`、`LIONS_MAX_DEFER_TURNS=2`（码默认 5，poller.py:2029）、`LIONS_RATE_AGING_BYPASS` 默认关（:265）、`LIONS_TRACK_DEFERRED` 码默认开（:260，设计稿 §一.2 写「默认关」已滞后）、TTL drop-in 命中 **23** 个文件（设计稿写 24）、`etc/ttl-gate-shutdown.json` review_due=**2026-12-05 将到期**。
- 设计稿过审（ROADMAP 写死的前置）**已满足**：:3 初审 07:50:53 → 复审 07:55:54 sha16 同值，§八 有 design-line 12-02 15:00 审证 + 商业线 15:00:17 裁定 A+A′，但整体仍标「待施工评审」。

⇒ 结论：素材①「显式字段优先」在**平台通道**已落地（且只落了消费侧），插件总线**没有**对应机制。G12 若照素材重做一遍 prio 解析，就是两套急缓语义并存（8 维第 8 维 ❌）。**分工必须写死**：急缓的「声明与传输」归平台信封（已有），本项只做「总线内的取件顺序与公平性」，且字段名/取值与平台三档同名同义（INTERRUPT/PRIORITY/NORMAL），不另立第四套。

### 5.3 规则（单点改动，可机检）
唯一落点：`lib/store.js` claim() 的 ORDER BY。新增派生列（在 SQL 里算，不加表）：

```sql
ORDER BY
  CASE
    -- ① 显式字段优先：发送方声明，系统不猜心
    WHEN prio IN ('INTERRUPT','PRIORITY') AND urgent_quota_left > 0 THEN 0
    -- ④ 防饿死：普通件超龄，至多插队一次
    WHEN prio = 'NORMAL' AND state = 'queued' AND claimed_at IS NULL
         AND ?now - created_at > starvationMs
         AND NOT EXISTS (SELECT 1 FROM message_events e WHERE e.message_id = messages.id AND e.event = 'starvation_jump') THEN 0
    ELSE 1
  END ASC,
  created_at ASC
LIMIT ?
```

- **③ 防「什么都急」**：`urgentQuota` = 每窗口 `urgentWindowMs`（默认 60000）内 rank=0 的急件取件数上限，默认 `max(4, floor(claimBatch * urgentMaxRatio))`，`urgentMaxRatio` 默认 0.2。超限的急件**本轮降级为 rank 1**（不丢弃、不改状态），并写 `message_events(event='urgent_throttled')`；连续 ≥3 个窗口触发 → 走 index.js:143-159 的既有去重报一次警。
- **④ 防饿死「一次」的记账不加列**：用 `message_events` 里的 `starvation_jump` 事件做幂等标记（claim 命中该分支时顺带写事件），避免为记账再加一列。
- **⑤ 与 at-least-once/ack 的兼容性**（ROADMAP 写死的前置，逐条可查）：
  1) 只改 ORDER BY，**不改任何状态转移与 next_attempt_at 语义** ⇒ 至少一次、重投、退避分档（delivery.js:21-22/120-123）逐字节不变；
  2) claim 仍在事务 + lease 独占内 ⇒ 越序不产生重复投递；
  3) 顺序契约若被文档声明为 FIFO，必须同批改 `docs/PROTOCOL.md` 与 `PROTOCOL.en.md` 为「非急件保持 FIFO，急件/超龄件可越序」双句（P3 中英互锁同一判据消费）；
  4) dedupe 窗口、TTL 闸、幂等闸与排序正交，不新加闸口。

### 5.4 范围钉死（Lead 2026-12-03 10:27 裁定，本方案照此，不再扩）
```text
① 入站映射  插件读信封显式 prio，词表**复用平台三档** INTERRUPT|PRIORITY|NORMAL
            （同源 poller.py:1222〔实〕），未知值/缺字段 ⇒ NORMAL 兜底（前向兼容，能力探测族口径）；
            **禁自造第二套急缓词表**
② 取件排序  FIFO → 双键（prio 档降序, created_at 升序），同档内保持纯时间序
            ⇒ 饥饿有界性可证（§5.7），上界式 NORMAL 等待 ≤ starvationMs + ⌈urgentMaxRatio × claimBatch⌉ × urgentWindowMs〔T5〕
③ 看板可见  队列急件数 / 普通超龄数 两个数，空态口径同 P1（分母 0 = 未采集，不是 0%）
④ 反向三件  改字段→序必变 ／ 改正文→序必不变 ／ 混灌压力→NORMAL 等待有界断言
不做（非目标）：transport 重试面（delivery.js backoff）**不感知优先级**——急缓只在取件点裁决一次，
            重试面再掺优先级会把 G12 养成两个洞
跨仓件      信封→DB 字段映射表进 schema 文档（声明与现实对账族，P2/C14 同根）；
            平台 B1-2 已落地（tip=9a212a658〔实〕）为引用件，插件按「可能跑在旧平台上」写兜底：
            读不到 prio 列 ⇒ 全档 NORMAL ⇒ 行为与 0.15.1 逐字节一致
```

### 5.5 取舍（D-1 已裁定，D-2 已取证消解）
- **D-1 急件标记来源：已裁 (b) additive 迁移**（Lead 2026-12-03 10:27；ROADMAP-0.15.2.md:50 已入册〔实测 tip=494cfa9〕）。四约束：DDL 与版本号同事务（既有机制 store.js:245/303）；`NULL==NORMAL` 不回填旧行；带回退位与「迁移前后同 prio 输入行为不变」反向对；信封→DB 映射表进 schema 文档。借 `kind=alert` 的方案因「意图≠急缓」的必要性错误被否。
- **D-2 顺序契约：已取证且 Lead 10:59 收下成案（三证齐：:44/:58 + 关键词零命中）。结论——PROTOCOL 未承诺 FIFO，但 KNOWN_ISSUES 承诺了现状**〔实测 2026-12-03T10:54:08+08:00，绝对路径前缀 /media/xiaoqi/数据/tmp-work/p8-vendor/〕：
  · `docs/PROTOCOL.md:44` 只声明状态机 queued→claimed→delivered→acked（claim / prompt accepted / line_ack 三次转移），:52 定义 acked，**:58「至少一次；在 DSH Session 日志里通过 requestId 实现有效一次」**；全文 grep `FIFO`／`先进先出`／`顺序投递` = 0 命中 ⇒ **协议层没有顺序契约**。
  · 但 `docs/KNOWN_ISSUES.md:37` 与 `docs/KNOWN_ISSUES.en.md:37`（中英双侧同一行号）白纸黑字：「队列按时间顺序；P0 指令不能插队」+「**不排期**：与 at-least-once + ack 顺序语义冲突，需先设计再谈」。
  ⇒ 两条后果：① G12 **不违反协议契约**，属可实现项；② G12 **推翻一条已对外声明的现状与排期口径**——这是**声明变更**，不是纯技术变更。落地必须同批改 KNOWN_ISSUES 中英双侧（恰是 P3 中英互锁的第一个真实消费件，见 §5.6 G12-g 与 §6），且「不排期→排期」的口径变更需 Lead 或用户点头，我不替裁（转 D-11）。
- **不变量对照（PHILOSOPHY.md:69-75 的 I1-I7，:8 明示「破坏任意一条即为 bug」）**〔实〕：I1 一线一 owner（lease 不动）；I2 同 msgId 最多生效一次（幂等权威在 Session 日志，非队列）⇒ G12 只改取件顺序，不产生新投递，不违 I2；I5 插件不做策略执行点（见 §4 A 项）⇒ 急件超限只降级排序、不丢消息；I6 看不见的状态必须可查 ⇒ §3③ 看板两个数正是 I6 的兑现。
- **编号书写约定（沿革：10:43 裁「禁裸编号作论据」→ 10:53 重申并给 KNOWN_ISSUES:34 式 → 10:59 撤回作废、定统一式「（I5，PHILOSOPHY.md:73）」）**：本文所有不变量引用一律在首次出现处给规范源全路径行号（插件仓 /media/xiaoqi/数据/tmp-work/p8-vendor/docs/PHILOSOPHY.md:69-75，:8「破坏任意一条即为 bug」），表内 I1/I2/I5/I6 仅作同文件内的行内简写、不单独作论据。→ 11:17/11:18 Lead 采纳两仓分法结案（见 §4 A 项条）→ 11:22 报告原文直达路径核收（台账仓 plugin-line/REVIEW-0152-P1~P3.md，我 11:04 找错目录系 D902 同族）。

### 5.6 G12 验收判据（每条都能转绿）
```text
G12-a 排序生效  夹具 [normal×3, urgent×1]，claim(limit=2) 必须含该 urgent
G12-b 配额降级  窗口内急件占比 > urgentMaxRatio ⇒ 多余急件排到 normal 之后，且台账含 urgent_throttled
G12-c 饥饿上界  20 normal + 每轮 1 urgent 持续注入，跑 10×starvationMs ⇒ 任一 NORMAL 等待 ≤ starvationMs + ⌈urgentMaxRatio × claimBatch⌉ × urgentWindowMs（QA 11:13 可枚举式；§5.7 给轮数证明与参数映射——K=⌈urgentMaxRatio×claimBatch⌉ 即「配额窗口内至多 K 条急件各抢先一个 claim 批次」）；越界 FAIL 打 mid + 实测等待 + 三前提实际值，让越界指向被违背的前提而非噪声
G12-d 状态机不变 claim 前后 queued/claimed/delivered/acked 四计数恒等式成立（两边异源：一边 SQL 计数，一边事件台账累加）
G12-e 三处同值  tools.js prio enum ↔ store 迁移默认值 ↔ PROTOCOL 中英，四源同值断言
G12-f1 自库态(本期必须绿) 夹具灌 200 条 NORMAL（首条不 ack）+ 第 201 条 INTERRUPT ⇒ 本线自有库的取件窗口本轮必出现该 INTERRUPT；
G12-f2 端到端态(标注外部依赖) 平台侧游标/窗口未修前不承诺端到端 ⇒ 判据写「随外部依赖落地复验」，本期不计绿也不计红（不得拿外部件当自己不过关的挡箭牌，也不得假装本期能证端到端）〔Lead 2026-12-03 10:43 裁〕
                取不到即红（这条盯的是上面「游标钉死」，不是排序键；平台侧件，见 D-9）
G12-f1 夹具注释硬要求（Lead/QA 11:21 令，逐字进代码注释，一字不能省）：「自库态不模拟平台 cursor，只测排序与 LIMIT 交互」
                —— 此句即 f1/f2 分界语义，防后人拿 f1 的绿去声张端到端已修（那会重演假绿家族）
G12-g 声明同步  KNOWN_ISSUES.md:37 与 KNOWN_ISSUES.en.md:37 的中英状态必须与实现同批变更（只改一侧 ⇒ 必红）
反向对 R-G12    ①ORDER BY 改回 created_at ASC（单键）            ⇒ 只有 G12-a 红   【插件面】
                ②配额判定改常量 false                        ⇒ 只有 G12-b 红   【插件面】
                ③starvation 判定整支删除                          ⇒ 只有 G12-c 红   【插件面】
                ④claim 内状态转移被改动（queued→claimed 计数漂移）  ⇒ 只有 G12-d 红   【插件面】补 T2
                ⑤prio enum 只改 tools.js 一处，不同步 store 默认值/PROTOCOL 中英 ⇒ 只有 G12-e 红   【插件面】补 T2
                ⑥只改 KNOWN_ISSUES 中文侧不动英文侧              ⇒ 只有 G12-g 红   【插件面】
                ⑦f1 专属：双键排序回退成 created_at 单键          ⇒ 只有 G12-f1 红 【插件面·自库态】
                ⑧f2 专属：poller.py compute_cursor 回退 min(pending) ⇒ 只有 G12-f2 红 【外部依赖态】
                   —— ⑧在插件面跑不出来（自库路径没有 cursor 可改），故不入本期绿面，登记为外部 P1 单（D914）
                      的反向要件，台账显式标「外部依赖态」〔T1，QA P3 §三；Lead 11:21 T1〕
                （八条各自独立可触发；f1/f2 分属两态不互算；全量一起红 = 判据无效）
```

### 5.7 G12 有界性论证（可证形态，回应我 §10.2 自评与 Lead 10:53 的「写不出就降级表述」）

**命题（适用域按 D931 收窄，原表述「对任一消息 m」过宽）**：设每轮取件窗口 B 条、INTERRUPT 每轮配额 Q、aging 阈值 T 轮。对任一 **NORMAL 档**消息 m，三前提同时成立时其等待轮数有界：**w(m) ≤ ⌈N / (B − Q)⌉ + 1**，N = m 入队时刻 NORMAL 档待取条数（入队即定的常数）。INTERRUPT 档是**另一条支路、另一个界**：w ≤ ⌈N_I / Q⌉ + 1（N_I = 该档入队时刻待取条数），因为急件档的服务率上限是 Q 而不是 B−Q。

- 前提 P1：Q < B —— 配额必须给低档留至少 1 席。违背时唯一兜底是 aging（T 轮后升档）。
- 前提 P2：claim 取的是**全库排序后的前 B 条**。若取件集合先被游标/窗口截断（即 §5.2 实证的平台侧 cursor 钉死），界不成立 ⇒ 这条等价于外部 P1 单（D914）。
- 前提 P3：每轮 INTERRUPT 实际取走数 ≤ Q（配额判定生效）。

**证明（势函数单调下降，两行）**：取 Φ(m) = (m 所在档序, 同档内 created_at 早于 m 且未取走的条数 rank(m))，按字典序比较。
① 排序键第二项是 created_at 升序 ⇒ 任何新入队消息的 created_at 恒晚于 m，**永远插不到 m 前面**，故 rank(m) 不因新到达而增大（这是饥饿的根源被排除的地方：插队只发生在档间，档内仍是纯时间序）。
② 每轮至多 Q 席被 INTERRUPT 占（P3），其余 ≥ B-Q 席按档序自上而下取 ⇒ **该结论只对 NORMAL 档成立**（NORMAL 每轮被消费 ≥ B-Q 条）；INTERRUPT 档每轮至多被消费 Q 席，故其界随 Q 而非 B-Q 收缩——原文把两条档共用一个服务率，是「命题比证明宽」（11934 同族，D931 由 QA 抓出）。 ⇒ 只要 m 所在档还有货，m 之前的同档条数每轮至少减 B-Q；rank(m)=0 时 m 即该档首位，下一轮必被取（除非档序更前的 INTERRUPT 占满 Q 席，此时由 P1 留出的席位或 aging 的 T 轮升档收口）。
故 Φ(m) 每轮严格下降且下界存在 ⇒ 有限步内 m 被取走，步数即上式。∎

**Q 的数学含义（D931 认定的设计层净增值）**：Q = 急件吞吐上限。注入速率 λ_I > Q 时，**无界的是急件自己的积压，NORMAL 不受影响**——配额把无界性挡在档外，而不是转嫁给低档。由此 Q 不再是「拍脑袋的比例」，G12-b 的告警阈值应按 λ_I 与 Q 的比值设（连续窗口 λ_I ≥ Q ⇒ 报），施工时随 §5.3③ 一起落。

**墙钟口径（必须另说一句，否则是偷换）**：上界是**轮数**不是秒。轮数换墙钟要再乘轮询周期，而一次轮询内消息可能被 defer（现取 LIONS_MAX_DEFER_TURNS=2，代码默认 5），故墙钟上界 = ceil(N/(B-Q)) × 轮询周期 × (1+maxDefer)。判据 G12-c 断言的是轮数，墙钟越界而轮数达标 ⇒ 属 §5.3⑤ 的计时解耦面（P5/F1），不算 G12 的饥饿。
**两式关系＝主备，不是竞争〔D929/D932 判定入正文，Lead 11:26 §4 令〕**：轮数式 `w ≤ ⌈N/(B−Q)⌉ + 1`（NORMAL 档）为主，QA 墙钟式 `≤ starvationMs + ⌈urgentMaxRatio × claimBatch⌉ × urgentWindowMs` 为互补视角。**互推**：轮数 × 轮询周期 × (1+maxDefer) ⇒ 墙钟形；`K = ⌈urgentMaxRatio × claimBatch⌉` 即每轮至多插到 m 之前的急件席数，代 `Q = K` 两式同形。差异只在轮数式不含 aging 假设、墙钟式把 starvationMs 计作一次性延迟。**收口轮若核出两式矛盾，打回的是式不是人**〔Lead 11:26 原话〕。

**诚实降级句（供 §7 维 6/维 7 直接引用）**：本方案对 G12 的可交付结论是「**自库态可证有界（P1/P3 由本方案保证，P2 在本线自有库成立）；端到端态的有界性依赖外部 P1 单 D914，未落地前一律写「待复验」，不写成已解决**。

复算前提现状〔实〕：B 取 max_batch=20（poller.py:4426-4430 的 items[:max_batch]）；Q 为本方案新增常量（建议 Q=15，留 5 席给 NORMAL，满足 P1）；T 复用 starvationMs/starvation-rounds（etc/criteria-schedule.json:326/:421/:469 现 hasTimer=false ⇒ 见 §4 C 项交付面追加）。
## 6. 反向测试对总表（16 项 × 反向，逐行钉对号，不引用未登记的「十八对」说法）

> **先纠一个被我（和本线既有口径）沿用的说法：「0.15.1 留了 18 对反向测试对」查无逐条登记面。**〔实测 grep，第四路子 agent 10:54:53〕「18 对」字样在四个仓里只有 4 处**断言**、无一处清单：docs/ROADMAP-0.15.2.md:49（1c7cd99 引入）+ plugin-line/outbox/{dev-plan-order.md:7, dev-status.md:6, dev-handover-go.md:6}；穷举 `18 对/18对/18 条反向/反向测试对/反向对` 覆盖 p8-vendor / plugin-team / plugin-line / lions = 无 18 行表格。最可解释的口径是 16 个真开关 + 2 对互指代偿 = 18〔推，数字吻合但无明文出处〕。⇒ 本方案不用「18」，改用**可复算的三个数：16 开关 / 55 突变点 / 16 旁挂 diff**，并逐行钉对号（下表）。这是 D906 数数案的同族病，登记为 D-12。
> 真正被机检消费的**四处登记面**（新反向对必须落在这四处，落在文档里不算）〔实测〕：① `criteria/mechanism-ledger.json` 的 `reverse[]`（34 个机制里**只有 1 条非空**，:4 note 自陈「多数仍为空→R4 按设计判红」），消费器 `scripts/check-mechanism-coverage.mjs:165-170`——空则 `R4 无反向用例`，且 evidence 文件必须存在**并正文含「实测」二字**；② 测试内置 `REVERSE_MUTATIONS` 表（17 个 test 文件、55 个带编号突变点，其中 **8 个文件带自跑元判据**，npm test 即机检「故意做坏必须红」）；③ 旁挂 diff 夹具 `plugin-team/verification/f2-mutations/mode*.diff`（16 个：mode5-8、9-12、13-15、16、17、18a、18b、20，**无 1-4、无 19**）；④ 发布门禁 G-H `plugin-team/tools/release-gate.sh:92-112`（PASS 需命中「实测转红」；NA 需同时有「反向不敏感」+「降级」；缺首行元数据「被测版本: x.y.z」或版本≠期望即 FAIL；无记录 BLOCKED）。
> **复算命令（快照引用〔as-of 95f0999，11:03：当时 ROADMAP 门禁绿面条明文「复算命令以方案稿为准」〕，该句自修订 1 起已改为「计数不在本文件」，故按 §1 第 12 条只留 as-of、不留行号；复算义务仍在，我已实跑）**〔实测 2026-12-03T11:06:14+08:00，cd /media/xiaoqi/数据/tmp-work/p8-vendor〕：
> ```text
> S1 反向开关种类  grep -rhoE 'DSH_[A-Z0-9_]+_REVERSE' test scripts | sort -u | wc -l        ⇒ 16   （DSH_REVERSE_BASE 不匹配此形状，实测计入 0，故不再是「17」）
> S2 带编号突变点  grep -rhnE '^ +[0-9]+: *\{' test/*.test.js | wc -l                        ⇒ 55   （分布在 13 个文件：empty-state-readiness 19、health 6、tool-query-observability 6、tool-lifecycle-batch 5、claim-tool 4、restart-concurrency 4、其余 8 文件共 11）
> S3 旁挂 diff 夹具 ls /home/xiaoqi/DSH使用/plugin-team/verification/f2-mutations/*.diff | wc -l  ⇒ 16   （mode5-8、9-12、13-15、16、17、18a、18b、20；无 1-4、无 19）
> S4 自跑元判据文件数 —— **两个口径给出两个数，必须择一并写明**：grep -rlE '竟然全绿' test/*.test.js | wc -l ⇒ 11（判据文案口径）；grep -rlE 'spawnSync.*--test' test/*.test.js | wc -l ⇒ 13（回环结构口径，含 restart/wake 这类 skip 式）。子 agent 报的「8 个」是「编号表+自跑循环」的严格形态口径，三者不同源 ⇒ 本方案取 **11**（可复跑、语义明确），并把口径差异登记在 §1 第 7 条。
> ```
> 这就是 D906 数数案的正面处置：**同一个东西有三个数时，先给命令和口径，再给数**。
> ⚠ 台账连带（两处坑必须写进工单）：① 新增反向**必须同步写 ledger 的 reverse[] 且 evidence 文件正文含「实测」**，否则 check-mechanism-coverage 的 R4/棘轮增红（棘轮基线 `criteria/mechanism-baseline.tsv` 33 行全带 R4，只许减不许增〔实测〕）；② **反向哈希对上仍不充分**——D858 实证过 mode18 双向 hash 都对但 FAIL 集合 5/24→5/24 无差异，判「反向证据为 0」，改法是拆成 18a/18b 两种做法比**集合差**（plugin-team@4c2acca）。⇒ 本表「必须红的那一条」一律写用例名/FAIL 信号名，不写「rc 变 1」。

| 编号 | 对应项 | 做坏动作（文件:行 或 开关） | 必须红的**那一条**用例 | 复跑命令 | 新增? |
|---|---|---|---|---|---|
| R-P1 | P1 | check-empty-state.mjs:1007 改回不看 skips ／ docs-consistency.mjs:363 UNVERIFIED→pass:true | G-P1-b ／ G-P1-a | `node scripts/check-docs-consistency.mjs` | 🆕 DSH_UNVERIFIED_REVERSE |
| R-P2 | P2 | npm 查不到→当已发布 ／ C14d 退回本地 tag | G-P2-b ／ G-P2-a | `node scripts/check-docs-consistency.mjs --json` | 🆕 DSH_NPM_TRUTH_REVERSE |
| R-P3 | P3 | 状态词对账退化为只读中文侧 | G-P3-a（只改一侧必红） | `node scripts/check-docs-consistency.mjs` | 🆕 DSH_DOCS_STATE_WORD_REVERSE |
| R-P4 | P4 | :257 空 cmdline→判活（现有 mode20 只覆盖「删校验」） | G-P4-a；hidepid 面 G-P4-c | `DSH_EMPTY_STATE_READINESS_REVERSE=21 node --test test/empty-state-readiness.test.js` | 扩既有 → 🆕 mode 21 |
| R-P5 | P5 | :287 改回引用 WAIT_TIMEOUT | G-P5-a 与 G-P5-b 各自一条 | `DSH_EMPTY_STATE_LOCK_BUDGET_REVERSE=1 node --test …` | 🆕 DSH_EMPTY_STATE_LOCK_BUDGET_REVERSE |
| R-P6 | P6 | board2-gap.js:198 `:null`→`:0` ／ board2-core.js:67 分母回退 DEFAULT_WF 长度 | G-P6-a ／ G-P6-b | `node scripts/board2-views-smoke.mjs` | 🆕 DSH_GAP_RATIO_REVERSE |
| R-F1 | F1 | 「空→判死」退化为「空→判活」 | G-F1-a（≤15s 取得锁） | `node --test test/crash-injection.test.js` | 复用 P4 mode |
| R-F2 | F2 | D 段改成只比 rc（不比行集合） | G-F2-b NON_DETERMINISTIC | `bash plugin-team/verification/verify-release-<ver>.sh` | 件内开关 |
| R-F3 | F3 | 缺现取行→静默放行 | G-F3-a | 平台 selftest 三例 | 平台件（随反馈单） |
| R-F4 | F4 | manifest 指纹用 mtime 代替内容哈希 | G-F4-a（D890 已证 mtime 救不了引用） | `node scripts/check-identity-anchor.cjs --mode=file …` | 平台件 |
| R-F5 | F5 | 检测改静默 ／ 豁免面删除 | G-F5-a ／ G-F5-c | 同上 | 平台件 |
| R-G12 | G12 | ①ORDER BY 回退 created_at ②配额判定 false ③删 starvation 分支 ④claim() 在 **200 积压+LIMIT** 交互下取不到高优（本期插件面等价判据）【**本期必绿**】 | G12-a/b/c/f **各自一条** | `node --test test/claim-priority.test.js` | 🆕 DSH_CLAIM_PRIO_REVERSE |
| R-G12-f2 | G12 | ⑤平台仓 poller.py compute_cursor 回退 min(pending)【**非本期必绿**·外部依赖态，随 D-9 转单／外部 P1 单 D914】 | G12-f2（平台修复后复验） | 插件面无 cursor 可改 ⇒ 本行不计入本期绿面，复跑随外部件 | ⛔ 外部件（🆕 不占本期开关） |
| R-A | A | dbAvailable 永 false ／ 差集比对永空 | G-A-a | `node scripts/check-team-consistency.cjs` | 平台件 |
| R-B | B | 删 create-line 回写 ／ 退役改删行 | G-B-a ／ G-B-b | `node scripts/macs-team-create.cjs --selftest` | 平台件 |
| R-C | C | 统计面扩到全文 grep ／ N 恒置 0 | G-C-c ／ G-C-a | 净新增件 `check-charter-blanks.cjs` | 平台件 |
| R-C2 | C | 对账判据 owner 置空 或 hasTimer 置 false（无人到点看的「报」） | G-C-d（新增）：台账缺 owner/计时字段 ⇒ 门禁判红 | 同件登记面 | 本线可自落 🆕 |
| R-G9 | G9″ | 空目录映射成 [] 且判 PASS ／ registry 字段名不同步 | G-G9-c ／ G-G9-a | `node --test test/team-workspace.test.js` | 插件件 |

> 计数自查（D906 口径，命令+绝对路径同身）：本表 **18 行** = ROADMAP §1(6)+§2(5)+§3(6)+G12 拆态 1 行（R-G12-f2，标「非本期必绿」，不占本期开关）；C 项两条（R-C + R-C2，T4 依 Lead 11:21 令入台账面）。其中本线可自落 **9** 行（P1-P6、G12、G9″、F2），跨仓件 **7** 行标「平台件」。每行只指一条用例，不指「全量变红」。

## 7. 8 维审视（定义源 /home/xiaoqi/lions/docs/platform-logic/8-dimensions-review-2026-09-22.md，与 eight-dimensions.ts 同口径）

| # | 维度（原文问题） | 结论 | 依据（带出处） | 转 ✅ 的前提 ／ 到期日 |
|---|---|---|---|---|
| 1 | 业务目标：与平台目标对齐吗，用户要的是什么 | ⚠️ | 0.15.2 定位为「最后一个功能批次」（ROADMAP:8），16 项里 11 项是判据/工具面而非用户可见能力；ROADMAP 自陈「插件暂无用户使用反馈渠道」——本期主要目标恰是把「说做了」变成「可复跑」，方向对齐但不产生用户可见价值 | G9″/A 至少认领一条真实反馈入口件／定稿前声明 |
| 2 | 架构设计：与既有架构原则一致吗 | ✅ | G12 只改 claim 排序键 + 一次 additive 迁移，不新增闸口、不动 queued→claimed→delivered→acked（store.js:506-537、PROTOCOL.md:44/:58〔实〕）；急缓词表复用平台三档（poller.py:1222）不自造；P1/P6 共用同一「未检」词与被检对象事实源；**已逐条对照 PHILOSOPHY.md:69-75 的 I1/I2/I5/I6 四条不变量**（§5.5 末条〔实〕） | 无 |
| 3 | 模块/节点影响 | ✅〔修订 3 转闭〕 | §8 按仓×文件列全：插件仓 11 个文件面 + 平台仓 8 个文件面；F1/F3/F4/F5 与 A/B/C 机制主体不在本线权限内（章程第 4 节），交付形态是「方案+判据设计+反馈单」 | 已闭：唯一前提「Lead 确认跨仓件转单对象（D-7）」由 **D929 11:37:03 签字本身**兑现（签核即确认）；转单对象已定（devops／商业线，见 D-7 与 F2 工单） |
| 4 | 业务流程清晰 | ✅ | 每项四件套 + 反向对编号可指到用例名 + B0/B1/B2/B3 批次；§6 总表即流程的机器可读版，QA 可独立复跑 | 无 |
| 5 | 数据准确：数据流完整、口径一致吗 | ⚠️ | 现取实证三处不一致：registry members **21** ↔ 运行实例 **25** ↔ DB label **37**（70 行）；check-team-consistency.cjs:145 dbAvailable 硬编码 false ⇒ DB 源从未接入；mind-line-3 registry=retired 而实测 active（note 属不实声明）。P6 的「示例数据合成 7 阶段冒充真实分母」（board2-core.js:63-64）是同类病 | 先定合法差集白名单（D-4），A 项判据上线即点名／实施前 |
| 6 | 根本解决 vs 治标 | ✅ | 三处根因都有本体级修法而非绕过：P1/P6 治「无观测就出结论」（未检词表 + 分母 0 = 未采集）；P4/F1 治「读不到就当活」（三分口径，QA P1 §四 四格矩阵独立核验属实）；G12 的饥饿问题**本次给出可证上界**（§5.7 势函数 + T5 可枚举式 ≤ starvationMs + ⌈urgentMaxRatio × claimBatch⌉ × urgentWindowMs），不是「加个优先级字段」的症状修补。原先两处治标风险的处理：①平台 cursor 钉死已显式化为外部 P1 单（D914，非隐藏假设）；②KNOWN_ISSUES:37 的冲突声明由 §5.3 兼容四条 + G12-g 声明同步正面消解 | 残余前提只有一条：上界成立依赖 P2「取件集合为全库前 B 条」，即外部 P1 单落地；端到端复验前本维结论限定为「自库态已治根，端到端随外部件收口」，不写成已全解 |
| 7 | 稳定/冲突/死循环/卡死 | ⚠️ | 全局 chrome 锁并发串扰 + F1 强杀留脏 + P4 判活盲区。QA 11:04 独立读码把这条从「读不到就判死」升级为「**一刀切判死会误清活锁 → 双持**」，Lead 已在 f41d68a 落 ROADMAP:18 三分口径；本方案 §2 P4 已按新口径重写且三态各有反向路径 | P4 三分支 + P5 计时解耦 + A 项不拦截三条落地并跑过反向对 ⇒ ✅；解闸前只能给源码级论证／B1 完成时 |
| 8 | 可持续/不重复/不破坏 | ⚠️ | 与平台已落地 prio（tip=9a212a658）的重复风险由 §5.4 分工条款消解；但机制台账现基线 40 行里 **33 行 R4＝无反向用例**〔实测〕，本期新增 7 枚开关若不同步写 mechanism-ledger 的 reverse 数组，棘轮增红（check-mechanism-coverage.mjs:166/:168）；DEFAULT_WF 只改显示不改分母则下一版仍犯 | 反向与台账同 commit（纪律 12）／B1 交付即验 |

**门槛结论（双时点，计数须标 as-of——§1 第 12 条并立规首例）**：**现读** ❌ = **0**（满足「❌ 必须=0」）；⚠️ = **4**（维 1/5/7/8），✅ = **4**（维 2/4/6/3）。**签发时点**〔as-of D929 11:37:03〕曾为 ⚠️=**5**（维 1/3/5/7/8）、✅=3——维 3 前提随签核闭合，两值同存、旧值不追改（旧而不假）。**不存在「审视不过但照做」的项。**

**⚠️ 清单（D930② 要求：钉死「dev 报 5 / QA 报 0」并存的条件；**现读带到期 ⚠️ 四行**（维 1/5/7/8），**as-of D929 为五行五条**——维 3 前提「签核即确认」已随 D929 11:37:03 签字转闭；标题旧写「五行清单／五条全部」系修订 3 半成品，修订 4 清账），无开放项**

| 维 | 前提内容 | 前提形态 | 到期／事件锚 |
|---|---|---|---|
| 维 1 | G9″/A 至少认领一条真实反馈入口件 | 定稿前声明（到期形态 ✓，QA P4 勘误④） | 定稿签核时 |
| 维 3 | ~~Lead 确认跨仓件转单对象（D-7）~~ **已闭** | 签核即确认已兑现（D929 11:37:03 签字本身） | 修订 3 转闭；本行留作沿革——带到期 ⚠️ 实为**四行**（维 1/5/7/8） |
| 维 5 | 合法差集白名单两分法已定（§4 A 项 :134 闭合）+ A 项判据上线即点名 | 已定 ✓ + 实施前事件锚 | A 项上线时 |
| 维 7 | B1 完成时实测 P4 三分支 / P5 计时解耦 / 不拦截三条 + 各反向对 | 事件锚（QA P4 勘误④ ✓） | B1 交付时 |
| 维 8 | 反向对与台账同 commit（§1 纪律）+ 四处登记面同步 | 事件锚（B1 交付即验） | B1 交付时 |

据此，D929 签字信里「⚠️=0」的准确读法是「**⚠️ 无开放项，现读四条（as-of D929 五条）全部已归落为到期/事件锚**」，不是「⚠️ 消失」——本清单即防「⚠️ 消失式假绿」的正文（QA P4 同因自记 F5/D906 族；旧形「5 条全部」由修订 4 清账）。

**与机检钩子对齐**：定稿提交走 safe-commit；落地类改动按 scripts/lib/eight-dim-commit-gate.cjs 判定——需含「8 维」字样 + 覆盖 ≥7/8 主题词 + ≥2 判定标记〔本表 8 维全列；**现读 ✅4／⚠️4**（维 3 随 D929 签核转闭，修订 3 已记），**as-of D929 为 ✅3／⚠️5**；旧文「✅×2 ／ ⚠️×6」系 v0.9 时代残留，经 QA P5 11:58 与 Lead 12:01 §2 两处点名仍未落，由修订 4 清账——**照旧令改数＝新的陈旧引用**，故双值并写，不追改历史引用〕；纯 docs 改动可豁免但判据会打印按哪条放行。

## 8. 影响面与施工批次

> 按「仓 × 文件」列，标批次与冻结窗关系。**登记态：本表不是施工令，解闸前不动任何代码。**

### 8.1 插件仓 dsh-agent-lines（本线可改）
```text
scripts/check-empty-state.mjs      P1 P4 P5 P6 F1  锁块 231-274｜E3 系列 745-840｜⑦ 940-948
scripts/check-docs-consistency.mjs P1 P2 P3        C7 144-157｜C14 315-371｜C15/C16 398-442
web/vendor/board2-gap.js           P6              198 202 209 212
web/vendor/board2-core.js          P6              42 63-64 67 71
lib/store.js                       G12             claim 506-537｜messages schema 63-101｜迁移 237-303
lib/tools.js                       G12             402 424 426（kind/prio 入口）
lib/team-workspace.js              G9″             11 13-21 98 115 149 156
lib/board-server.js                G9″ §3③         280 298（看板两个数出口）
criteria/*                         P1 P6 全部反向   empty-state-blocks.json｜mechanism-ledger.json｜mechanism-baseline.tsv
docs/reverse-evidence/             全部反向         新增 2026-12-XX-REVERSE-EVIDENCE-0.15.2.md
CHANGELOG.md / CHANGELOG.en.md     P3              :3 互指｜:124 :125 状态词对
```

### 8.2 平台仓 lions（**只反馈，不代改**，章程第 4 节）
```text
scripts/macs-line-send.cjs               F3 F4 F5   1015 1111 1193-1225 1452-1486 416-480 949-957 1686-1695
packages/lions_client/lions_client/poller.py  G12 F1 1221-1230 1304 2032 2089-2120 3745 4426 4737
packages/apps/mcp-agent-chat-server/.../chat/inbox.py G12 60-91 75 112 164-171
scripts/check-team-consistency.cjs        A          117 124 145（dbAvailable 硬编码 false）
scripts/check-team-registry.cjs           A B C      37-45
scripts/create-line.cjs                   B          全文 110 行（无 registry 回写）
scripts/macs-team-create.cjs              B G9″      129 141 160-178 192
scripts/check-instance-lock.cjs           F1         13-21 104-118（判锁死活口径复用源）
```

### 8.3 批次与前置
```text
B0（前置，不是批次）基线现取约定：D-6 已由 Lead 在 050b56f 消解（本方案实测 rc=0 / PASS 24 checks），改为两条硬约定——(i) 每批次开工前现取 tip 与门禁 rc 并落进工单头，禁止沿用上一批的数；(ii) **执行仓并发写者约定**：取样期间 tip 四次前移且出现过 porcelain=1（11:03:41 观察到、10 秒后归零，系 Lead 在同一棵树提交），反向对复跑会撞别人的中间态导致误红/误绿 ⇒ **执行仓写者约定〔已裁：D918 + Lead 11:09 + D933〕**：0.15.2 期间 p8-vendor **唯一写者=dev**；Lead/QA 需落的树改动一律走工单由 dev 落；文档类改动 Lead 可在**明示「无并发窗口」预告**之后直提，未预告的即时提交视同未冻结（D933 时序冻结件）；本线反向对若与他线并发一律在副本树跑（DSH_REVERSE_BASE，empty-state-readiness.test.js:32-49 挂载守卫）；收口统一 release，不在批次中途出发布声明
B1 判据补强 P1-P6：纯判据/夹具面，无 schema 改动，风险最低，反向对随批交付
B2 G12 插件面：一次 additive 迁移 + claim 双键 + 看板两个数 + 反向三件套（纪律 12：迁移与判据不同 commit）
B3 组织协同 A/B/C/G9″：插件侧只有 G9″ 的读取与状态字段可落，其余转平台线反馈单
冻结窗关系：v0.15.1 已发布收口、无在冻版本；B2 触及 schema，必须排在 B1 之后单独一批。
```

### 8.4 非目标（本期不做，写死防扩范围）

```text
ROADMAP §4 已定：不做 G8（多模态）、G11（跨机分发）、G13（自动复盘）；G10 等上游。
本期新增不做（Lead 2026-12-03 10:27 裁定 + 本方案论证）：
  · G12 不碰 transport 重试面：delivery.js 的 backoffMs/backoff（:21-22、:120-123）不感知优先级
    —— 急缓只在取件点裁决一次，重试面再掺优先级会把 G12 养成两个洞
  · G12 不做「文本语义猜急缓」：关键词魔法已在 10:15 交锋中否决（改文本必不变）
  · A 项不改 registry 的实体归属：名单唯一实体保持 git 文件，不建 PG 表（否则多一处要而对账）
  · B 项不做自动建线：只补回写，不改 create-line 的交互语义
  · F3/F4/F5 不改 lions 主干发送件：本线只出方案与反馈单（章程第 4 节 + :1007 注释「改共享发送路径默认行为需商业线另裁」）
  · G9″ 不做技能自动沉淀流水线：人写通道先通，自动提取属另一期
  · **C7 扫描面修正 (b) 不做**〔Lead 2026-12-03 10:39 裁，msg pending-line-send-1796265583079〕：C7 的语义论证成立（范围事实源 != 发布声明，C7 量到了别的东西），但 16 项封顶不静默扩 ⇒ 登记为「维护期判据候选」**首件**，**到期日=0.15.2 收口时复议**〔Lead 11:07 §4：届时未做要么带方案进下批、要么明确放弃〕；届时它必须配自己的反向对——「排除 docs/ROADMAP-*.md 不得让真残留标记逃逸」，否则就是拿一个洞补另一个洞（同 (c) 的否决理由：给词表开上下文豁免 = 判据自己造洞，已否决归档）
```

## 9. 未决项（需 Lead 或用户裁定）

| 编号 | 事项 | 阻塞什么 | 推荐 | 到期日 |
|---|---|---|---|---|
| D-1 | G12 急件标记加列 vs 复用 kind | G12 全部判据 | 已裁 (b) additive 迁移（Lead 10:27，ROADMAP:50 入册） | 已裁 |
| D-2 | ~~PROTOCOL 是否已把 FIFO 写成对外承诺~~ **已取证消解**：协议无 FIFO 承诺（PROTOCOL.md:58 只承诺 at-least-once + requestId 有效一次），但 KNOWN_ISSUES 中英 :37 声明「队列按时间顺序」且标「不排期」 | G12 属对外声明变更 | 见 §5.5；排期口径转 D-11 | 已取证 |
| D-3 | 方案文档 git 落点与写入授权 | 定稿入库 | 初稿 plugin-team/dev/，定稿 docs/PLAN-0.15.2.md 进 p9/0.15.1（登记态，已授权） | 已授权 |
| D-4 | registry 21 / 运行 25 / DB 37 label 的合法差集定义 | A 项判据能否转绿 | 先写白名单口径（retired 保留行、插件子线是否入册、终端型 agent）再上判据 | 已闭〔两分法+四分流 11:21 msg_13acc652；正文已落 :164，状态格同步〕 |
| D-5 | G12 归属：插件总线排序 vs 重复实现平台 prio | §5 整章 | 已裁：按 §5.4 四件范围 | 已裁 |
| D-6 | ~~现 tip 门禁本体红~~ **已消解：Lead 10:39 自纠** | 曾阻塞 16 项正向全绿基线 | 采 (a) 改 ROADMAP:17 措辞避开词表（「已/待·发布」→「published / not yet published 语义对」），tip=050b56f 复跑 check-docs-consistency.mjs（**现 tip=f41d68a**，同命令 11:49:46 现取仍 rc=0／PASS 24 checks——引旧 tip 为当时事实，现值以此为准） ⇒ **rc=0 / PASS (24 checks)**〔实测 2026-12-03T10:59:51〕，并自记 D912「红是我带进树的」+ (b) 扫描面修正登记候补 | 已消解；**(b) 不入本期**——Lead 10:39 裁：16 项是用户锁死的封顶，不静默扩项，(b) 登记为「维护期判据候选」首件，**到期日=0.15.2 收口时复议**〔Lead 11:07 §4〕：届时未做则**要么带方案进下批、要么明确放弃**，二选一必居其一；复议时须配自己的反向对「排除不得让真残留标记逃逸」 |
| D-7 | F1/F3/F4/F5 机制主体在 lions 平台仓，插件线只出方案+反馈单 | 这四项能否算「本线交付」 | 是：本线交付设计件与插件侧可落件，跨仓件转 devops/商业线 | 已闭〔签核即确认兑现于 D929 11:37:03；修订 3 刷，原「定稿前」〕 |
| D-8 | ~~红线 I5 查无原文 / 幽灵编号~~ **已消解：Lead 10:59 撤回作废裁定，I5 有效** | A 项「只校验不拦截」规范源 | 我 11:16 的分仓反驳成立：插件仓 docs/PHILOSOPHY.md:73 是定义行（中英双侧同行号，DELEGATION-POLICY.md:109 回链），KNOWN_ISSUES.md:34 是引用非首引。统一引用式改按新裁 `只校验不拦截（I5，PHILOSOPHY.md:73）`，已全文替换；判据 rc 上限=报（0/1）不变 | 已闭（10:59） |
| D-9 | ~~G12「取不到」缺口归属~~ **已裁并转出** | G12 端到端可证性 | Lead 10:43 批准拆分、10:45 商业线定级：插件面双键排序本期做；游标/窗口属平台侧，**已立缺陷单并定级 P1**（外部依赖，含本线全部行号证据；引 D914 / msg_80200557）。`转 devops 另立单`的旧提法作废。判据按两态写：G12-f1 自库态本期必须绿 / G12-f2 端到端态标「随外部依赖落地复验」 | 已裁 |
| D-10 | ~~F1 附带新风险（hidepid 下把活锁判死并抢占 → 双持 chrome）归属~~ **已裁并落 ROADMAP** | P4 判据口径 | Lead 11:07 commit f41d68a 采纳：ROADMAP:18 的 P4 行改三分口径（ESRCH 判死 / cmdline 可读且不含判据判死 / cmdline 不可读不判死，上界内等待+报因、超界判死+报因），并标注「范围事实源纠偏非范围变化」（不新增项，16 项封顶不动）；本方案 §2 P4 已按新口径逐字重写 | 已裁 |
| D-11 | ~~是否已获用户确认~~ **已闭：用户亲裁 D894**（Lead 10:59 msg_0e001886 明示；原为疑问式，按 QA N6/T3 改事实引用式） | G12 排期口径 | 事实：G12 原在 KNOWN_ISSUES.md:37 中英双侧标「不排期：与 at-least-once + ack 顺序语义冲突，需先设计再谈」，现经用户亲裁（D894）进入 0.15.2 范围；用户 12-02 原话「G12可以做」「G12加入范围」在案 —— **声明变更是用户本人改的，不是 Lead 代裁，也不是我代裁**；设计稿已过审（初审 07:50:53 → 复审 07:55:54，sha16 同值）。对外声明仍须与实现同批改 KNOWN_ISSUES 中英双侧（判据 G12-g，反向 ⑥） | 已闭 |
| D-12 | ~~「18 对反向测试对」查无逐条登记面~~ **已消解：Lead 采纳并入册** | 反向对基线口径 | **活引用**：ROADMAP-0.15.2.md「门禁绿面」条目——现文＝计数不在本文件，指向本方案 §6 唯一事实源〔D944〕； **快照引用**〔as-of 95f0999，11:03〕当时明文为可复算三数「16 个反向开关／55 个带编号突变点／16 个旁挂 diff 夹具」， 原「18 对」查无逐条登记面已摘除。旧句按 **D953 封存制**不追改（旧而不假），行号一律不写〔§1 第 12 条跨文档两制，本行为其首例〕 | 已闭〔修订 2 刷新〕 |
| D-13 | lions 八维提交门自检红（SELFTEST FAIL 6/44，fail-closed 缺夹具文件，实测 10:57:51） | 定稿提交走 lions 钩子时可能被自己的夹具绊倒 | 报平台线修 selftest 建树清单；**缺 copy 那条 Lead 已另发商业线，本线不重复报**（D930/D931 在途）；本线定稿提交优先写完整 8 维段落（不靠 skip），若被夹具挡再退 `8dim-skip:` 并留痕 | 外部件（商业线票 msg_b12348d4，不占本线清单；两手准备照旧） |
| D-14 | **查无先问扫描面（D902 同族）**：11:19 我在 plugin-team/qa 与 reviews 找 QA 打回清单 ⇒ 查无，据此向 Lead 报「QA 没给我原文」；实际报告在台账仓 /media/xiaoqi/数据/tmp-work/plugin-line/REVIEW-0152-P1/P2/P3.md（Lead 11:22 指针件给出路径）。缺陷不在通道，在我把「某目录没有」当成「事实不存在」 | 评审输入完整性 + 定稿前 T 系列闭环 | 两条纪律：① 跨仓检索前先列候选事实源仓；② 报「查无」必须附穷举命令与覆盖范围，否则措辞降级为「我在 X/Y/Z 未命中」。同族纪律今天双向各撞一次：我 11:19（查无未穷举范围）与 Lead 10:43（只 grep 三个文件即断言「全仓查无」，10:59 自记 first violation）⇒ 该纪律对**上级同样适用**，已并入 D-8 的处置。 | 定稿前（纪律已双向往返生效） |

### 9.1 附录 A：仓内既有反向开关全集（实测读取点，相对 /media/xiaoqi/数据/tmp-work/p8-vendor）

计数更正〔实测 2026-12-03T10:54:53+08:00〕：**16 开关本体（下表前 16 行）+ 0 互指代偿（未落树·本期 P3 净新增）+ 4 辅助变量 + 1 flag 型**（唯一定名）。外部若出现「+2 互指代偿」一类历史值一律按**幽灵数**处理，与「18 对」同族；实证两条：`cd /media/xiaoqi/数据/tmp-work/p8-vendor && grep -rn 代偿 scripts test | wc -l` ⇒ **0**，`grep -rn 互指 scripts test | wc -l` ⇒ **0**；`DSH_REVERSE_BASE` 是反向副本基址（默认 /media/xiaoqi/数据/tmp-work），**不是开关**，我初稿计入致「17」有误。四种形态归类：A 编号表+自跑循环（8 个 test 文件，npm test 即机检）／A' 编号表+用例内分叉（空态 19 个模式，跑单模式需手给 env）／B 布尔式（heartbeat-stall:20、restore-failed:16）／C skip 元判据式（restart:185、wake:223）。空态模式实测集合是 **1-18 与 20（无 19）**，且该文件头注释仍写「1-12」＝已过期。

**开关命名坑（新开关必须避开）**：`DSH_MIGRATION_REVERSE` 一个开关名被两个测试文件共用不同模式（test/migration-silent.test.js:25 用 1\|3，test/move-workspace.test.js:27 用 2）⇒ 跑一个文件会串扰另一个，同 U-PLUG-01 类病；本期新增开关一律「一个面一个名」。

| 开关 | 读取点 | 备注 |
|---|---|---|
| DSH_HEALTH_REVERSE | test/health.test.js:23 | 自跑循环 :592-602 |
| DSH_TOKEN_SAMPLE_REVERSE | test/health-token-sample.test.js:17 | 循环 :90-101 |
| DSH_HEARTBEAT_STALL_REVERSE | test/heartbeat-stall.test.js:20 | 布尔型 |
| DSH_RESTORE_FAILED_REVERSE | test/restore-failed.test.js:16 | 布尔型 |
| DSH_CLAIM_MUTEX_REVERSE | test/claim-tool.test.js:87 | 惯例最完整范式，循环 :441-452 |
| DSH_SEND_DELIVERY_REVERSE | test/send-delivery.test.js:24 | 循环 :362-372 |
| DSH_INBOX_ACK_REVERSE | test/inbox-ack.test.js:25 | 循环 :316-326 |
| DSH_MIGRATION_REVERSE | test/migration-silent.test.js:25、test/move-workspace.test.js:27 | 循环 :385-395 |
| DSH_LIFECYCLE_REVERSE | test/tool-lifecycle-batch.test.js:37 | 子进程 env :528 |
| DSH_QUERY_REVERSE | test/tool-query-observability.test.js:32 | 循环 :626-635 |
| DSH_EMPTY_STATE_READINESS_REVERSE | test/empty-state-readiness.test.js:29 | 模式 1..20（表 :51-200；文件头注释仍写「1-12」＝已过期） |
| DSH_DOCS_CONSISTENCY_REVERSE | test/w12-doc.test.js:23 | 模式 1 或 2（表 :45-58） |
| DSH_RESTART_CONCURRENCY_REVERSE | test/restart-concurrency.test.js:28 | 表 :57，校验 :111-112 |
| DSH_RESTART_ORPHAN_REVERSE | test/restart-orphan-record-failure.test.js:25 | — |
| DSH_RESTART_REVERSE | test/restart.test.js:185 | test skip 条件型 |
| DSH_WAKE_REVERSE | test/wake.test.js:223 | test skip 条件型 |
| 辅助 DSH_REVERSE_BASE | restart-concurrency:27、empty-state-readiness:28、restart-orphan:24、w12-doc:22 | 非 _REVERSE 同族 |
| 辅助 DSH_DOCS_EXPORT_TREE | test/empty-state-readiness.test.js:470/:510 | 导出树切换 |
| 辅助 DSH_GATE_ARGS_PROBE | scripts/check-docs-consistency.mjs:452 | 注释明确不作跳过条件 |
| 辅助 DSH_LINE_FAKE_ENV_PROBE | test/w12-doc.test.js:178 | — |
| flag 型 --reverse-agents | scripts/check-plugin-harness.mjs:40 | 故意不进 npm test（test/harness-selftest.test.js:10-11） |

### 9.2 附录 B：取证 manifest（名字+哈希+时刻同一瞬间，按 F4 口径）

```text
2026-12-03T10:17:14+08:00  ROADMAP-0.15.2.md@1c7cd99 sha256=f4ca635402c668c767a35081bcd81043458ef15cf9d3aab56b0cbe02db7f8948 blob=20c4b4c771ae3f769103267cb4b0c1515be17532
2026-12-03T10:29:43+08:00 与 10:34:15+08:00 两次取样 25 文件 md5 逐条相同（子 agent 复跑；其手打的 10:36:56 已撤回更正）
0d3f09e52840b7e86ab906b6c976e25c  /home/xiaoqi/lions/scripts/macs-line-send.cjs（2947 行）
52bcac34b69de963eb8f6b365f68b163  /home/xiaoqi/lions/scripts/check-instance-lock.cjs
22863578a9e31e23c15b4ba8a9be8ae8  /home/xiaoqi/lions/scripts/check-identity-anchor.cjs
288da8e934b570e61f24b942e10b29c9  /home/xiaoqi/lions/scripts/check-count-identity-anchor.cjs
101abaa594b60fd4d99550be70b14f4f  /home/xiaoqi/lions/scripts/check-delivery-manifest.cjs
384dab41fc2a414195b3442cf1e5e635  /home/xiaoqi/DSH使用/dsh-agent-lines/scripts/check-empty-state.mjs
384dab41fc2a414195b3442cf1e5e635  /media/xiaoqi/数据/tmp-work/p8-vendor/scripts/check-empty-state.mjs（两树同值）
e1a5706964abd5388d51d4b10ee57b06  /home/xiaoqi/DSH使用/dsh-agent-lines/test/empty-state-readiness.test.js
153505ade3e00de3e2a376919e32efe3  /home/xiaoqi/DSH使用/plugin-team/verification/verify-release-0151.sh
f056e62ba7e97f34493d2aaf2bc94c0c  /home/xiaoqi/DSH使用/plugin-team/CRITERIA-DEFECTS-0.15.1.md（323 行）
482fa1599e302788a09e7577ef1d2279  /home/xiaoqi/lions/docs/team/CRITERIA-HEADER-SPEC-20261202.md
2026-12-03T10:36:03+08:00  p8-vendor tip=494cfa9 porcelain=0；check-docs-consistency.mjs 复跑 rc=1（FAIL C7，见 D-6）
2026-12-03T10:37:55+08:00  registry members=21 / charters=22（21 实体）/ DB agent_sessions=70 行 37 label / units 25 active / env 25
2026-12-03T11:05:29+08:00  p8-vendor tip=95f0999 porcelain=0；ROADMAP-0.15.2.md 53 行 sha256=eaf2634e9aeb3719802a46e6a86fba43b1d5eed627957c274f67aae02899fe00；check-docs-consistency.mjs 复跑 rc=0 / PASS (24 checks)
2026-12-03T11:06:14+08:00  三数复算实测 S1=16 / S2=55 / S3=16（命令见 §6 复算块）；S4 两口径 11 与 13
2026-12-03T11:18:15+08:00  p8-vendor tip=f41d68a porcelain=0；ROADMAP 53 行 sha256=93fff7ce…（取代 eaf2634e…）；P4 行 :18 口径三分修（QA 维 7 升级 → Lead 落笔，标「纠偏非范围变化」）
2026-12-03T11:27:06+08:00  QA 三份报告现取（F4 口径，名字+哈希+时刻同行）：plugin-line/REVIEW-0152-P1.md 77 行 md5-16=09b40f583249f4e1 mtime 11:08:41 ｜ P2.md 33 行 c7d588ab3d951a9b 11:11:38 ｜ P3.md 43 行 f709f41b0758157d 11:19:48；P1 已跟踪于 plugin-line@c1e2e23。注：Lead 11:22 指针件写 P1「70 行 aa879bb5」，与我及 QA P2（77/09b40f58）不符 ⇒〔勘误·修订 3 终形，原句见 commit `8ac60c1`〕**陈旧引用**（F3／§1 约定 10 族）——`70/aa879bb5` 是 QA 11:04 的真实版本（git 复现 `46b8f24` 11:04:47），Lead 未抄错，他把当时为真的旧值当现值引用；违例方由 Lead D927 自记（「转抄前没现取」），误判由 dev D934 自纠并致「全案闭环无输家」，此为终形。dev 11:27 曾定性「手抄数字偏差」，该判断**当时即为错**，不受封存制保护（§1 第 12 条并立规），更正条目见下行 11:42:05。
2026-12-03T11:42:05+08:00  **报告身份版本漂移实链（我先前定性为「手抄偏差」，现更正为「陈旧引用」——同族但归因不同，D930 里 Lead 自取教训与我同因）**：REVIEW-0152-P1.md 同一文件四版：46b8f24(11:04:47) 70 行/aa879bb539831cce → 2f79c88(11:08:12) 71 行/ab7bbd55254dcd65 → c1e2e23(11:09:52) 77 行/09b40f583249f4e1 → 48ab685(11:38:06) 81 行/**47c0b7d2717630cc**（现值；77/09b40f58 作废）。REVIEW-0152-P4.md 现取 39 行/**edd1343a84160b15** mtime 11:40:46，而 D929 签字信引「32 行 5a2e94fe」——同因：引用发出时刻的值，文件随后被勘误段续写。⇒ 交件引用报告身份必须写「commit + 行数 + md5-16」三件套（F4 口径），只写行数哈希会被后续勘误作废。P2 33/c7d588ab、P3 43/f709f41b 未变。
2026-12-03T12:52+08:00  **修订 3 落笔（签核联动 + 勘误正名案，D962/D964/D966 三案一规一笔）**：三案＝#11 §3 F2 交付面补两句（D929 ① 签字要素、11:37 前未落）＋#12 维 3 随签核转闭、门槛结论刷为双时点（现读 ❌0/✅4/⚠️4；签发时点 ⚠️=5 保留为 as-of 快照）＋#14 附录 B 上方那句误定性就地改终形并留〔原句 commit 8ac60c1〕指针；一规＝§1 第 12 条尾增「封存制与更正制并立：封存的是历史，不是错误」。同批刷第 12 条内「违反 10 次→8 处」数字矛盾（修订 2 自引入）。结构不变量：八维仍 8 行、台账仍 18 行、16 项封顶未动、未新增开关。
2026-12-03T13:12+08:00  **修订 4 落笔（令内未落清账笔，D975 裁 A ＋ D976 定容六处）**：16-A/B/C（两处上游点名的括号计数残留 ＋ 修订 3 半成品两处）＋ 17-①（§1 约定 10 口述后半句）＋ 17-②（出身句自本笔起生效，**历史五笔不追改——改历史＝伪造时间线**；D966 对称面：历史没做错，只是没做，不做不造假）＋ 18-①（§1 第 13 条 patch 锚定与尾巴断言，追加节末、不插号，新制自己遵守自己）。本轮复跑扫描面按 #16 教训扩到「符号邻近全数字」全量点名。
2026-12-03T11:35 前后  Lead 10:59 撤回 I5 作废裁定（自记 first violation）⇒ 全文引用式改「只校验不拦截（I5，PHILOSOPHY.md:73）」；D-11 补用户 12-02 原话；D-8 转已闭；否证命令 grep -n '^| I5' docs/PHILOSOPHY.md ⇒ :73 留档。
11:17-11:26   Lead 采纳 I5 两仓结案／§10 约定收编全线／白名单四分流／§5.7 主备互推令 ⇒ 修订 2 落 :163、:267、§10.2、§5.7（D949-D954 批准链）
12:20-12:29   修订 1 落 17be750（十处一笔）→ 提交后复跑闸自查出 D-12 双陈旧 → QA P7 终关（D955）→ 修订 2 硬顶令（D954：此后一律 P7 意见单／维护期，不开修订 3）
```

### 9.3 附录 C：本次没做与做不了（诚实边界）

- 未跑（只读令 + 章程红线「不在共享树并发跑门禁」）：check-empty-state.mjs 全量、test/empty-state-readiness.test.js（F15 写 /tmp/dsh-empty-state-chrome.lock 并起 Chrome）、board-render-e2e、business-smoke、check-plugin-harness、node --test test/*.test.js（多数用例 cpSync 整树副本）、macs-line-send.cjs --selftest/--anchor-check（写 /tmp）、verify-release-0151.sh（curl GitHub + npm pack）。⇒ 凡涉这些的 rc 结论一律标〔推〕，需 QA 或解闸后实测覆盖。
- 未验证：游标钉死挡高优的现场效应——此刻全部 pending 台账现取为空，无积压可复跑饥饿断言。§5.7 的可证形态给了轮数上界，但其前提 P2（取件集合为全库前 B 条）正是外部 P1 单（D914）要修的对象，端到端复验前 P2 只能算假设〔推〕。
- **八维提交门自检在本仓是红的**〔我实测 2026-12-03T10:57:51+08:00，lions tip=37957a5bc，md5=5b2bd88453ffe63f67530bff3c447b73〕：`node scripts/lib/eight-dim-commit-gate.cjs --selftest` ⇒ **real rc=1，SELFTEST FAIL (6/44)**，6 条同因：`缺少 touched 判据 /tmp/8dim-gate-selftest-XXXX/scripts/check-commit-touched-match.cjs（fail-closed）`；而 `/home/xiaoqi/lions/scripts/check-commit-touched-match.cjs` **在仓里是存在的**（test -f ⇒ YES）⇒ 自检夹具建树时没把它复制进去。属**判据自己被自己的夹具绊倒**（假红家族），与 D-6 同族，登记 D-13。定稿提交走 lions 钩子时会撞上这条，需先由平台线修或本线改用 `8dim-skip:`（行首、理由≥2 字）。
- 交叉引用：C7 假红于 10:37 上报（mid=msg_e020f3765bc440cb）；P3 与 C7 同词互咬是同一根因两面，定稿合并为一条消歧条款。
- 文件完整性：本节所在尾部在 10:50 一次写入中被截断，10:5x 重建；复跑 wc -l 与 md5sum 见 §0 身份头更新行。

## 10. 这单怎么算做完（出厂判据）

1. 16 项每项四件套齐全，反向对编号可指到**具体用例名**（§6 总表 **18 行 = 6+5+6+1**，C 项含 R-C2、第 18 行 R-G12-f2 标「非本期必绿」；计数自查同身给命令）。
2. 8 维 ❌=0，每条 ⚠️ 有「转 ✅ 前提 + 到期日」并落进 §9/§8.3。
3. QA 独立复跑「正向全绿 + 反向逐条红」双模式结果一致（F2 出厂检验），且非确定性门（D 段）不报红。
4. 全文无「未实测却写成已覆盖」：〔实〕〔推〕标注与附录 C 的未跑清单互相印证。
5. 本文件自身遵守 §1 九条约定（自指：约定 5 的四要素在 §6 每行都可核）。
6. 定稿落点与提交：docs/PLAN-0.15.2.md 进 p9/0.15.1（登记态），走 safe-commit + repo-lock，提交前复验 tip 未漂移（D905 口径）。


### 10.1 QA 独立审视入口（可直接粘贴复跑，全部只读）

```text
基线核对   git -C /media/xiaoqi/数据/tmp-work/p8-vendor log -1 --format=%h        **tip 随每笔前移，不作硬期望**（判据=现取即准 + porcelain=0）；沿革 1c7cd99→…→f41d68a→落树 8ac60c1→修订 1（见文件头三件套）（取样期间三次前移，见 §0）
            git -C /media/xiaoqi/数据/tmp-work/p8-vendor status --porcelain | wc -l  期望 0
范围事实源 sha256sum /media/xiaoqi/数据/tmp-work/p8-vendor/docs/ROADMAP-0.15.2.md   现取 **7164c88d47a8d470…**（53 行，修订 1 后值；修订 1 前=93fff7ce…，再前 f4ca6354 / eaf2634e 均已作废——本文件 §6 拆态与 §5 计数句同批改动所致，**sha 随本笔 commit 变，故只作现取值不作硬期望**）68c7…（附录 B）
门禁基线   cd /media/xiaoqi/数据/tmp-work/p8-vendor && node scripts/check-docs-consistency.mjs   现取 11:49:46 rc=0 DOCS_CONSISTENCY: PASS (24 checks)〔dev 实跑〕
棘轮不增红 node scripts/check-mechanism-coverage.mjs --ledger criteria/mechanism-ledger.json --repo .
            现取 11:49:46 **rc=0**，但输出行是「MECHANISM_COVERAGE: RED (33 项)」——**rc=0 只代表不增红（delta 相对基线 0），33 项是存量红**；
            引用这条必须两值一起写，只写 rc=0 就是假绿（P1/P6 同族，本线自记）。已登记机制 34 ｜ 未登记工具 0aseline criteria/mechanism-baseline.tsv   实测 rc=0 delta=+0
安全自检   node scripts/check-empty-state.mjs --selftest   实测 rc=0（:186 早退，不触 Chrome/锁）
禁跑清单   check-empty-state 全量、test/empty-state-readiness.test.js、node --test test/*.test.js、board-render-e2e、business-smoke
            —— 会抢 /tmp/dsh-empty-state-chrome.lock（机器级全局锁，同树并发必红）
四源复算   见 §4 A 项与附录 B 的 10:37:55 现取行，同命令复算是否漂移（漂移即报）
           （以上五项为 2026-12-03T11:49:46+08:00 现取、dev 实跑；**定稿提交时刻必须整包重跑**，任何一项漂移即改期望值并重出身份三件套
           ——QA N1「定稿时按定稿时刻重刷」＋ Lead 11:04「tip 基线引用一律以现取为准」）
```

### 10.2 我自评还没到位的四处（不藏）

1. **「能转绿」只做到设计层**：§2/§3/§4 的正向绿依赖尚未写的夹具与尚未落的平台件；本方案里没有一条「我现在就跑给你看的新判据」。这是立项阶段的固有边界，但 QA 应按「设计可复跑」而非「已复跑」审视。
2. **〔推〕占比偏高**：F1-F5 的 rc 行为、P4 的 F15 现跑面、P6 的 E3 面均为源码推理（原因与清单见附录 C）。解闸后应把可安全复跑的子集转成〔实〕。
3. ~~G12 有界性只给了断言形式，没给证明~~ **已补可证形态（§5.7）**：势函数取 (档序, 同档内 created_at 更早的未取条数)，因排序键含 created_at 升序 ⇒ 后到者永远插不到前面，每轮至少消费 B-Q 条 NORMAL ⇒ 轮数上界 ceil(N/(B-Q))+1，不需「至多插队一次」这种额外简化。残余三处只能算前提：Q<B（配额必须留席）、每轮 INTERRUPT ≤ Q、取件集合是全库前 B 条（=外部 P1 单 D914）。墙钟有界还额外依赖轮询本身有界（LIONS_MAX_DEFER_TURNS=2 现取，非默认值 5）。若 QA 认为前提 P2 未落地就应判 ❌，我接受，并把它降级为「自库态有界、端到端待外部件」。
4. **「提交信息里的每个声明，提交后 grep 复跑一遍」已升为出口闸**〔Lead 11:17 采纳 §3／D952〕：锚点未命中＝「说做了没本体」的机器版事故（本案 F2 两笔 d166e1b/aaf6e2d 系同族）。本笔（修订 2）是该闸**首次实弹**，复跑结果随落树报告同发。测量口径自查一并入闸：修订 1 我曾写「ROADMAP 复计数句=0」，该命题**范围只对 ROADMAP 成立**，合并两仓计数时残留 1 处（D-12 行）——**声明必须写清测量范围，否则真话也能误导**。

