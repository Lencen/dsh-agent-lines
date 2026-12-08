# 反向证据：B3 G9″ 团队技能归档（R-G9）

- 日期：2026-12-07（B3 施工期）
- 判据文件：`test/w14-skills-archive.test.js`（正向 4 条 G-G9-a/b/c/d；反向 1 条 R-G9）
- 反向开关：`DSH_SKILLS_ARCHIVE_REVERSE=1`（整树副本落外置盘，S10 挂载守卫 fail-closed；副本内改实现后以子进程跑本判据文件）

## R-G9 变异与实测

| 项 | 内容 |
|---|---|
| 变异 | 把 `loadSkillArchive` 的返回改成无条件 `status: 'ok', collected: true`（空目录也当 PASS）|
| 目标判据 | G-G9-c（空集 ⇒ status=empty、collected=false、reason 含「未采集」）|
| 实测红集 | 只有 G-G9-c（G-G9-a/b/d 仍绿，证明判据之间不互相串味）|
| 命令 | `DSH_SKILLS_ARCHIVE_REVERSE=1 node --test test/w14-skills-archive.test.js` |

## 实测输出（2026-12-07 17:37 施工机）

```
正向：RC=0，ok 1/2/3/4（G-G9-a 有文件 ok、G-G9-b 缺节 dir-missing、G-G9-c 空集 empty、G-G9-d 看板接线）
反向：RC=0，ok 1..5；子进程红集 = ["G-G9-c"]（与登记一致）
```

## 口径说明

1. 「实测」= 真改副本实现、真跑判据、真解析 TAP 的红集，不是人工声称。
2. 空集与缺节都必须 `collected=false`：空=未采集，不是 0 条全绿（P1 同词表；看板走 BD2Gap 机检节点，禁 `|| 0`）。
3. 本线只做插件侧读取与判据；团队目录本体（lions/docs/team）不在本线权限内，跨仓件只反馈。

## 引用

- 实现：`lib/team-workspace.js`（`loadSkillArchive` / `loadTeamWorkspace.skills`）
- 契约：`schema/team-skills.v0_1.json`
- 文档：`docs/TEAM-WORKSPACE.md` §1.5、`README.md` 0.15.2 节
- 台账：`criteria/mechanism-ledger.json` → `m-skills-archive`
