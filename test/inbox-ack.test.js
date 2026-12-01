import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// W8 / 收件与确认四件套（line_inbox / line_ack / line_redeliver / line_manager_ack）。
//
// 正向：node --test test/inbox-ack.test.js test/protocol.test.js
// 反向（两条旧行为都必须转红）：
//   DSH_INBOX_ACK_REVERSE=1 node --test test/inbox-ack.test.js   # R-W8-1 line_ack 改回「确认即删除消息」
//   DSH_INBOX_ACK_REVERSE=2 node --test test/inbox-ack.test.js   # R-W8-2 line_redeliver 改成「任意状态都可重投」
//
// 口径（工单 W8）：
//   - state 枚举不变（queued/claimed/delivered/acked/failed/expired/pending_approval），不加「已读已删」混合态。
//   - ack 只置 acked，绝不删行：行数一律用 store.db 直接数，不用工具返回值自证。
//   - redeliver 的状态闸门在 lib/store.js#redeliver（只放行 failed/expired），工具层原样透传 LINE_DELIVERY_STATE。
//   - line_manager_ack 的身份闸门在工具层（caller.label !== config.createFrom => LINE_CREATE_FORBIDDEN）。
//
// 夹具来源：scripts/lib/plugin-harness.mjs（真 apply()，transport='sqlite' 以便用 store.db 数行）。
const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..')
const reverseMode = process.env.DSH_INBOX_ACK_REVERSE || ''
const tmpDirs = []

const AGENT = 'agent-w8'
const SELF = 'inst-w8-self'
const LINES = Object.freeze([
  { label: 'manager', sessionId: 'sess-manager', role: '负责人' },
  { label: 'worker', sessionId: 'sess-worker', role: '执行' },
])
// worker 的 Session 必须在 liveSessions 里：插件只给 live 的 Session 绑定工具（lib/index.js:921）。
const LIVE_SESSIONS = ['sess-manager', 'sess-worker']

// 每条反向只改一个文件里唯一的一处锚点，再拿副本跑同一批判据。
const REVERSE_MUTATIONS = {
  1: {
    name: 'R-W8-1 line_ack 改回「确认即删除消息」',
    file: 'lib/tools.js',
    from: "      const row = store.markAck({ agentId: def.agentId, line: def.label, messageId: args.messageId })\n      return { messageId: row.id, acked: true, alreadyAcked: row.alreadyAcked === true }",
    to: "      const row = store.markAck({ agentId: def.agentId, line: def.label, messageId: args.messageId })\n      store.db.prepare('DELETE FROM messages WHERE id = ?').run(row.id)\n      return { messageId: row.id, acked: true, alreadyAcked: row.alreadyAcked === true }",
  },
  2: {
    name: 'R-W8-2 line_redeliver 改成「任意状态都可重投」',
    file: 'lib/store.js',
    from: "      if (row.state !== 'failed' && row.state !== 'expired') {",
    to: '      if (false) {',
  },
}

function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

/**
 * 正常模式：直接用本树。反向模式：把 lib/ + scripts/lib/plugin-harness.mjs 复制到临时目录、
 * 打上变异后从副本导入（父进程与子进程都只认副本，否则变异会被真源码掩盖）。
 */
async function loadTree() {
  if (reverseMode === '') {
    const harnessModule = await import('../scripts/lib/plugin-harness.mjs')
    const storeModule = await import('../lib/store.js')
    return { root: ROOT, createPluginHarness: harnessModule.createPluginHarness, LineStore: storeModule.LineStore }
  }
  const mutation = REVERSE_MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_INBOX_ACK_REVERSE=' + reverseMode)
  const dir = mkdtempSync(join(tmpBase(), 'dsh-inbox-ack-reverse-'))
  tmpDirs.push(dir)
  cpSync(join(ROOT, 'lib'), join(dir, 'lib'), { recursive: true })
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true })
  cpSync(join(ROOT, 'scripts', 'lib', 'plugin-harness.mjs'), join(dir, 'scripts', 'lib', 'plugin-harness.mjs'))
  const file = join(dir, mutation.file)
  const source = readFileSync(file, 'utf8')
  assert.equal(source.split(mutation.from).length - 1, 1, '反向变异点（' + mutation.name + '）未唯一命中')
  writeFileSync(file, source.replace(mutation.from, mutation.to))
  const harnessModule = await import(pathToFileURL(join(dir, 'scripts', 'lib', 'plugin-harness.mjs')).href)
  const storeModule = await import(pathToFileURL(join(dir, 'lib', 'store.js')).href)
  return { root: dir, createPluginHarness: harnessModule.createPluginHarness, LineStore: storeModule.LineStore }
}

const { root: TREE_ROOT, createPluginHarness, LineStore } = await loadTree()

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

/**
 * 夹具：三条线都登记在库（manager/worker 在 config.lines 里，parked 故意不在 => 没有投递循环碰它）。
 * 六条消息：
 *   worker 上 acked 一条 + delivered 一条（(i) 用；acked 就是「已确认」，delivered 就是「未确认」）
 *   parked 上 expired / failed / queued / pending_approval 各一条（(iii) 用）
 * 全部状态由 store 的真实迁移造出来（send -> claim -> markDelivered -> markAck / markError，TTL 走 #requeueStale）。
 */
function seed(dbPath) {
  const store = new LineStore(dbPath)
  const now = Date.now()
  const ids = {}
  try {
    const acquire = (line, sessionId) => store.acquire({ agentId: AGENT, line, sessionId, instanceId: SELF, ttlMs: 600_000, now })
    acquire('manager', 'sess-manager')
    acquire('worker', 'sess-worker')
    acquire('parked', 'sess-parked')

    // (i)(ii)：worker 一条已确认、一条已投递未确认
    ids.acked = store.send({ agentId: AGENT, fromLine: 'manager', to: 'worker', text: 'w8-already-acked', now }).id
    ids.unacked = store.send({ agentId: AGENT, fromLine: 'manager', to: 'worker', text: 'w8-unacked', now }).id
    const workerClaimed = store.claim({ agentId: AGENT, line: 'worker', instanceId: SELF, limit: 10, now })
    assert.equal(workerClaimed.length, 2, '夹具：worker 上两条消息都必须被 claim 到')
    for (const row of workerClaimed) store.markDelivered(row.id, SELF, now)
    store.markAck({ agentId: AGENT, line: 'worker', messageId: ids.acked, now })

    // (iii)：parked 上 expired / failed / queued / pending_approval
    ids.expired = store.send({ agentId: AGENT, fromLine: 'manager', to: 'parked', text: 'w8-expired', ttlMs: 1_000, now: now - 10_000 }).id
    ids.failed = store.send({ agentId: AGENT, fromLine: 'manager', to: 'parked', text: 'w8-failed', now }).id
    const parkedClaimed = store.claim({ agentId: AGENT, line: 'parked', instanceId: SELF, limit: 10, now })
    assert.deepEqual(parkedClaimed.map(row => row.id), [ids.failed],
      '夹具：parked 上只该 claim 到 failed 那条（expired 那条应已被 TTL 判成 expired）')
    store.markError(ids.failed, SELF, 'w8 harness failure', { maxAttempts: 1, now })
    ids.queued = store.send({ agentId: AGENT, fromLine: 'manager', to: 'parked', text: 'w8-queued', now }).id
    ids.pending = store.send({ agentId: AGENT, fromLine: 'manager', to: 'parked', text: 'w8-pending-approval', requireApproval: true, now }).id

    const states = Object.fromEntries(store.db.prepare('SELECT id, state FROM messages').all().map(row => [row.id, row.state]))
    assert.deepEqual(states, {
      [ids.acked]: 'acked',
      [ids.unacked]: 'delivered',
      [ids.expired]: 'expired',
      [ids.failed]: 'failed',
      [ids.queued]: 'queued',
      [ids.pending]: 'pending_approval',
    }, '夹具：六条消息的初始状态必须与断言前提一致')
  } finally {
    store.close()
  }
  return ids
}

async function boot({ allowCreate = false } = {}) {
  const harness = createPluginHarness({ agentId: AGENT, lines: LINES, liveSessions: LIVE_SESSIONS, tmpBase: tmpBase() })
  const ids = seed(harness.dbPath)
  try {
    await harness.activate({
      transport: 'sqlite',
      dbPath: harness.dbPath,
      instanceId: SELF,
      allowCreate,
      allowClaim: false,
      pollMs: 60_000,
      leaseTtlMs: 600_000,
      lines: LINES,
      createFrom: 'manager',
    })
  } catch (error) {
    await harness.close()
    throw error
  }
  return { harness, ids }
}

/** 以某条线的身份调工具（agent 必须是活着的 Session，否则工具根本没绑定）。 */
function call(harness, name, args = {}, line = 'manager') {
  return harness.tools.invoke(name, args, { agent: harness.agentFor('sess-' + line) })
}

/**
 * 一次「必须被拒」的调用：把抛错收成返回值，好让断言点交给具体错误码，
 * 而不是靠 assert.rejects 的 "Missing expected rejection." 这类无信息失败。
 */
async function rejected(promise) {
  try {
    return { value: await promise, error: null }
  } catch (error) {
    return { value: null, error }
  }
}

/** 行数与单行状态：一律读表，只信 DB。 */
function dbView(dbPath, messageId) {
  const store = new LineStore(dbPath)
  try {
    const total = Number(store.db.prepare('SELECT COUNT(*) AS n FROM messages').get().n)
    const row = messageId === undefined
      ? undefined
      : store.db.prepare('SELECT id, state, acked_at FROM messages WHERE id = ?').get(String(messageId))
    return { total, row }
  } finally {
    store.close()
  }
}

test('(i) line_inbox 默认只含未确认；includeAcked:true 才带已确认', async () => {
  const { harness, ids } = await boot()
  try {
    const byDefault = await call(harness, 'line_inbox', {}, 'worker')
    const withAcked = await call(harness, 'line_inbox', { includeAcked: true }, 'worker')

    assert.deepEqual(byDefault.messages.map(message => message.id), [ids.unacked],
      '默认收件箱只该有未确认那条；实际 ' + JSON.stringify(byDefault.messages.map(message => message.id)))
    assert.equal(byDefault.messages.some(message => message.id === ids.acked), false,
      '默认收件箱不得含已 ack 消息 ' + ids.acked)
    assert.equal(byDefault.messages[0].state, 'delivered', '未确认消息的 state 是 delivered')

    assert.deepEqual(withAcked.messages.map(message => message.id).sort(), [ids.acked, ids.unacked].sort(),
      'includeAcked:true 必须两条都在；实际 ' + JSON.stringify(withAcked.messages.map(message => message.id)))
    const ackedView = withAcked.messages.find(message => message.id === ids.acked)
    assert.equal(ackedView.state, 'acked', '已确认那条在 includeAcked:true 下 state 应为 acked')
    const unackedView = withAcked.messages.find(message => message.id === ids.unacked)
    assert.equal(unackedView.state, 'delivered', '未确认那条 state 仍是 delivered')
  } finally {
    await harness.close()
  }
})

test('(ii) line_ack 置已确认但不删除消息（ack 前后 messages 行数不变）', async () => {
  const { harness, ids } = await boot()
  try {
    const before = dbView(harness.dbPath, ids.unacked)
    assert.equal(before.row.state, 'delivered', '前提：待 ack 的那条必须是 delivered')

    const result = await call(harness, 'line_ack', { messageId: ids.unacked }, 'worker')
    const after = dbView(harness.dbPath, ids.unacked)

    assert.equal(result.messageId, ids.unacked)
    assert.equal(result.acked, true)
    assert.equal(result.alreadyAcked, false, '首次 ack 的 alreadyAcked 必须是 false')
    assert.equal(after.total, before.total,
      'line_ack 不得删除消息：messages 行数必须 ' + before.total + ' 行保持不变，实际 ' + after.total + ' 行')
    assert.notEqual(after.row, undefined, 'line_ack 之后该消息必须仍在 messages 表里（不得被删）')
    assert.equal(after.row.state, 'acked', 'line_ack 必须把 state 改成 acked')
    assert.equal(Number.isFinite(Number(after.row.acked_at)), true, 'acked_at 必须落值')

    // 重复 ack：幂等、且依然不删行
    const again = await call(harness, 'line_ack', { messageId: ids.unacked }, 'worker')
    const afterTwice = dbView(harness.dbPath, ids.unacked)
    assert.equal(again.alreadyAcked, true, '重复 ack 应返回 alreadyAcked:true')
    assert.equal(afterTwice.total, before.total, '重复 ack 也不得删行')
    assert.equal(afterTwice.row.state, 'acked', '重复 ack 后仍是 acked')
  } finally {
    await harness.close()
  }
})

test('(iii) line_redeliver 只对 failed/expired 生效；queued 必须报 LINE_DELIVERY_STATE', async () => {
  const { harness, ids } = await boot()
  try {
    // 负向：queued 不许重投，错误码必须精确到具体值（不只断言「抛错」）
    const queuedAttempt = await rejected(call(harness, 'line_redeliver', { messageId: ids.queued }))
    assert.equal(queuedAttempt.error === null, false,
      'queued 重投必须被拒，实际成功返回 ' + JSON.stringify(queuedAttempt.value))
    assert.equal(queuedAttempt.error.code, 'LINE_DELIVERY_STATE',
      'queued 重投必须报 LINE_DELIVERY_STATE，实际 ' + String(queuedAttempt.error.code) + '：' + String(queuedAttempt.error.message))
    assert.match(String(queuedAttempt.error.message), /queued/, '错误信息应点明当前状态 queued')
    assert.equal(dbView(harness.dbPath, ids.queued).row.state, 'queued', '被拒之后 queued 那条必须原地不动')

    // 负向：pending_approval 同样不在 failed/expired 之内
    const pendingAttempt = await rejected(call(harness, 'line_redeliver', { messageId: ids.pending }))
    assert.equal(pendingAttempt.error === null, false,
      'pending_approval 重投必须被拒，实际成功返回 ' + JSON.stringify(pendingAttempt.value))
    assert.equal(pendingAttempt.error.code, 'LINE_DELIVERY_STATE',
      'pending_approval 重投必须报 LINE_DELIVERY_STATE，实际 ' + String(pendingAttempt.error.code))
    assert.equal(dbView(harness.dbPath, ids.pending).row.state, 'pending_approval', '被拒之后待审批那条必须原地不动')

    // 正向：failed / expired 可以重投 -> queued，attempts 归零，事件留痕
    const fromFailed = await call(harness, 'line_redeliver', { messageId: ids.failed })
    assert.equal(fromFailed.redelivered, true)
    assert.equal(fromFailed.state, 'queued', 'failed 重投后必须回到 queued')
    assert.equal(fromFailed.attempts, 0, 'resetAttempts 默认 true => attempts 归零')

    const fromExpired = await call(harness, 'line_redeliver', { messageId: ids.expired })
    assert.equal(fromExpired.redelivered, true)
    assert.equal(fromExpired.state, 'queued', 'expired 重投后必须回到 queued')

    const store = new LineStore(harness.dbPath)
    try {
      const states = store.eventsForMessage(ids.failed).map(event => event.state)
      assert.deepEqual(states, ['queued', 'claimed', 'failed', 'redelivered'], '事件流必须留下 redelivered')
      assert.equal(store.db.prepare('SELECT state FROM messages WHERE id = ?').get(ids.queued).state, 'queued',
        '被拒的 queued 那条在表里也必须是 queued')
    } finally {
      store.close()
    }
  } finally {
    await harness.close()
  }
})

test('(iv) line_manager_ack 非 manager 身份被拒（LINE_CREATE_FORBIDDEN）', async () => {
  const { harness, ids } = await boot({ allowCreate: true })
  try {
    const workerAttempt = await rejected(call(harness, 'line_manager_ack', { messageId: ids.pending, decision: 'approve' }, 'worker'))
    assert.equal(workerAttempt.error === null, false,
      '非 manager 调用 line_manager_ack 必须被拒，实际成功返回 ' + JSON.stringify(workerAttempt.value))
    assert.equal(workerAttempt.error.code, 'LINE_CREATE_FORBIDDEN',
      '非 manager 调用 line_manager_ack 必须报 LINE_CREATE_FORBIDDEN，实际 ' + String(workerAttempt.error.code) + '：' + String(workerAttempt.error.message))
    assert.equal(dbView(harness.dbPath, ids.pending).row.state, 'pending_approval', '被拒之后待审批消息不得被改动')

    // 同一条消息、同一参数换成 manager 调用必须成功：证明确实是「身份」被拒，不是消息不存在/状态不对
    const approved = await call(harness, 'line_manager_ack', { messageId: ids.pending, decision: 'approve' })
    assert.equal(approved.approved, true, 'manager 审批必须放行')
    assert.equal(approved.state, 'queued', 'approve 后 state 必须是 queued')
    assert.equal(dbView(harness.dbPath, ids.pending).row.state, 'queued', 'approve 后表内状态也必须是 queued')
  } finally {
    await harness.close()
  }
})

// ---------------------------------------------------------------------------
// 反向：正常模式下用元判据自动跑两条变异副本，断言 rc!=0 且含 '# fail [1-9]'。
// 子进程 env 必须 delete NODE_TEST_CONTEXT，否则 node:test 会把用例跳过（W6 已踩过）。
// ---------------------------------------------------------------------------
if (reverseMode === '') {
  for (const key of ['1', '2']) {
    test('W8 反向 ' + REVERSE_MUTATIONS[key].name + ' 后判据必须红', () => {
      const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
      const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 240_000,
        env: { ...baseEnv, DSH_INBOX_ACK_REVERSE: key },
      })
      const output = String(result.stdout ?? '') + String(result.stderr ?? '')
      assert.notEqual(result.status, 0, REVERSE_MUTATIONS[key].name + ' 竟然全绿 —— 判据对它不敏感，作废重写\n' + output)
      assert.match(output, /# fail [1-9]/, REVERSE_MUTATIONS[key].name + ' 应至少有一条断言失败\n' + output)
    })
  }
}
