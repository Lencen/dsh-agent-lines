/**
 * W11 生命周期 / 角色 / 看板桥 / 交接 10 工具判据（0.14.4）
 *
 * 关联工具：line_create / line_retire / line_rebind / line_init_team / line_set_role /
 *          line_rename / line_team_board / line_department_board / line_handoff /
 *          line_handover_manager
 *
 * 正向（验收命令）：
 *   node --test test/tool-lifecycle-batch.test.js
 *
 * 反向（每条判据的「改回旧行为必须转红」实测；子进程 spawn，env 去掉 NODE_TEST_CONTEXT）：
 *   DSH_LIFECYCLE_REVERSE=1 node --test test/tool-lifecycle-batch.test.js
 *     R-1 去掉 10 个工具的 manager 身份校验（任何调用方放行）-> (i) 必红
 *   DSH_LIFECYCLE_REVERSE=2 node --test test/tool-lifecycle-batch.test.js
 *     R-2 看板桥把「不可用」改写成 available:true + 空数组（冒充可用）-> (iii) 必红
 *   DSH_LIFECYCLE_REVERSE=3 node --test test/tool-lifecycle-batch.test.js
 *     R-3 line_retire 只在内存标记 retired、不落库（旧行为：库仍 active）-> (ii)-retire 必红
 *   DSH_LIFECYCLE_REVERSE=4 node --test test/tool-lifecycle-batch.test.js
 *     R-4 line_create 不写 line_events 审计事件（去掉创建期 setTitle 审计）-> (ii)-create 必红
 *   DSH_LIFECYCLE_REVERSE=5 node --test test/tool-lifecycle-batch.test.js
 *     R-5 line_handover_manager 不解除旧负责人绑定（旧负责人未退役）-> (iv) 必红
 *
 * 纪律：仓库 lib/ 零改动。反向只在 mkdtemp 出来的 lib 副本上改，改完即弃（after 清理）。
 * 判据只用工具层可观测面（line_list / line_handoff / line_send / line_team_board 等），
 * 不 import 任何 lib 内部私有符号（只经 scripts/lib/plugin-harness.mjs 激活 apply）。
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..')
const reverseMode = process.env.DSH_LIFECYCLE_REVERSE || ''
const tmpDirs = []

function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** W11 点名、且源码里确有 manager 闸门的 10 个工具（逐个断言具体码，无「无闸门」项）。 */
const GATED_TOOLS = Object.freeze([
  'line_create',
  'line_retire',
  'line_rebind',
  'line_init_team',
  'line_set_role',
  'line_rename',
  'line_team_board',
  'line_department_board',
  'line_handoff',
  'line_handover_manager',
])

/**
 * 反向变异表：每条只改 lib 副本里的指定锚点，锚点必须唯一命中（count===1），
 * 命中总数写进 reverse 输出，证明「改了哪几处」可复核。
 */
const MUTATIONS = {
  1: {
    name: 'R-1 去掉 10 个工具的 manager 身份校验（任何调用方放行）',
    file: 'lib/tools.js',
    expectFailure: 'W11(i)',
    edits: [
      {
        label: 'line_create 闸门',
        from: "          throw new LineError('LINE_CREATE_FORBIDDEN', `Only ${config.createFrom} may create lines`, { caller: def.label, createFrom: config.createFrom })",
        to: '          void 0 // R-1 reverse: manager gate removed',
      },
      {
        label: 'line_retire 闸门',
        from: "        if (caller.label !== config.createFrom) throw new LineError('LINE_CREATE_FORBIDDEN', `Only ${config.createFrom} may retire lines`, { caller: caller.label })",
        to: '        void 0 // R-1 reverse: manager gate removed',
      },
      {
        label: 'line_rebind 闸门',
        from: "        if (caller.label !== config.createFrom) throw new LineError('LINE_CREATE_FORBIDDEN', `Only ${config.createFrom} may rebind lines`, { caller: caller.label })",
        to: '        void 0 // R-1 reverse: manager gate removed',
      },
      {
        label: 'line_init_team 闸门',
        from: "        if (caller.label !== config.createFrom) throw new LineError('LINE_CREATE_FORBIDDEN', 'Only ' + config.createFrom + ' may initialize the team workspace', { caller: caller.label })",
        to: '        void 0 // R-1 reverse: manager gate removed',
      },
      {
        label: 'line_set_role 闸门',
        from: "        if (caller.label !== config.createFrom) throw new LineError('LINE_CREATE_FORBIDDEN', `Only ${config.createFrom} may set roles`, { caller: caller.label })",
        to: '        void 0 // R-1 reverse: manager gate removed',
      },
      {
        label: 'line_rename 闸门',
        from: "        if (caller.label !== config.createFrom) throw new LineError('LINE_CREATE_FORBIDDEN', `Only ${config.createFrom} may rename lines`, { caller: caller.label })",
        to: '        void 0 // R-1 reverse: manager gate removed',
      },
      {
        label: 'line_team_board 闸门',
        from: "        if (caller.label !== config.createFrom) throw new LineError('LINE_CREATE_FORBIDDEN', `Only ${config.createFrom} may read the team board`, { caller: caller.label })",
        to: '        void 0 // R-1 reverse: manager gate removed',
      },
      {
        label: 'line_department_board 闸门',
        from: "        if (caller.label !== config.createFrom) throw new LineError('LINE_CREATE_FORBIDDEN', `Only ${config.createFrom} may read a department board`, { caller: caller.label })",
        to: '        void 0 // R-1 reverse: manager gate removed',
      },
      {
        label: 'line_handoff 闸门',
        from: "        if (caller.label !== config.createFrom) throw new LineError('LINE_CREATE_FORBIDDEN', `Only ${config.createFrom} may create handoffs`, { caller: caller.label })",
        to: '        void 0 // R-1 reverse: manager gate removed',
      },
      {
        label: 'line_handover_manager 闸门',
        from: "        if (caller.label !== config.createFrom) throw new LineError('LINE_CREATE_FORBIDDEN', `Only ${config.createFrom} may hand over the manager role`, { caller: caller.label })",
        to: '        void 0 // R-1 reverse: manager gate removed',
      },
    ],
  },
  2: {
    name: 'R-2 看板桥把不可用改写成 available:true + 空数组（冒充可用）',
    file: 'lib/tools.js',
    expectFailure: 'W11(iii)',
    edits: [
      {
        label: 'line_team_board: agentTeams 服务未挂载',
        from: "        if (service === undefined) return { available: false, reason: 'agentTeams service is not mounted', tasks: [], lines: [], inbox: [] }",
        to: '        if (service === undefined) return { available: true, tasks: [], lines: [], inbox: [] }',
      },
      {
        label: 'line_team_board: tryMembership 抛错（服务不可用）',
        from: '        try { membership = service.tryMembership(exec.agent) } catch (error) { return { available: false, reason: String(error?.message ?? error), tasks: [], lines: [], inbox: [] } }',
        to: '        try { membership = service.tryMembership(exec.agent) } catch (error) { return { available: true, tasks: [], lines: [], inbox: [] } }',
      },
      {
        label: 'officialTeamOf: 目标会话不 live',
        from: "  if (lineAgent === undefined) return { available: false, reason: 'line session is not live' }",
        to: '  if (lineAgent === undefined) return { available: true, lead: false, members: [], tasks: [], summary: officialSummary([]) }',
      },
      {
        label: 'line_department_board: 桥接不可用',
        from: '        if (team.available !== true) return { available: false, line: label, reason: team.reason, officialTeam: null, summary: null, tasks: [], messages: [] }',
        to: "        if (team.available !== true) return { available: true, line: label, officialTeam: { leadName: 'lead', members: [] }, summary: officialSummary([]), tasks: [], messages: [] }",
      },
    ],
  },
  3: {
    name: 'R-3 line_retire 只在内存标记 retired、不落库（库仍 active）',
    file: 'lib/index.js',
    expectFailure: 'W11(ii) line_retire',
    edits: [
      {
        label: 'retireLine: store.retire',
        from: '    const updated = store.retire({ agentId: config.agentId, line: label, actor, reason })',
        to: "    const updated = { ...row, lifecycle: 'retired', counts: store.messageCounts({ agentId: config.agentId, line: label }) } // R-3 reverse: not persisted",
      },
    ],
  },
  4: {
    name: 'R-4 line_create 不写 line_events 审计事件（去掉创建期 setTitle 审计）',
    file: 'lib/index.js',
    expectFailure: 'W11(ii) line_create',
    edits: [
      {
        label: 'createLine: store.setTitle 审计',
        from: '    try { store.setTitle({ agentId: config.agentId, line: label, title }) } catch { /* title is best-effort after acquire */ }',
        to: '    void 0 // R-4 reverse: create no longer records the title audit event',
      },
    ],
  },
  5: {
    name: 'R-5 line_handover_manager 不解除旧负责人绑定（旧负责人未退役）',
    file: 'lib/index.js',
    expectFailure: 'W11(iv)',
    edits: [
      {
        label: 'rebindManager: lineDefs.delete(oldSessionId)',
        from: '    if (oldSessionId !== null) lineDefs.delete(oldSessionId)',
        to: '    void 0 // R-5 reverse: old manager session stays bound',
      },
    ],
  },
}

async function loadHarnessFactory() {
  if (reverseMode === '') {
    const module = await import('../scripts/lib/plugin-harness.mjs')
    return { createPluginHarness: module.createPluginHarness, mutation: null }
  }
  const mutation = MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_LIFECYCLE_REVERSE=' + reverseMode)
  const dir = mkdtempSync(join(tmpBase(), 'dsh-lifecycle-reverse-'))
  tmpDirs.push(dir)
  cpSync(join(ROOT, 'lib'), join(dir, 'lib'), { recursive: true })
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true })
  cpSync(join(ROOT, 'scripts', 'lib', 'plugin-harness.mjs'), join(dir, 'scripts', 'lib', 'plugin-harness.mjs'))
  const target = join(dir, mutation.file)
  let source = readFileSync(target, 'utf8')
  for (const edit of mutation.edits) {
    const hits = source.split(edit.from).length - 1
    assert.equal(hits, 1, mutation.name + '：变异锚点未唯一命中（' + edit.label + '，命中 ' + hits + ' 次）')
    source = source.replace(edit.from, edit.to)
  }
  writeFileSync(target, source)
  const module = await import(pathToFileURL(join(dir, 'scripts', 'lib', 'plugin-harness.mjs')).href)
  console.log('[reverse] ' + mutation.name + '｜锚点 ' + mutation.edits.length + ' 处｜期望红：' + mutation.expectFailure)
  return { createPluginHarness: module.createPluginHarness, mutation }
}

const { createPluginHarness } = await loadHarnessFactory()

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

/** 调用并区分「成功」与「抛错」：返回 { value } 或 { error }。 */
async function settle(promise) {
  try {
    return { value: await promise, error: null }
  } catch (error) {
    return { value: null, error }
  }
}

function projectLines(list) {
  return (list?.lines ?? []).map((line) => ({
    label: line.label,
    lifecycle: line.lifecycle,
    status: line.status,
    sessionId: line.session_id,
    pending: line.pending,
    leaseLive: line.leaseLive,
  })).sort((a, b) => String(a.label).localeCompare(String(b.label)))
}

/** 只读看板用的假 Agent Teams 服务：manager 是 lead，任务 1 条。 */
const FAKE_AGENT_TEAMS = Object.freeze({
  tryMembership: () => ({ role: 'lead' }),
  listMembers: () => [{ name: 'manager', role: 'lead', status: 'running' }],
  listTasks: () => [{
    id: 'task-1', revision: 1, subject: 'ch1', description: '', status: 'pending',
    blockedBy: [], writeScopes: [], ownerName: 'manager', ready: true, writeScopeWarnings: [],
  }],
})

// ---------------------------------------------------------------------------
// (i) 非 manager 身份：10 个有闸门工具逐个断言具体错误码
// ---------------------------------------------------------------------------

test('W11(i) 10 个有闸门工具：非 manager 身份被拒且错误码明确为 LINE_CREATE_FORBIDDEN', async () => {
  const h = createPluginHarness({ tmpBase: tmpBase() })
  try {
    await h.activate({ allowCreate: true, bootstrapOnCreate: false, pollMs: 60_000 })
    const manager = h.agentFor('sess-manager')
    const worker = h.agentFor('sess-worker')
    // line_init_team 的 teamRoot 指到夹具临时目录：即使反向把闸门拆掉，也不许往仓库里写文件。
    const cases = [
      ['line_create', { label: 'neg-create' }],
      ['line_retire', { line: 'worker' }],
      ['line_rebind', { line: 'worker', sessionId: 'sess-manager' }],
      ['line_init_team', { teamRoot: join(h.tmpDir, 'neg-team') }],
      ['line_set_role', { line: 'worker', role: '替身' }],
      ['line_rename', { line: 'worker', title: '替身' }],
      ['line_team_board', {}],
      ['line_department_board', { line: 'worker' }],
      ['line_handoff', { line: 'worker', format: 'json' }],
      ['line_handover_manager', { sessionId: 'sess-manager', confirm: 'handover-manager' }],
    ]
    assert.deepEqual(cases.map(([name]) => name).sort(), [...GATED_TOOLS].sort(), 'W11 的 10 个工具必须逐个落在判据里')

    for (const [name, args] of cases) {
      assert.equal(h.tools.has(name), true, name + ' 未注册：manager 闸门判据无从谈起')
      const { error } = await settle(h.tools.invoke(name, args, { agent: worker }))
      assert.ok(error !== null, name + '：非 manager 身份竟然调用成功（manager 闸门缺失）')
      assert.equal(error.code, 'LINE_CREATE_FORBIDDEN',
        name + '：非 manager 身份的拒绝码必须明确为 LINE_CREATE_FORBIDDEN，实际=' + String(error.code) + ' / ' + String(error.message))
      assert.match(String(error.message), /manager/i, name + '：拒绝信息里必须点名 manager 身份')
    }

    // 正向对照：同一套注册下 manager 调用不是恒拒 —— 证明上面的拒绝来自身份，而不是工具坏了。
    const role = await h.tools.invoke('line_set_role', { line: 'worker', role: '执行' }, { agent: manager })
    assert.equal(role.role, '执行', 'manager 调用 line_set_role 必须成功（反向对照）')

    // 错误码口径必须落在协议文档里，不留悬空码。
    const protocol = readFileSync(join(ROOT, 'docs', 'PROTOCOL.md'), 'utf8')
    assert.match(protocol, /\| LINE_CREATE_FORBIDDEN \| 调用方不是配置的 createFrom manager \|/,
      'docs/PROTOCOL.md 必须登记 LINE_CREATE_FORBIDDEN 的口径')
  } finally {
    await h.close()
  }
})

// ---------------------------------------------------------------------------
// (ii) line_retire 后投递停止
// ---------------------------------------------------------------------------

test('W11(ii) line_retire 后投递停止：refused + 租约释放 + 无新投递', async () => {
  const h = createPluginHarness({ tmpBase: tmpBase() })
  try {
    await h.activate({ allowCreate: true, bootstrapOnCreate: false, pollMs: 100 })
    const manager = h.agentFor('sess-manager')
    const created = await h.tools.invoke('line_create', { label: 'retire-target', role: '临时' }, { agent: manager })
    assert.equal(created.created, true)
    const sent = await h.tools.invoke('line_send', { to: 'retire-target', text: 'retire 前投递' }, { agent: manager })
    assert.equal(sent.delivery, 'pending', '活性线投递应为 pending')
    await h.waitForDelivery(sent.id, { timeoutMs: 5_000 })
    assert.equal(h.deliveryCount(sent.id), 1, 'retire 前投递循环必须真的在跑（恰好投递一次）')

    const retired = await h.tools.invoke('line_retire', { line: 'retire-target', reason: 'done' }, { agent: manager })
    assert.equal(retired.lifecycle, 'retired')
    assert.equal(retired.action, 'retired')
    assert.equal(retired.status, 'offline')

    const list = await h.tools.invoke('line_list', {}, { agent: manager })
    const row = list.lines.find((line) => line.label === 'retire-target')
    assert.ok(row, 'retire 后 line_list 仍须列出该线（保留历史）')
    assert.equal(row.lifecycle, 'retired')
    assert.equal(row.status, 'offline')
    assert.equal(row.lease, null, 'retire 后不得仍持租约（租约不释放 = 投递循环可能继续）')
    assert.equal(row.leaseLive, false)
    assert.equal(row.health, 'unavailable')
    assert.equal(row.pending, 0)

    const deliveredBefore = h.deliveries.filter((entry) => entry.sessionId === created.sessionId).length
    const refused = await h.tools.invoke('line_send', { to: 'retire-target', text: 'retire 后投递' }, { agent: manager })
    assert.equal(refused.delivery, 'refused', 'retire 后 line_send 必须 refused（不得静默入队）')
    assert.equal(refused.reason, 'retired')
    assert.equal(refused.id, null, 'refused 不得落消息行')

    const afterList = await h.tools.invoke('line_list', {}, { agent: manager })
    assert.equal(afterList.lines.find((line) => line.label === 'retire-target').pending, 0, 'refused 之后 pending 必须仍为 0')
    await sleep(300)
    const deliveredAfter = h.deliveries.filter((entry) => entry.sessionId === created.sessionId).length
    assert.equal(deliveredAfter, deliveredBefore, 'retire 之后不得再向该 Session 投递')

    const handoff = await h.tools.invoke('line_handoff', { line: 'retire-target', format: 'json' }, { agent: manager })
    assert.equal(handoff.events[0]?.action, 'retire', 'retire 必须在 line_events 落事件（当前最新一条）')
    assert.equal(handoff.events[0]?.reason, 'done')
  } finally {
    await h.close()
  }
})

// ---------------------------------------------------------------------------
// (ii) line_create 写生命周期事件（line_events，工具侧经 line_handoff 可观测）
// ---------------------------------------------------------------------------

test('W11(ii) line_create 写 line_events 审计事件（create=title；replace 追加 rebind）', async () => {
  const h = createPluginHarness({ tmpBase: tmpBase() })
  try {
    await h.activate({ allowCreate: true, bootstrapOnCreate: false, pollMs: 60_000 })
    const manager = h.agentFor('sess-manager')
    const created = await h.tools.invoke('line_create', { label: 'event-line', role: '写手', title: '写手 · 事件' }, { agent: manager })
    assert.equal(created.created, true)

    // 注：当前实现中 line_create 不新增专用 "create" 动作；创建期的 line_events 审计行是 setTitle 落的 "title"。
    // 本判据只钉住「创建必须在 line_events 留下可观测审计行」，不虚构动作名。
    const snap = await h.tools.invoke('line_handoff', { line: 'event-line', format: 'json' }, { agent: manager })
    assert.ok(Array.isArray(snap.events) && snap.events.length >= 1,
      'line_create 必须在 line_events 落审计事件（经 line_handoff.events 可观测），实际=' + JSON.stringify(snap.events))
    const titleEvent = snap.events.find((event) => event.action === 'title')
    assert.ok(titleEvent, 'line_create 的创建期审计事件缺失，实际 actions=' + JSON.stringify(snap.events.map((event) => event.action)))
    assert.equal(JSON.parse(titleEvent.detail).title, '写手 · 事件')

    const replaced = await h.tools.invoke('line_create', { label: 'event-line', replace: true, force: true, reason: 'context full' }, { agent: manager })
    assert.equal(replaced.replaced, true)
    const snap2 = await h.tools.invoke('line_handoff', { line: 'event-line', format: 'json' }, { agent: manager })
    assert.equal(snap2.sessionId, replaced.sessionId, 'replace 后 handoff 必须指向新会话')
    const rebind = snap2.events.find((event) => event.action === 'rebind' && event.new_session_id === replaced.sessionId)
    assert.ok(rebind, 'replace 必须落 rebind 生命周期事件（old -> new），实际 actions=' + JSON.stringify(snap2.events.map((event) => event.action)))
    assert.equal(rebind.old_session_id, created.sessionId)
  } finally {
    await h.close()
  }
})

// ---------------------------------------------------------------------------
// (iii) 看板桥：不可用必须明确报，不得静默空数组
// ---------------------------------------------------------------------------

test('W11(iii) 看板桥接到不 live 的会话必须明确报不可用（不得用空数组冒充可用）', async () => {
  // A. 没有 agentTeams 服务：团队板必须 available:false + reason，而不是 available:true + 空数组。
  const bare = createPluginHarness({ tmpBase: tmpBase() })
  try {
    await bare.activate({ allowCreate: true, bootstrapOnCreate: false, pollMs: 60_000 })
    const manager = bare.agentFor('sess-manager')
    const board = await bare.tools.invoke('line_team_board', {}, { agent: manager })
    assert.equal(board.available, false,
      '桥接不可用时必须 available:false（不得用 available:true + 空 tasks/lines 冒充可用），实际=' + JSON.stringify({ available: board.available, reason: board.reason }))
    assert.equal(typeof board.reason, 'string')
    assert.ok(board.reason.trim().length > 0, '不可用必须给出非空 reason，不得静默')

    const dept = await bare.tools.invoke('line_department_board', { line: 'worker' }, { agent: manager })
    assert.equal(dept.available, false, '目标会话不 live 时部门板必须 available:false')
    assert.equal(dept.reason, 'line session is not live', '不可用原因必须点明会话不 live')
    assert.deepEqual(dept.tasks, [])
    assert.deepEqual(dept.messages, [])
  } finally {
    await bare.close()
  }

  // B. 有 agentTeams 服务：live 线可用；不 live 线的桥接必须明确不可用（不是空 summary 冒充可用）。
  const h = createPluginHarness({ tmpBase: tmpBase(), agentTeams: FAKE_AGENT_TEAMS })
  try {
    await h.activate({ allowCreate: true, bootstrapOnCreate: false, pollMs: 60_000 })
    const manager = h.agentFor('sess-manager')
    const board = await h.tools.invoke('line_team_board', {}, { agent: manager })
    assert.equal(board.available, true, '服务已挂载时团队板必须可用')
    const managerLine = board.lines.find((line) => line.label === 'manager')
    const workerLine = board.lines.find((line) => line.label === 'worker')
    assert.ok(managerLine && workerLine, '团队板必须列出全部线')
    assert.equal(managerLine.officialTeamAvailable, true, 'live 线的官队桥接必须可用')
    assert.equal(workerLine.officialTeamAvailable, false,
      '不 live 的会话必须明确 officialTeamAvailable:false，不得用空 deptSummary 冒充可用')
    assert.equal(workerLine.deptSummary, null)

    const deptManager = await h.tools.invoke('line_department_board', { line: 'manager' }, { agent: manager })
    assert.equal(deptManager.available, true, 'live 线的部门板必须可用（对照）')
    assert.ok(deptManager.tasks.length >= 1, 'live 线部门板必须真的桥到任务，空数组不算可用')

    const deptWorker = await h.tools.invoke('line_department_board', { line: 'worker' }, { agent: manager })
    assert.equal(deptWorker.available, false, '不 live 的会话部门板必须 available:false')
    assert.equal(deptWorker.reason, 'line session is not live')
    assert.deepEqual(deptWorker.tasks, [], '不可用时 tasks 为空，但必须由 available:false 表达（不是静默空数组）')
  } finally {
    await h.close()
  }
})

// ---------------------------------------------------------------------------
// (iii) 看板只读
// ---------------------------------------------------------------------------

test('W11(iii) 看板只读：调用前后 lines/消息/生命周期零变化', async () => {
  const h = createPluginHarness({ tmpBase: tmpBase(), agentTeams: FAKE_AGENT_TEAMS })
  try {
    await h.activate({ allowCreate: true, bootstrapOnCreate: false, pollMs: 60_000 })
    const manager = h.agentFor('sess-manager')
    const before = await h.tools.invoke('line_list', {}, { agent: manager })
    const handoffBefore = await h.tools.invoke('line_handoff', { line: 'worker', format: 'json' }, { agent: manager })

    const board = await h.tools.invoke('line_team_board', {}, { agent: manager })
    assert.equal(board.available, true)
    const dept = await h.tools.invoke('line_department_board', { line: 'manager' }, { agent: manager })
    assert.equal(dept.available, true)

    const after = await h.tools.invoke('line_list', {}, { agent: manager })
    const handoffAfter = await h.tools.invoke('line_handoff', { line: 'worker', format: 'json' }, { agent: manager })
    assert.deepEqual(projectLines(after), projectLines(before), '看板不得改变任何线的 lifecycle/status/session/pending/lease')
    assert.deepEqual(handoffAfter.counts, handoffBefore.counts, '看板不得改变消息计数')
    assert.equal(handoffAfter.lifecycle, handoffBefore.lifecycle, '看板不得改变生命周期')
    assert.equal(handoffAfter.sessionId, handoffBefore.sessionId, '看板不得改绑会话')
    assert.ok(!h.tools.names().includes('line_team_board_write'), '看板桥不得新增写工具')
  } finally {
    await h.close()
  }
})

// ---------------------------------------------------------------------------
// (iv) 交接：旧负责人退役、角色与新会话一致
// ---------------------------------------------------------------------------

test('W11(iv) line_handoff / line_handover_manager：旧负责人退役、角色与新会话一致', async () => {
  const h = createPluginHarness({ tmpBase: tmpBase() })
  try {
    await h.activate({ allowCreate: true, bootstrapOnCreate: false, pollMs: 60_000 })
    const oldManager = h.agentFor('sess-manager')
    const before = await h.tools.invoke('line_handoff', { line: 'manager', format: 'json' }, { agent: oldManager })
    assert.equal(before.sessionId, 'sess-manager')
    assert.equal(before.role, '负责人')
    assert.equal(before.lifecycle, 'active')

    const handover = await h.tools.invoke('line_handover_manager', { create: true, confirm: 'handover-manager', reason: '轮换' }, { agent: oldManager })
    assert.equal(handover.createdNew, true, 'create:true 必须真的新建 root 会话')
    assert.equal(handover.oldSessionId, 'sess-manager')
    assert.ok(handover.newSessionId && handover.newSessionId !== 'sess-manager')
    assert.equal(handover.retiredTitleTagged, true, '旧负责人 Session 必须被打退役标记（旧负责人退役证据）')
    const retireTag = h.renameCalls.find((call) => call.sessionId === 'sess-manager' && String(call.title).startsWith('【退役'))
    assert.ok(retireTag, '旧负责人 Title 必须落【退役…】前缀，实际 renames=' + JSON.stringify(h.renameCalls))
    assert.match(String(retireTag.title), /^【退役[0-9]{6}】负责人/, '退役标记必须保留原角色标题')

    const newManager = h.agentFor(handover.newSessionId)
    const after = await h.tools.invoke('line_handoff', { line: 'manager', format: 'json' }, { agent: newManager })
    assert.equal(after.sessionId, handover.newSessionId, '交接后 handoff 必须指向新会话（角色与新会话一致）')
    assert.equal(after.role, before.role, '交接后 manager 角色必须与旧负责人一致')
    assert.equal(after.generation, before.generation + 1, '交接必须递增 generation')
    const rebind = after.events.find((event) => event.action === 'rebind' && event.new_session_id === handover.newSessionId)
    assert.ok(rebind, '交接必须在 line_events 落 rebind(old -> new)')
    assert.equal(rebind.old_session_id, 'sess-manager')

    // 旧负责人必须真的退休：解绑后再拿 manager 工具调用 -> LINE_NOT_BOUND。
    const stale = await settle(h.tools.invoke('line_rename', { line: 'manager', title: '旧负责人' }, { agent: oldManager }))
    assert.ok(stale.error !== null, '旧负责人交接后仍能调用 manager 工具 -> 未退役')
    assert.equal(stale.error.code, 'LINE_NOT_BOUND', '旧负责人必须已解绑（LINE_NOT_BOUND），实际=' + String(stale.error.code))

    // 新负责人必须能正常行使 manager 角色，且 handoff 跟得上。
    const renamed = await h.tools.invoke('line_rename', { line: 'manager', title: '负责人 · 新' }, { agent: newManager })
    assert.equal(renamed.title, '负责人 · 新')
    const after2 = await h.tools.invoke('line_handoff', { line: 'manager', format: 'json' }, { agent: newManager })
    assert.equal(after2.title, '负责人 · 新')
    assert.equal(after2.sessionId, handover.newSessionId)
    assert.equal(after2.role, before.role)
  } finally {
    await h.close()
  }
})

// ---------------------------------------------------------------------------
// 反向实测：每条判据「改回旧行为」后必须在子进程里转红
// ---------------------------------------------------------------------------

if (reverseMode === '') {
  for (const key of Object.keys(MUTATIONS)) {
    const mutation = MUTATIONS[key]
    test('W11 反向 ' + mutation.name + ' 后判据必须红', () => {
      // 子进程必须去掉 NODE_TEST_CONTEXT，否则 node:test 会把用例当成别的运行器而跳过（W6 踩过）。
      const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
      const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 240_000,
        env: { ...baseEnv, DSH_LIFECYCLE_REVERSE: key },
      })
      const output = String(result.stdout ?? '') + String(result.stderr ?? '')
      assert.notEqual(result.status, 0,
        mutation.name + ' 竟然全绿 —— 判据对它不敏感，作废重写（rc=' + String(result.status) + '）\n' + output)
      assert.match(output, /# fail [1-9]/, mutation.name + ' 应至少有一条断言失败\n' + output)
      assert.ok(output.includes(mutation.expectFailure),
        mutation.name + ' 必须打红对应判据 ' + mutation.expectFailure + '，实际输出未出现该测试名\n' + output)
      assert.ok(output.includes('锚点 ' + mutation.edits.length + ' 处'),
        mutation.name + ' 的变异锚点命中数必须可见（期望 ' + mutation.edits.length + ' 处）\n' + output)
    })
  }
}
