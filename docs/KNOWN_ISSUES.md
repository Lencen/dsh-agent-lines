# 已知问题与边界

[English](KNOWN_ISSUES.en.md) | 中文

> 本文写"**已知会坏的地方**"和"**已知没做的东西**"。
> 写出来不是示弱：让使用者能预判、让 issue 能引用、让升级前能评估。
> 设计理由见 [PHILOSOPHY](PHILOSOPHY.md)，运维细节见 [DEPLOY](DEPLOY.md)。

## 一、设计边界（不是 bug，不会修）

| # | 边界 | 说明 |
|---|---|---|
| B1 | 一个插件实例只支持一个 manager/团队 | 同一 DSH 进程内同时跑多个团队不支持。**产品决策（2026-12-01 拍板）：插件不做多团队、不做 `team_id` 命名空间** —— 不是缺口、不再排期。要多团队请开多个 DSH 进程（各自独立 profile/DB），这是官方支持的用法 |
| B2 | 一个 DSH Session 同时只有一个 writer | 从另一个 DSH 进程（如主 Web UI）打开线 Session 会 `session/writer-held`，重试预算耗尽后消息 `failed` |
| B3 | 不跨机、不双活 | 本地 SQLite + 本地租约（见 PHILOSOPHY T3） |
| B4 | 不做进程隔离、不做插件内策略沙箱 | 权限属于 DSH 本体（`agentPreset` / 工具白名单） |
| B5 | 不做静态加密、不做发送方签名 | 静态数据靠全盘加密；对端消息是提示词层面的缓解，不是硬边界（[SECURITY](SECURITY.md)） |
| B6 | 不支持网络文件系统 | NFS/CIFS/SMB/FUSE 上的 DB 直接拒绝（`LINE_NETWORK_FILESYSTEM`） |
| B7 | `maxLines`（默认 16）是部署级上限 | 不是按线/按任务的硬限制；官方暂无 per-line 上限或 spawn 前拦截 API（见内部 0.6.6-CONDITION） |
| B8 | 官方任务板只读融合，不双向写回 | 见 PHILOSOPHY T5 |

## 二、已知缺口（待修，带计划版本）

| # | 缺口 | 现象 / 影响 | 计划 |
|---|---|---|---|
| G1 | ✅ 已在 **0.8.0** 关闭：`failed` / `expired` 在 agent 工具面不可见 | 现由 `line_messages` 按状态查、`line_trace` 看时间线 | 0.8.0 |
| G2 | ✅ 已在 **0.8.0** 关闭：没有 `line_redeliver` / `line_purge` | 已提供（purge 默认 dryRun、before 必填） | 0.8.0 |
| G3 | ✅ 已在 **0.8.0** 关闭：`delivered` 没有 ack 超时 | `ackTimeoutMs` 只标记 + 报数（`line_metrics`），不自动重投 | 0.8.0 |
| G4 | ✅ 已在 **0.8.0** 关闭：没有消息级事件流 | `message_events`（schema v13）+ `line_trace` | 0.8.0 |
| G5 | ✅ 已在 **0.9.0** 关闭：信封没有 `protocolVersion` | 信封携带 `protocolVersion`（0.4）；major/minor 协商规则见 PROTOCOL「版本协商」 | 0.9.0 |
| G6 | ✅ 已在 **0.9.0** 关闭：协议文档不可校验 | `schema/envelope.v0_4.json` + `schema/message.v0_4.json` + `conformance/`（7 组 25 条，任意语言可跑） | 0.9.0 |
| G7 | ✅ 已在 **0.9.0** 关闭：没有 DSH 能力探测 | `line_status.capabilities`（三态）+ `LINE_CAPABILITY_MISSING` + workspace 降级；版本区间不放松 | 0.9.0 |
| G8 | 部分关闭（0.10.0 S3a+S3b）：没有成本控制 | 按日增量/速率（`line_metrics.tokens`，估算）与**空闲休眠**（`line_hibernate`/`line_wake`，三态）已交付；**预算上限仍未交付** | 0.10.0（S3a 增量/速率 + S3b 休眠已交付；预算待评估） |
| G9 | 团队结构不是文件产物 | 团队靠对话现场生成，不可复现、不可 review、不可迁移 | 0.10.0 评估（`team.yaml`，须守 I5：只校验不拦截） |
| G10 | 真实上下文使用率不可得 | 只有活跃度代理（turns/steps/lastActivityAt），DSH 未暴露每 Session 的窗口占用；不伪造百分比 | **阻塞**：等 DSH 上游；0.9.0 能力探测命中即显示 |
| G11 | 部分关闭：快照已带 `schemaVersion` + `protocolVersion` 且字段只增不改（0.9.0 F7）；**只读状态 API 仍未提供** | 外部仍需读快照文件 | 0.10.0 评估只读状态接口 |
| G12 | ✅ 已在 **0.15.2** 关闭：消息优先级（插队）在 `priority.enabled` 之后交付（默认关） | 默认仍按时间顺序（与 0.15.1 逐字节一致）；显式开启后急件/超龄件可越序、普通件饥饿有界（**仅自库态**：G12-c 轮数界；端到端随外部 P1 单 D914，未落地前写「待复验」；门禁 G12-a..g 两态判据+反向） | 0.15.2（B2，D1013：默认关；PROTOCOL 中英顺序句同批变更） |
| G13 | 线分组/子团队标签不支持 | 现有部门视图只表达"层级"，不表达"生产组/质检组"这类横切分组 | 0.10.0 评估 |
| G14 | ✅ 已在 **0.8.1** 关闭：发布包不自带回测/门禁脚本 | 0.8.0 的 `files` 未含 `scripts/`，包内无法自跑 business-smoke/两个门禁 | 0.8.1 已把 `scripts` 纳入 `files` |
| G15 | ✅ 已在 **0.15.0** 关闭：`line_wake` 不判 live（假唤醒）/ `line_send` 不判目标 live（静默 queued） | 会话没在跑时，`line_wake` 返回 `already:true` 且什么都不做；`line_send` 仍返回 `queued` 但消息永远不被处理 —— 实测造成 **21.4 小时**流水线静默停滞 | 0.15.0 已关闭：`line_wake` 三态（`resumed`/`needsRestart`/`none`）+ `line_send` 投递三态（`pending`/`deferred`/`refused`）+ `line_list` 派生 `stalled`/`health`；取证见 `docs/FIELD-REPORT-0.14.2-ISSUES.md` |

## 三、已知坑（使用与运维）

| # | 坑 | 处置 |
|---|---|---|
| K1 | 没有 `line_delete` | 建线产生持久行，测试也会留真实记录；测试请用独立 `--db` 路径 |
| K2 | 空会话在跑首个回合前不会出现在侧栏 | 0.11.0 起 `line_create` 默认 onboarding 并等待 `blank=false`；逐次 `bootstrap:false` 已被忽略；只有部署级 `bootstrapOnCreate:false` 才会让线保持隐藏 |
| K3 | `line_create` 建好 Session 但 `attachSession` 失败会留孤儿 Session | 错误里带 `detail.sessionId`，不自动删除；按需手动清理 |
| K4 | 同名 label 不能重建 | `line_create` 返回 `created:false`；换人用 `line_create({ replace: true })` / `line_rebind` |
| K5 | `inactive` 不是下线 | 只是当前没有 turn 在跑；消息一到会唤醒 |
| K6 | 删 Session = 杀线 | 消息会永久投递失败（`session/not-found`） |
| K7 | 在别的 DSH 进程打开线 Session | 会 `session/writer-held`；关掉那个视图，或给线独立 Session |
| K8 | 旧版本打过本地补丁的用户 | 0.3.5 时代有用户改 `lib/index.js`/`lib/tools.js` 加标题改名；0.6.x 已内置 `line_rename`，补丁可回退 |
| K9 | MACS client 的本地 spool 会重放平台侧已终态的报文 | spool 里 `delivery_status=read/expired/deleted` 的条目**必须丢弃、不得注入**（重放前按 mid 回平台查状态；查不到也丢弃）；根因修复在 `packages/lions_client`（owner=macs-backend-2），插件侧不实现 | 判据 `node scripts/check-spool-replay-age.cjs`（在 **lions 仓**，非本仓）；客户端修复上线后标「已修复」 |
| K10 | ✅ 已在 **0.15.0** 治本：会话没在跑时 `line_wake` 假成功、消息静默积压（P1-A / P1-B） | **症状**：`line_list` 显示 `live=false` 且 `pending>0`（`status` 仍显示 online，这个字段有误导性）；`line_wake` 返回 `already:true` 但会话没起、pending 不降；`line_send` 仍返回 `queued` | 0.15.0 起：0.14.3 的「`line_hibernate` → `line_wake` 两步」自救**不再需要**，直接 `line_wake` 会返回 `action:'resumed'` 或 `action:'needsRestart'`；需要重建会话时用新工具 `line_restart` |
## 四、如何报告问题

请带上四项，缺一项很难定位：

1. 版本：插件版本 + DSH 版本 + Node 版本；
2. 现场：`dsh-agent-lines --json doctor` 与 `dsh-agent-lines --json list` 输出；
3. 消息：涉及的消息 id（`msg_...`）与它当前的 state；
4. 期望与实际：一句话说明"应该发生什么 / 实际发生了什么"。

失败态的消息（G1 修好之前）：`dsh-agent-lines --json tail --line <line>` 可列出该线全部状态的消息。

## 五、与其它文档

| 文档 | 内容 |
|---|---|
| [PHILOSOPHY](PHILOSOPHY.md) | 为什么这样设计、不变量、Non-goals |
| [DEPLOY](DEPLOY.md) | 部署、writer 冲突、运维 |
| [PROTOCOL](PROTOCOL.md) | 消息状态机与错误码 |
| [SECURITY](SECURITY.md) | 信任模型与"没做什么" |

## 六、命名漂移（0.12.0 起的已知边界）

- DSH 侧栏标题可被用户手动修改，与 DB title / 章程头部可能不一致；插件当前无法读侧栏标题，因此**只做文档约定**，只读检测接口（titleCheck）在 0.13 提供。
- 看板只读 DB 与章程，能看到 registry vs title 的不一致，但看不到侧栏漂移。

## 七、0.13 backlog：总览 5 区块重构

- 0.12.0 的看板集成范围是「任务视图顶部 L1.5 列表 + 独立 workitem/member 页 + 4 指标」，**不含总览 5 独立区块重构**（目标/计划/工作流/节奏/L1.5 五区块重排）。
- 该重构计划在 0.13 单独评估；在此之前总览保持现状。

## 八、0.14 数据缺口（显式「未采集」，不伪造）

| 编号 | 缺口 | 现状 / 所需字段 | owner 建议 |
|---|---|---|---|
| D1 | work-items 实体契约 | /api/work-items 仍为 stub（available:false）；需 id/title/status/stage/linkedRefs/sourceMessageId/planStartEnd。默认视图已移除示意数据，页面显示未接入（workItems 契约 v0.7）。**状态：不在 0.15.2，转按需维护期（2026-12-06 D992 P0 裁定）** | 插件（契约 v0.7） |
| D2 | 逐角色 agent 实例归属 | team-board.members[] 仅 lead、无 line/label 归属；需 line 字段 | macs/官方投影 |
| D3 | 成员级执行次数 / token | 只能按线（session 级）采样，禁止按线分摊到成员；需成员级 token 投影 | 插件 + DSH 投影 |
| D4 | 工作时长 / 并行语义 | 无采样时长与并行语义字段 | 插件（采样） |
| D5 | 官方 L3 任务视图 | 官方 Agent Teams 任务 API 无 L3 视图；快照过期判定：team-board.json 的 generatedAt 超过 24h 不得展示数字，显式显示「未采集（快照过期 · 最近更新 <日期>）」 | macs/official |
| D6 | 任务完成/取消终态 | 无任务态字段；当前只能按消息终态近似 | 插件（契约 v0.7） |
| D7 | 104 旧版对照快照 | 缺可用的 104 快照 fixture（samples/104-* 仅静态对照） | uiux |
| D8 | 回执须原样带回 taskRef | 回执不带 taskRef → byTaskRef 聚合不到 → 看板任务消失（用户 2026-11-24 09:33 实测）；回执必须原样带回 taskRef | 各线（协议） |
| D9 | legacy 板保留示意数据 | web/board-legacy.html:700-702 仍有 3 条示意任务；0.14.2 已把它移出主路径（默认入口不再进入），本版不修但必须登记；不得用 D9 给默认 board2 路径的假数据开脱 | 插件（0.15.x） |
| D10 | 判据编号无中心登记 | 同一功能被多套编号指代（判据侧 C1–C9 / 门禁侧 C17、C18 / views-smoke 的 V 编号 / docs checks 计数），全仓没有一份「编号 ↔ 功能 ↔ 证据」登记表：对账时容易把 C7.8 与 C17、C7.7 与 C18 当成两件事，或把 docs checks 数（20/21/22）当成版本差异。判据本身不改，本版只在文档里点名此风险 | 文档线（0.14.3 或独立文档项） |

> **D9 补充（Lead 12:06 任务E 结论）**：`web/board-legacy.html` 为**人工参照基线**——唯一读方是 `scripts/board2-views-smoke.mjs:41` 的 V10 判据，无任何写方；入库于 74b8368「S1 基建 legacy 冻结」，实测 sha256 与基线一致（MATCH=true）。因此**非机器改写**：不做 `git rm --cached`、不加忽略规则、不改动该文件本身。

### D6 消息终态近似口径（必须知道）

- **完成 / 进行中 = 按消息终态近似 · 非任务完成态**：任务内消息全部 acked 视为完成，仍有未确认消息视为进行中（由 byTaskRef[].byState 归并）。
- 该值用于数据页/任务历史/详情完成率的**事实陈述与近似展示**；它不是任务完成态，不能对外当作验收结论。
- 需要真实任务态字段（D6）才能替代近似。

### 0.14 新增只读字段（S1）

- /api/members：sessionId / agentId / instanceId / createdAt（来自 lines.session_id/agent_id/instance_id/created_at）。
- /api/live：messages.byDay（按日全量）与 messages.byLineDay（最近 30 天按线按日，参与口径 = from_line + to_line 双向）。
- 字段白名单测试：禁止泄漏 body/text/token/prompt 等。

## 九、设计偏差登记（DESIGN-DEVIATION）

> 与原型/上游不一致、但**有意为之**的偏差集中登记在此（不新建 parity 文件）。
> 「判据引用」指向 0.14.2 验收判据的条目号。

| 项 | 偏差内容 | 原因 | 批准人/日期 | 判据引用 |
|---|---|---|---|---|
| KPI 5 项 | 任务页 KPI 由原型 4 项增为 5 项（新增「完成」） | 用户 2026-11-24 09:30 明确要求 | 用户 / 2026-11-24 | C6（0.14.2） |
| 默认视图不显示 L1.5 示例 | 总览 L1.5 大任务区默认 0 行，示例数据只在 ?demo=1 出现 | 用户要求「真实优先，不用示例冒充数据」 | 用户 / 2026-11-24 | C1、C2（0.14.2） |
| 空态三要素 | 「原因 + 下一步 + 来源」三要素空态**本轮未落地**（B 批待做） | 依赖 KPI 口径定稿（C6）与 UIUX 复审；先保证「不伪造」再补「可行动」 | 用户 / 2026-11-24（待落） | C5（0.14.2，未落地） |
| 站点「最新版本」与 package.json 候选期不同 | 候选期 package.json 工作版本（0.14.2）与站内「最新版本」/ market-index 的已发布 latest（0.14.1）**刻意不同**：「最新版本」的语义是已发布 latest，未发布版本不得写成最新。站内互一致由 C14 保证（6 个值全等），与最高 tag 一致由 C14b 保证 | 语义正确性优先于「版本号必须处处相同」；以先例（0.14.1 发布前即改站点）代替原则会撒谎（Lead 2026-11-24 12:51 改判） | Lead / 2026-11-24 | C14、C14b（0.14.2）；C19 提案已取消 |
| legacy 壳读取失败仍显示旧文案 | `?board=off`（显式回退位）打开的 legacy 冻结壳在读取失败时仍显示 0.12.0 旧文案，不满足 0.14.3 E5.2（出错区块含失败原因 ≥6 字） | 冻结壳与 E5.2 互斥：改它要同步升 V10 baseline（d37baa83 -> 新值），等于改 0.12.0 历史壳；默认用户看不到 | Lead / 2026-11-25T03:19（裁定：E5.2 只覆盖 board2，不解冻 legacy） | E5.2（范围：board2 页） |
| D11 审批字段未接入 | 工作项页「审批」只呈现「未接入 · D11」占位，审批人/时刻/结论三字段无数据源 | 平台未提供审批 API（契约未实现），属 D11 档而非读取失败 | 0.15 平台补审批 API 后列出三字段；当前不显示任何伪造审批记录 | E2.1 / E3.3 |

## 十、文档勘误（ERRATA）

> 提交说明与仓库文档不一致时在此登记；历史提交不可变，只在文档侧记明，避免后来查史的人被旧标题误导。

| 类型 | 内容 | 日期 |
|---|---|---|
| 勘误 | 提交 ba945cd 标题写「24 块」，实际 31 块（8+7+8+8，blocks.json md5 545a9b8a）；标题笔误不改历史，此处记明 | 2026-11-25 |

## 十一、已知取舍登记（KNOWN-TRADEOFF）

> 这里登记**明知有缺口、但本次不做**的项，避免后来查史的人把「没做」误读成「漏做」。

| 项 | 内容 | 原因 | 登记日期 | review 触发条件 |
|---|---|---|---|---|
| 页内 seq 相等未做 | e2e 的「本次装载身份」只做到**写侧** `boardSeq`（单调自增，INFO 留痕）+ **页侧** `DATA.boardAvailable` / `DATA.missions` 就绪信号；**没有**做「页内 `DATA.boardSeq` 等于本次写盘值」的相等断言 | 页面侧需要改 `web/board-legacy.html`，而该文件有 sha256 冻结（V10「legacy 冻结 sha 一致」）；Lead 07:06 裁定 B：不解冻冻结件（解冻会让 V10 退化为摆设） | 2026-11-26 | ① V10 冻结解除（legacy 壳解冻或退役）② 该 flake 复发且被判定与「装载身份」相关 —— 任一发生即重议是否做页内 seq |
| 板页数据失败无自愈 | `web/vendor/board2-core.js:720-726` 的 `load()` 置 `state.loading=true` 后**不复位**，一次 `/api/live` 失败后页面停在降级态，30s 自动轮询也空转；e2e 侧只能靠重载兜底（`INFO e2e board2 runtime 未渲染，重载一次再等`） | 改 `state.loading` 复位属于**产品行为变更**，不在 0.14.3（空态契约批）范围内；已提请 Lead 决定是否放行 | 2026-11-26 | Lead 批准产品侧修复，或 0.14.4 立项时纳入 |
