import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// W10 查询与观测类 6 工具（line_messages / line_trace / line_purge / line_communications /
// line_metrics / line_observe）的工具级判据（0.14.4 P3），每工具至少一条否定/边界断言。
//
// 正向：node --test test/tool-query-observability.test.js
// 反向（改回旧行为/错误实现都必须转红；子进程 spawn，env 解构去掉 NODE_TEST_CONTEXT）：
//   DSH_QUERY_REVERSE=1 node --test test/tool-query-observability.test.js   # R-W10-1 line_trace 不读 line_events（恒空事件 + 未知 id 返回空）
//   DSH_QUERY_REVERSE=2 node --test test/tool-query-observability.test.js   # R-W10-2 line_purge 无条件全删（不看 state/created_at）
//   DSH_QUERY_REVERSE=3 node --test test/tool-query-observability.test.js   # R-W10-3 line_messages 未知目标报错（空集不再成立）
//   DSH_QUERY_REVERSE=4 node --test test/tool-query-observability.test.js   # R-W10-4 line_communications 丢掉 taskRef 过滤
//   DSH_QUERY_REVERSE=5 node --test test/tool-query-observability.test.js   # R-W10-5 line_metrics basis 改写成账单口径
//   DSH_QUERY_REVERSE=6 node --test test/tool-query-observability.test.js   # R-W10-6 CLI observe 自行整形（不再与工具同源同值）
//
// 两条工单文本与冻结实现的偏差（已在交付说明里如实登记，不许改 lib 凑判据）：
//   (a) 工单写「line_trace 未知 messageId 返回空 events 且不抛」，冻结实现是 lib/tools.js:603
//       抛 LINE_MESSAGE_NOT_FOUND。改它即改查询语义（W10「不许做」第一条）且违反「不改 lib/」红线，
//       故判据按实际契约断言「未知 id 必须显式报错、不得静默空集」，并单列「不可满足」。
//   (b) 工单写「line_purge 留 line_events」，实现把 purged 审计事件写进 message_events
//       （lib/store.js:547 #msgEvent），line_events 是生命周期事件表。判据断言 purged 事件
//       在 message_events 里且删除后仍可读（审计不丢），并断言 line_events 里没有 purge 行。
//
// 夹具来源：scripts/lib/plugin-harness.mjs（真 apply()，transport='sqlite' 以便直接数表与跑 CLI）。
const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..')
const reverseMode = process.env.DSH_QUERY_REVERSE || ''
const tmpDirs = []

const AGENT = 'agent-w10'
const SELF = 'inst-w10'
const LINES = Object.freeze([
  { label: 'manager', sessionId: 'sess-manager', role: '负责人' },
  { label: 'worker', sessionId: 'sess-worker', role: '执行' },
  { label: 'parked', sessionId: 'sess-parked', role: '旁路线' },
])
const LIVE_SESSIONS = ['sess-manager', 'sess-worker', 'sess-parked']
// 管理线专属工具（communications/metrics/observe 等）挂在 allowCreate=true 的注册块里（lib/tools.js:659）。
const ALLOW_CREATE = true

// 每条反向只改唯一锚点，再拿整树副本跑同一批判据；仓库内 lib/ 零改动。
const REVERSE_MUTATIONS = {
  1: {
    name: 'R-W10-1 line_trace 不读 line_events（恒空 + 未知 id 返回空）',
    edits: [
      {
        file: 'lib/tools.js',
        from: '      const row = store.messageById(id)\n      if (row === undefined) throw new LineError(\'LINE_MESSAGE_NOT_FOUND\', `No message ${id}`)',
        to: '      const row = store.messageById(id)\n      if (row === undefined) return { message: null, events: [] }',
      },
      {
        file: 'lib/tools.js',
        from: '        events: store.eventsForMessage(id).map(e => ({ seq: e.seq, state: e.state, at: e.at, attempt: e.attempt, actor: e.actor, detail: e.detail })),',
        to: '        events: [],',
      },
    ],
  },
  2: {
    name: 'R-W10-2 line_purge 无条件全删（不看 state / created_at）',
    edits: [
      {
        file: 'lib/store.js',
        from: '      const rows = this.#stmt(`SELECT id FROM messages WHERE to_agent = ? AND state IN (${filter}) AND created_at < ?`).all(agentId, ...wanted, cutoff)',
        to: '      const rows = this.#stmt(\'SELECT id FROM messages WHERE to_agent = ?\').all(agentId)',
      },
    ],
  },
  3: {
    name: 'R-W10-3 line_messages 未知目标报错（否定断言「空集不抛」失效）',
    edits: [
      {
        file: 'lib/tools.js',
        from: '      const states = Array.isArray(args.states) ? args.states.map(String) : []',
        to: '      if (store.getLine(caller.agentId, target) === undefined) throw new LineError(\'LINE_NOT_FOUND\', \'No such line: \' + target)\n      const states = Array.isArray(args.states) ? args.states.map(String) : []',
      },
    ],
  },
  4: {
    name: 'R-W10-4 line_communications 丢掉 taskRef 过滤',
    edits: [
      {
        file: 'lib/store.js',
        from: "    if (taskRef !== null) { clauses.push('task_ref = ?'); args.push(String(taskRef)) }",
        to: '    if (taskRef !== null) { /* R-W10-4 变异：taskRef 过滤被丢掉 */ }',
      },
    ],
  },
  5: {
    name: 'R-W10-5 line_metrics basis 改写成账单口径',
    edits: [
      {
        file: 'lib/tools.js',
        from: "            basis: 'session-level cumulative usage sampled periodically; totalTokens = uncached input + output + cache read/write, decodeTokens/output = output only; increments are estimates, not billing',",
        to: "            basis: 'session-level exact billing: costs are final and authoritative',",
      },
    ],
  },
  6: {
    name: 'R-W10-6 CLI observe 自行整形（不再与 line_observe 同源同值）',
    edits: [
      {
        file: 'bin/dsh-agent-lines.js',
        from: '      print({ db: store.dbPath, ...result }, opts.json)',
        to: '      print({ db: store.dbPath, ...result, messages: result.messages.map(m => ({ id: m.id, from: m.from, to: m.to })) }, opts.json)',
      },
    ],
  },
}

function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

async function loadTree() {
  if (reverseMode === '') {
    const harnessModule = await import('../scripts/lib/plugin-harness.mjs')
    const storeModule = await import('../lib/store.js')
    return {
      treeRoot: ROOT,
      cli: join(ROOT, 'bin', 'dsh-agent-lines.js'),
      createPluginHarness: harnessModule.createPluginHarness,
      LineStore: storeModule.LineStore,
      anchorHits: [],
    }
  }
  const mutation = REVERSE_MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_QUERY_REVERSE=' + reverseMode)
  const dir = mkdtempSync(join(tmpBase(), 'dsh-w10-reverse-'))
  tmpDirs.push(dir)
  cpSync(join(ROOT, 'lib'), join(dir, 'lib'), { recursive: true })
  cpSync(join(ROOT, 'bin'), join(dir, 'bin'), { recursive: true })
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true })
  cpSync(join(ROOT, 'scripts', 'lib', 'plugin-harness.mjs'), join(dir, 'scripts', 'lib', 'plugin-harness.mjs'))
  const anchorHits = []
  for (const edit of mutation.edits) {
    const file = join(dir, edit.file)
    const source = readFileSync(file, 'utf8')
    const count = source.split(edit.from).length - 1
    anchorHits.push({ file: edit.file, count })
    assert.equal(count, 1, '反向变异点（' + mutation.name + ' @ ' + edit.file + '）未唯一命中，实际命中 ' + count + ' 次')
    writeFileSync(file, source.replace(edit.from, edit.to))
  }
  console.log('[W10 reverse ' + reverseMode + '] ' + mutation.name + ' ｜ 锚点命中=' + JSON.stringify(anchorHits))
  const harnessModule = await import(pathToFileURL(join(dir, 'scripts', 'lib', 'plugin-harness.mjs')).href)
  const storeModule = await import(pathToFileURL(join(dir, 'lib', 'store.js')).href)
  return {
    treeRoot: dir,
    cli: join(dir, 'bin', 'dsh-agent-lines.js'),
    createPluginHarness: harnessModule.createPluginHarness,
    LineStore: storeModule.LineStore,
    anchorHits,
  }
}

const { treeRoot: TREE_ROOT, cli: CLI, createPluginHarness, LineStore, anchorHits } = await loadTree()

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

/**
 * 夹具（9 条消息，状态全部用真实迁移造出，不伪造行）：
 *   worker 上：q1（acked）、trace（delivered，事件 queued/claimed/delivered）、other（delivered）
 *   manager 上：reply（worker->manager，task-alpha，delivered）、self（manager->manager，delivered）
 *   parked 上：oldAcked（created -100s，acked）、oldFailed（created -90s，failed）、
 *             fresh（created -1s，acked）、pendingOld（created -300s，pending_approval）
 * purge 截止线 = now - 50s：只有 oldAcked/oldFailed 同时满足「终态 + 早于截止」=> 应删 2 条。
 * fresh 未超期、pendingOld 非终态（审批中）都必须留下 —— 无条件全删的变异会连它们一起删。
 */
function seed(dbPath, now) {
  const store = new LineStore(dbPath)
  const ids = {}
  try {
    for (const line of ['manager', 'worker', 'parked']) {
      store.acquire({ agentId: AGENT, line, sessionId: 'sess-' + line, instanceId: SELF, ttlMs: 600_000, now })
    }
    ids.q1 = store.send({ agentId: AGENT, fromLine: 'manager', to: 'worker', text: 'w10-q1', now: now - 5000 }).id
    ids.trace = store.send({ agentId: AGENT, fromLine: 'manager', to: 'worker', text: 'w10-trace', taskRef: 'task-alpha', now: now - 4000 }).id
    ids.other = store.send({ agentId: AGENT, fromLine: 'manager', to: 'worker', text: 'w10-other', taskRef: 'task-beta', now: now - 3000 }).id
    ids.reply = store.send({ agentId: AGENT, fromLine: 'worker', to: 'manager', text: 'w10-reply', taskRef: 'task-alpha', now: now - 2000 }).id
    ids.self = store.send({ agentId: AGENT, fromLine: 'manager', to: 'manager', text: 'w10-same-line', now: now - 1500 }).id

    const workerClaimed = store.claim({ agentId: AGENT, line: 'worker', instanceId: SELF, limit: 10, now })
    assert.deepEqual(workerClaimed.map(row => row.id).sort(), [ids.q1, ids.trace, ids.other].sort(),
      '夹具：worker 上三条消息必须都 claim 到')
    for (const row of workerClaimed) store.markDelivered(row.id, SELF, now - 1000)
    store.markAck({ agentId: AGENT, line: 'worker', messageId: ids.q1, now: now - 900 })

    const managerClaimed = store.claim({ agentId: AGENT, line: 'manager', instanceId: SELF, limit: 10, now })
    assert.deepEqual(managerClaimed.map(row => row.id).sort(), [ids.reply, ids.self].sort(),
      '夹具：manager 上两条消息必须都 claim 到')
    for (const row of managerClaimed) store.markDelivered(row.id, SELF, now - 1000)

    ids.oldAcked = store.send({ agentId: AGENT, fromLine: 'manager', to: 'parked', text: 'w10-old-acked', now: now - 100_000 }).id
    ids.oldFailed = store.send({ agentId: AGENT, fromLine: 'manager', to: 'parked', text: 'w10-old-failed', now: now - 90_000 }).id
    ids.fresh = store.send({ agentId: AGENT, fromLine: 'manager', to: 'parked', text: 'w10-fresh', now: now - 1_000 }).id
    const parkedClaimed = store.claim({ agentId: AGENT, line: 'parked', instanceId: SELF, limit: 10, now })
    assert.deepEqual(parkedClaimed.map(row => row.id).sort(), [ids.oldAcked, ids.oldFailed, ids.fresh].sort(),
      '夹具：parked 上三条终态候选必须都 claim 到')
    for (const row of parkedClaimed) store.markDelivered(row.id, SELF, now - 500)
    store.markAck({ agentId: AGENT, line: 'parked', messageId: ids.oldAcked, now: now - 400 })
    store.markError(ids.oldFailed, SELF, 'w10 harness failure', { maxAttempts: 1, now: now - 400 })
    store.markAck({ agentId: AGENT, line: 'parked', messageId: ids.fresh, now: now - 400 })
    ids.pendingOld = store.send({ agentId: AGENT, fromLine: 'manager', to: 'parked', text: 'w10-old-pending', requireApproval: true, now: now - 300_000 }).id

    const states = Object.fromEntries(store.db.prepare('SELECT id, state FROM messages').all().map(row => [row.id, row.state]))
    assert.deepEqual(states, {
      [ids.q1]: 'acked',
      [ids.trace]: 'delivered',
      [ids.other]: 'delivered',
      [ids.reply]: 'delivered',
      [ids.self]: 'delivered',
      [ids.oldAcked]: 'acked',
      [ids.oldFailed]: 'failed',
      [ids.fresh]: 'acked',
      [ids.pendingOld]: 'pending_approval',
    }, '夹具：9 条消息的初始状态必须与断言前提一致')
  } finally {
    store.close()
  }
  return ids
}

async function boot() {
  const harness = createPluginHarness({ agentId: AGENT, lines: LINES, liveSessions: LIVE_SESSIONS, tmpBase: tmpBase() })
  const now = Date.now()
  const ids = seed(harness.dbPath, now)
  try {
    await harness.activate({
      transport: 'sqlite',
      dbPath: harness.dbPath,
      instanceId: SELF,
      allowCreate: ALLOW_CREATE,
      allowClaim: false,
      pollMs: 60_000,
      leaseTtlMs: 600_000,
      tokenSampleMs: 600_000,
      lines: LINES,
      createFrom: 'manager',
    })
  } catch (error) {
    await harness.close()
    throw error
  }
  return { harness, ids, now }
}

/** 以某条线的身份调工具（agent 必须是活着的 Session，否则工具根本没绑定）。 */
function call(harness, name, args = {}, line = 'manager') {
  return harness.tools.invoke(name, args, { agent: harness.agentFor('sess-' + line) })
}

/** 一次「必须被拒」的调用：把抛错收成返回值，好让断言点交给具体错误码。 */
async function rejected(promise) {
  try {
    return { value: await promise, error: null }
  } catch (error) {
    return { value: null, error }
  }
}

function dbView(dbPath) {
  const store = new LineStore(dbPath)
  try {
    const rows = store.db.prepare('SELECT id, state FROM messages').all()
    const byId = new Map(rows.map(row => [row.id, { id: row.id, state: row.state }]))
    return { total: rows.length, row: (id) => byId.get(String(id)) }
  } finally {
    store.close()
  }
}

function assertCode(attempt, code, label) {
  assert.equal(attempt.error === null, false, label + ' 必须被拒，实际成功返回 ' + JSON.stringify(attempt.value))
  assert.equal(attempt.error.code, code, label + ' 必须报 ' + code + '，实际 ' + String(attempt.error.code) + '：' + String(attempt.error.message))
}

// ---------------------------------------------------------------------------
// Q1 line_messages：未知目标 -> 空集不抛（否定）；身份闸门与状态过滤（边界）
// ---------------------------------------------------------------------------
test('Q1 line_messages：未知目标返回空集且不抛；状态过滤/身份闸门可判', async () => {
  const { harness, ids } = await boot()
  try {
    const all = await call(harness, 'line_messages', { line: 'worker' })
    assert.deepEqual(all.messages.map(message => message.id).sort(), [ids.q1, ids.trace, ids.other].sort(),
      'manager 查 worker 必须看到三条；实际 ' + JSON.stringify(all.messages.map(message => message.id)))
    assert.deepEqual(all.counts, { acked: 1, delivered: 2 }, 'byState 计数必须与表内一致')
    assert.equal(all.states, 'all', '未传 states 时回显 all')

    const delivered = await call(harness, 'line_messages', { line: 'worker', states: ['delivered'] })
    assert.deepEqual(delivered.messages.map(message => message.id).sort(), [ids.trace, ids.other].sort(),
      'states 过滤必须只留 delivered 两条')

    // 否定 1：未知 line（不可达目标）=> 空集 + 零计数，绝不抛错
    const unknownLine = await call(harness, 'line_messages', { line: 'no-such-line-w10' })
    assert.deepEqual(unknownLine.messages, [], '未知 line 必须返回空集，不得抛错')
    assert.equal(unknownLine.messages.length, 0, '未知 line 的 messages.length 必须是 0')
    assert.deepEqual(unknownLine.counts, {}, '未知 line 的 counts 必须为空对象（不是抛错、不是全量）')
    assert.equal(unknownLine.line, 'no-such-line-w10', '未知 line 必须原样回显目标')

    // 否定 2：未知/无匹配 state => 空集不抛（边界过滤）
    const unknownState = await call(harness, 'line_messages', { line: 'worker', states: ['expired'] })
    assert.deepEqual(unknownState.messages, [], '无匹配 state 必须返回空集，不得抛错')
    assert.deepEqual(unknownState.states, ['expired'], 'states 必须原样回显过滤条件')

    // 身份闸门：非 manager 不得查别的线（错误码必须精确）
    const forbidden = await rejected(call(harness, 'line_messages', { line: 'parked' }, 'worker'))
    assertCode(forbidden, 'LINE_CREATE_FORBIDDEN', '非 manager 查别的线')

    // 工单偏差登记：line_messages 没有 taskRef 参数（工具面把 taskRef 放在 line_communications）
    const schema = harness.tools.get('line_messages').parameters
    assert.equal(Object.hasOwn(schema.properties, 'taskRef'), false,
      'line_messages 的入参里没有 taskRef（该过滤属于 line_communications）；工单「未知 taskRef -> 空集」在此工具上无对应参数')
    assert.equal(schema.additionalProperties, false, 'line_messages 必须拒绝未声明参数（additionalProperties:false）')
  } finally {
    await harness.close()
  }
})

// ---------------------------------------------------------------------------
// Q2 line_trace：已存在消息必须返回真实事件流；未知 id 必须显式 404（不得静默空集）
// ---------------------------------------------------------------------------
test('Q2 line_trace：已知消息事件流逐条对齐；未知 messageId 显式报错；越权可判', async () => {
  const { harness, ids } = await boot()
  try {
    const store = new LineStore(harness.dbPath)
    let expected
    try {
      expected = store.eventsForMessage(ids.trace).map(event => ({
        seq: event.seq, state: event.state, at: event.at, attempt: event.attempt, actor: event.actor, detail: event.detail,
      }))
    } finally {
      store.close()
    }
    assert.deepEqual(expected.map(event => event.state), ['queued', 'claimed', 'delivered'],
      '夹具：trace 那条必须恰好有 queued/claimed/delivered 三个事件')

    const traced = await call(harness, 'line_trace', { messageId: ids.trace })
    assert.equal(traced.message.id, ids.trace)
    assert.equal(traced.message.state, 'delivered', 'message.state 必须与表内一致')
    assert.equal(traced.events.length, expected.length,
      'line_trace 必须返回真实事件流（' + expected.length + ' 条），实际 ' + traced.events.length + ' 条')
    assert.deepEqual(traced.events, expected, '事件流必须与 message_events 逐字段一致（seq/state/at/attempt/actor/detail）')
    for (let i = 1; i < traced.events.length; i += 1) {
      assert.ok(traced.events[i].seq > traced.events[i - 1].seq, '事件 seq 必须严格递增')
    }

    // 涉事线（worker 是 to_line）也能 trace：证明闸门是「manager 或涉事线」而不是 manager-only
    const byWorker = await call(harness, 'line_trace', { messageId: ids.trace }, 'worker')
    assert.equal(byWorker.events.length, expected.length, '涉事线 trace 同一消息必须看到同样事件数')

    // 否定 1：未知 messageId 必须显式报错，不得返回空 events 假绿（与工单文本的偏差见文件头 (a)）
    const unknown = await rejected(call(harness, 'line_trace', { messageId: 'msg_no_such_w10' }))
    assertCode(unknown, 'LINE_MESSAGE_NOT_FOUND', 'line_trace 未知 messageId')
    assert.match(String(unknown.error.message), /msg_no_such_w10/, '错误信息必须带出未知 id，便于定位')
    assert.equal(unknown.value, null, '未知 messageId 不得返回任何载荷（不许静默空集）')

    // 否定 2：既非 manager 也非涉事线 -> 拒绝
    const forbidden = await rejected(call(harness, 'line_trace', { messageId: ids.trace }, 'parked'))
    assertCode(forbidden, 'LINE_CREATE_FORBIDDEN', '非涉事线 trace 消息')
  } finally {
    await harness.close()
  }
})

// ---------------------------------------------------------------------------
// Q3 line_purge：只删「终态 + 早于截止」者；未超期/非终态留下；审计事件不丢
// ---------------------------------------------------------------------------
test('Q3 line_purge：2 条超期终态删除、1 条未超期与 1 条审批中留下，purged 事件保留', async () => {
  const { harness, ids, now } = await boot()
  try {
    const cutoff = now - 50_000
    const before = dbView(harness.dbPath)
    assert.equal(before.total, 9, '夹具：purge 前必须 9 行')

    // 默认 dryRun=true：只报数、不删
    const dry = await call(harness, 'line_purge', { before: cutoff })
    assert.deepEqual(dry, { wouldDelete: 2, deleted: 0, dryRun: true },
      'dryRun 默认必须只报数：2 条终态超期候选，0 删除；实际 ' + JSON.stringify(dry))
    assert.equal(dbView(harness.dbPath).total, 9, 'dryRun 之后行数必须仍是 9')

    const real = await call(harness, 'line_purge', { before: cutoff, dryRun: false })
    assert.deepEqual(real, { wouldDelete: 2, deleted: 2, dryRun: false },
      '只准删 2 条（oldAcked/oldFailed）；实际 ' + JSON.stringify(real))

    const after = dbView(harness.dbPath)
    assert.equal(after.total, 7, '删除 2 条后必须剩 7 行，实际 ' + after.total)
    assert.equal(after.row(ids.oldAcked), undefined, '超期且已 ack 的那条必须被删')
    assert.equal(after.row(ids.oldFailed), undefined, '超期且 failed 的那条必须被删')
    assert.equal(after.row(ids.fresh).state, 'acked', '未超期的那条必须原地保留（不得被时间外全删）')
    assert.equal(after.row(ids.pendingOld).state, 'pending_approval', '非终态（审批中）必须保留（不得被状态外全删）')
    assert.equal(after.row(ids.trace).state, 'delivered', '非终态候选（delivered）也必须保留')

    // 审计事件：purged 落在 message_events，删除消息行后仍可读（事件表不是级联删）
    const store = new LineStore(harness.dbPath)
    try {
      const oldEvents = store.eventsForMessage(ids.oldAcked)
      const purged = oldEvents.filter(event => event.state === 'purged')
      assert.equal(purged.length, 1, '被删消息必须留下恰好 1 条 purged 审计事件，实际 ' + purged.length)
      assert.equal(purged[0].actor, 'manager', 'purged 事件 actor 必须是执行 purge 的线')
      assert.equal(purged[0].detail, 'purge', 'purged 事件 detail 必须是 purge')
      assert.equal(store.eventsForMessage(ids.oldFailed).filter(event => event.state === 'purged').length, 1,
        '两条被删消息都必须各留 1 条 purged 事件')
      const purgeRows = store.db.prepare("SELECT COUNT(*) AS n FROM message_events WHERE state = 'purged'").get()
      assert.equal(Number(purgeRows.n), 2, 'message_events 里 purged 事件总数必须等于删除条数 2')
      const lineEventPurge = store.db.prepare("SELECT COUNT(*) AS n FROM line_events WHERE action LIKE '%purge%'").get()
      assert.equal(Number(lineEventPurge.n), 0,
        'purge 审计不在 line_events（那是生命周期事件表）；工单写法偏差见文件头 (b)')
    } finally {
      store.close()
    }

    // 被删消息不得在查询面复活；留下的仍可查
    const visible = await call(harness, 'line_messages', { line: 'parked' })
    assert.deepEqual(visible.messages.map(message => message.id).sort(), [ids.fresh, ids.pendingOld].sort(),
      'purge 后 line_messages 只该剩 fresh 与 pendingOld；实际 ' + JSON.stringify(visible.messages.map(message => message.id)))

    // 否定：非 manager 不得 purge（错误码精确，且不得删任何行）
    const forbidden = await rejected(call(harness, 'line_purge', { before: cutoff, dryRun: false }, 'worker'))
    assertCode(forbidden, 'LINE_CREATE_FORBIDDEN', '非 manager 调用 line_purge')
    assert.equal(dbView(harness.dbPath).total, 7, '被拒之后行数必须仍是 7（不得半删）')
  } finally {
    await harness.close()
  }
})

// ---------------------------------------------------------------------------
// Q4 line_communications：未知 taskRef -> 空集不抛（否定）；已知 taskRef 精确过滤
// ---------------------------------------------------------------------------
test('Q4 line_communications：未知 taskRef 返回空集；已知 taskRef 只回该任务；非 manager 被拒', async () => {
  const { harness, ids } = await boot()
  try {
    const known = await call(harness, 'line_communications', { taskRef: 'task-alpha' })
    assert.equal(known.schemaVersion, 1, 'schemaVersion 必须是 1')
    assert.equal(known.count, 2, 'task-alpha 必须恰好 2 条（manager->worker 与 worker->manager），实际 ' + known.count)
    assert.deepEqual(known.messages.map(message => message.id).sort(), [ids.trace, ids.reply].sort(),
      'task-alpha 必须只回两条；实际 ' + JSON.stringify(known.messages.map(message => message.id)))
    for (const message of known.messages) assert.equal(message.taskRef, 'task-alpha', '过滤结果的 taskRef 必须都是 task-alpha')

    const withState = await call(harness, 'line_communications', { taskRef: 'task-alpha', state: 'delivered' })
    assert.deepEqual(withState.messages.map(message => message.id).sort(), [ids.trace, ids.reply].sort(),
      'taskRef + state 组合过滤必须同时生效')

    // 否定：未知 taskRef（不可达任务）=> 空集 + count 0，绝不抛错
    const unknown = await call(harness, 'line_communications', { taskRef: 'task-no-such-w10' })
    assert.equal(unknown.count, 0, '未知 taskRef 必须 count=0，实际 ' + unknown.count)
    assert.deepEqual(unknown.messages, [], '未知 taskRef 必须返回空集，不得抛错')
    assert.equal(unknown.schemaVersion, 1, '空集时 schemaVersion 仍必须是 1')
    assert.match(String(unknown.note), /private messages/i, 'note 必须保留「不暴露官方私有消息」的口径')

    // 身份闸门
    const forbidden = await rejected(call(harness, 'line_communications', { taskRef: 'task-alpha' }, 'worker'))
    assertCode(forbidden, 'LINE_CREATE_FORBIDDEN', '非 manager 读 communications')
  } finally {
    await harness.close()
  }
})

// ---------------------------------------------------------------------------
// Q5 line_metrics：tokens 口径为估计（basis 明说），不得出现账单/费用/计价字段或措辞
// ---------------------------------------------------------------------------
const MONEY_WORD = /cost|price|charge|fee|currency|amount|账单|费用|计费/i

function collectKeys(value, path, hits) {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => collectKeys(entry, path + '[' + index + ']', hits))
    return
  }
  if (value === null || typeof value !== 'object') return
  for (const [key, child] of Object.entries(value)) {
    if (MONEY_WORD.test(key)) hits.push(path + '.' + key)
    collectKeys(child, path + '.' + key, hits)
  }
}

function collectStrings(value, hits) {
  if (Array.isArray(value)) {
    for (const entry of value) collectStrings(entry, hits)
    return
  }
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string') hits.push(value)
    return
  }
  for (const child of Object.values(value)) collectStrings(child, hits)
}

test('Q5 line_metrics：tokens 为估计口径、无账单措辞/字段；计数与表内一致；非 manager 被拒', async () => {
  const { harness } = await boot()
  try {
    const metrics = await call(harness, 'line_metrics', {})
    assert.equal(metrics.schemaVersion, 1, 'schemaVersion 必须是 1')
    assert.equal(Number.isFinite(metrics.generatedAt), true, 'generatedAt 必须是有限数')
    assert.ok(Array.isArray(metrics.limitations) && metrics.limitations.length > 0, 'limitations 不得为空（必须先说口径边界）')

    const store = new LineStore(harness.dbPath)
    let expectedTotal
    try {
      expectedTotal = Number(store.db.prepare('SELECT COUNT(*) AS n FROM messages').get().n)
    } finally {
      store.close()
    }
    assert.equal(metrics.messages.total, expectedTotal, 'messages.total 必须等于表内消息总数（不得估算）')
    const stateSum = metrics.messages.byState.reduce((sum, row) => sum + Number(row.n), 0)
    assert.equal(stateSum, expectedTotal, 'byState 计数之和必须等于总数')

    // tokens 必须有数且口径是估计
    assert.equal(typeof metrics.tokens.totalTokens, 'number', 'tokens.totalTokens 必须是数值')
    assert.equal(Number.isFinite(metrics.tokens.totalTokens), true, 'tokens.totalTokens 必须有限')
    assert.ok(metrics.tokens.totalTokens >= 0, 'tokens.totalTokens 不得为负')
    assert.equal(Array.isArray(metrics.tokens.byLine), true, 'tokens.byLine 必须是数组')
    assert.ok(metrics.tokens.byLine.length > 0, 'tokens.byLine 不得为空')
    for (const line of metrics.tokens.byLine) {
      for (const key of ['decodeTokens', 'inputTokens', 'totalTokens', 'today', 'window', 'samples']) {
        assert.equal(Number.isFinite(Number(line[key])), true, 'tokens.byLine.' + key + ' 必须是有限数')
        assert.ok(Number(line[key]) >= 0, 'tokens.byLine.' + key + ' 不得为负')
      }
    }
    assert.equal(typeof metrics.tokens.basis, 'string', 'tokens.basis 必须显式声明口径')
    assert.match(metrics.tokens.basis, /estimate/i, 'tokens.basis 必须明说是估计（estimates）')
    assert.match(metrics.tokens.basis, /not billing/i, 'tokens.basis 必须明说 not billing（不是账单）')
    assert.match(metrics.tokens.basis, /session-level/i, 'tokens.basis 必须明说是会话级累计')
    assert.ok(metrics.limitations.some(text => /per-task token attribution/i.test(String(text))),
      'limitations 必须声明没有 per-task token 归因')
    assert.equal(metrics.messages.note, 'ack overdue is flagged and counted only; never auto-redelivered (preserves I2)',
      'messages.note 必须保留「只报数不自动重投」口径')

    // 否定：不得出现账单/费用/计价字段；不得出现非否定式的 billing 措辞
    const keyHits = []
    collectKeys(metrics, 'metrics', keyHits)
    assert.deepEqual(keyHits, [], 'line_metrics 不得出现账单/费用/计价字段：' + JSON.stringify(keyHits))

    const strings = []
    collectStrings(metrics, strings)
    const money = strings.filter(text => MONEY_WORD.test(text))
    assert.deepEqual(money, [], 'line_metrics 不得出现 cost/price/charge/fee/currency/amount/费用/账单/计费 措辞：'
      + JSON.stringify(money))
    const billingHits = strings.filter(text => /billing/i.test(text))
    assert.equal(billingHits.length, 1, 'billing 只允许出现在 tokens.basis 的「not billing」否定式里，实际命中 ' + billingHits.length + ' 处')
    for (const text of billingHits) {
      assert.match(text, /not billing/i, 'billing 措辞必须是否定式「not billing」，不得声称账单：' + text)
      assert.equal(/(?<!not )billing/i.test(text), false, '不得出现非否定式 billing：' + text)
    }

    // 身份闸门
    const forbidden = await rejected(call(harness, 'line_metrics', {}, 'worker'))
    assertCode(forbidden, 'LINE_CREATE_FORBIDDEN', '非 manager 读 metrics')
  } finally {
    await harness.close()
  }
})

// ---------------------------------------------------------------------------
// Q6 line_observe 与 CLI observe 同源：同一 DB 同一参数 -> 字段集与取值逐字段一致
// ---------------------------------------------------------------------------
function runCli(dbPath, args) {
  const result = spawnSync(process.execPath, [CLI, '--db', dbPath, '--json', 'observe', '--agent', AGENT, ...args], {
    cwd: TREE_ROOT,
    encoding: 'utf8',
    timeout: 60_000,
  })
  const output = String(result.stdout ?? '') + String(result.stderr ?? '')
  assert.equal(result.status, 0, 'CLI observe 必须退出码 0，实际 ' + result.status + '：' + output)
  try {
    return JSON.parse(String(result.stdout))
  } catch (error) {
    assert.fail('CLI observe 必须输出可解析 JSON：' + output)
  }
}

test('Q6 line_observe 与 CLI observe 同源同值；未知 line 两边都空集且不抛', async () => {
  const { harness } = await boot()
  try {
    const toolResult = await call(harness, 'line_observe', { limit: 50 })
    const cliResult = runCli(harness.dbPath, ['--limit', '50'])
    assert.equal(cliResult.db, harness.dbPath, 'CLI 必须回报同一 db 路径')
    const { db: _db, ...cliPayload } = cliResult
    assert.deepEqual(Object.keys(cliPayload).sort(), Object.keys(toolResult).sort(),
      'CLI observe 与 line_observe 的顶层字段集必须一致')
    assert.deepEqual(cliPayload, toolResult, 'CLI observe 与 line_observe 必须同源同值（同一 store.observe）')

    // 语义边界：observe 只看跨线消息（from_line != to_line），manager 同线自投的 self 不得出现
    const store = new LineStore(harness.dbPath)
    let expected
    try {
      expected = store.db.prepare(`SELECT id FROM messages WHERE (from_agent = ? OR to_agent = ?) AND from_line != to_line
        ORDER BY created_at DESC LIMIT 50`).all(AGENT, AGENT).map(row => row.id)
    } finally {
      store.close()
    }
    assert.deepEqual(toolResult.messages.map(message => message.id), expected,
      'observe 的消息集合必须是「跨线 + created_at DESC」；实际 ' + JSON.stringify(toolResult.messages.map(message => message.id)))
    const selfId = toolResult.messages.find(message => message.id === 'w10-same-line')
    assert.equal(selfId, undefined, 'observe 不得包含同线自投消息（from_line == to_line）')
    assert.equal(toolResult.count, expected.length, 'count 必须等于 messages.length')

    // 否定：未知 line（不可达过滤）=> 工具与 CLI 都空集、CLI 不抛
    const toolEmpty = await call(harness, 'line_observe', { line: 'no-such-line-w10' })
    assert.equal(toolEmpty.count, 0, '未知 line 过滤必须 count=0，实际 ' + toolEmpty.count)
    assert.deepEqual(toolEmpty.messages, [], '未知 line 过滤必须返回空集，不得抛错')
    const cliEmptyRaw = runCli(harness.dbPath, ['--line', 'no-such-line-w10'])
    const { db: _db2, ...cliEmpty } = cliEmptyRaw
    assert.deepEqual(cliEmpty, toolEmpty, '未知 line 时 CLI 与工具必须仍是同一口径（同为空集）')

    // 身份闸门：非 manager 调 line_observe 被拒（CLI 无身份，不走这条闸门）
    const forbidden = await rejected(call(harness, 'line_observe', {}, 'worker'))
    assertCode(forbidden, 'LINE_CREATE_FORBIDDEN', '非 manager 调 line_observe')
  } finally {
    await harness.close()
  }
})

// ---------------------------------------------------------------------------
// 反向：正常模式下用元判据自动跑 6 条变异副本，断言 rc!=0 且含 '# fail [1-9]'。
// 子进程 env 必须去掉 NODE_TEST_CONTEXT，否则 node:test 会把用例跳过（W6/W8 已踩过）。
// ---------------------------------------------------------------------------
if (reverseMode === '') {
  for (const key of ['1', '2', '3', '4', '5', '6']) {
    test('W10 反向 ' + REVERSE_MUTATIONS[key].name + ' 后判据必须红', () => {
      const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
      const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 240_000,
        env: { ...baseEnv, DSH_QUERY_REVERSE: key },
      })
      const output = String(result.stdout ?? '') + String(result.stderr ?? '')
      assert.notEqual(result.status, 0, REVERSE_MUTATIONS[key].name + ' 竟然全绿 —— 判据对它不敏感，作废重写\n' + output)
      assert.match(output, /# fail [1-9]/, REVERSE_MUTATIONS[key].name + ' 应至少有一条断言失败\n' + output)
    })
  }
}
