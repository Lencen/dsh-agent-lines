import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { registerClaimTool } from '../lib/tools.js'

function harness({ allowClaim = true, roots = [], lineDefs = new Map() } = {}) {
  let registered
  const ctx = {
    tools: { register: (tool) => { registered = tool; return () => {} } },
    agents: { roots: () => roots },
  }
  const rebinds = []
  const rebindManager = async (agent) => {
    rebinds.push(agent.session.id)
    return { label: 'manager', sessionId: agent.session.id, oldSessionId: 'session-old', retiredTitleTagged: true, retiredTitleTag: '【退役261112】' }
  }
  registerClaimTool(ctx, { config: { allowClaim, createFrom: 'manager' }, lineDefs, rebindManager })
  return { tool: registered, rebinds }
}

const agent = { session: { id: 'session-new' } }

test('claim tool binds an unbound root and requires confirm', async () => {
  const h = harness({ roots: [agent] })
  await assert.rejects(() => h.tool.execute({ confirm: 'yes' }, { agent }), /bind-manager/)
  const result = await h.tool.execute({ confirm: 'bind-manager' }, { agent })
  assert.deepEqual(result, { line: 'manager', sessionId: 'session-new', claimed: true, already: false, oldSessionId: 'session-old', retiredTitleTagged: true, retiredTitleTag: '【退役261112】' })
  assert.deepEqual(h.rebinds, ['session-new'])
})

test('claim tool rejects non-root and worker-bound sessions', async () => {
  const h = harness({ roots: [] })
  await assert.rejects(() => h.tool.execute({ confirm: 'bind-manager' }, { agent }), /root/)
  const defs = new Map([['session-new', { label: 'worker', sessionId: 'session-new' }]])
  const w = harness({ roots: [agent], lineDefs: defs })
  await assert.rejects(() => w.tool.execute({ confirm: 'bind-manager' }, { agent }), /already bound/)
})

test('claim tool is a no-op for the current manager', async () => {
  const defs = new Map([['session-new', { label: 'manager', sessionId: 'session-new' }]])
  const h = harness({ roots: [agent], lineDefs: defs })
  const result = await h.tool.execute({ confirm: 'bind-manager' }, { agent })
  assert.equal(result.already, true)
  assert.equal(result.claimed, false)
  assert.equal(result.oldSessionId, null)
  assert.equal(result.retiredTitleTagged, false)
  assert.deepEqual(h.rebinds, [])
})

// ============================================================================
// W3 租约与 claim 互斥（J-C1 / J-C3）
//
// 正向：node --test test/claim-tool.test.js test/crash-injection.test.js
// 反向（标 MUST-RED 的两条由本文件末尾的元判据自测：子进程 rc!=0 且输出含 '# fail [1-9]'）：
//   DSH_CLAIM_MUTEX_REVERSE=1  node --test test/claim-tool.test.js
//     R-W3-1 删掉 lib/store.js:449-453 的租约前置检查（不查租约也能 claim）—— MUST-RED
//   DSH_CLAIM_MUTEX_REVERSE=21 node --test test/claim-tool.test.js
//     R-W3-2b 去掉 claim SELECT 的 state='queued'（真正可观测的「允许重复认领」）—— MUST-RED
//   DSH_CLAIM_MUTEX_REVERSE=2  node --test test/claim-tool.test.js
//     R-W3-2 只去掉 claim UPDATE 的 WHERE state='queued'—— PROBE：实测仍全绿。
//     原因：claim 的 SELECT 与 UPDATE 同处 #tx 的 BEGIN IMMEDIATE 写事务，二者之间不可能被
//     另一连接插入；该守卫是防御性冗余，在 BEGIN IMMEDIATE 下不可达。它绿恰恰说明事务串行化
//     已生效（不是判据只断言了返回值——表内 attempts/claimed_by/claimed 事件都断言了）。
//   DSH_CLAIM_MUTEX_REVERSE=3  node --test test/claim-tool.test.js
//     R-W3-3（补充探针）把 #tx 的 BEGIN IMMEDIATE 改成 BEGIN—— PROBE：红色不稳定
//     （实测同一命令一红一绿：deferred 事务只在 SELECT 与 COMMIT 之间被别的写事务插队时才
//      SQLITE_BUSY_SNAPSHOT），因此不作为判据，只在交付里登记。
//
// 口径：一律用真实 sqlite 文件（mkdtemp under tmpdir；LineStore.assertLocalPath 会拒绝
// FUSE/NFS），两个独立 LineStore 连接，不用假 store —— 否则等于没测到 BEGIN IMMEDIATE。
// 不新增列、不改 leases 表结构、不造 BEGIN IMMEDIATE/busy_timeout、不做自动重试。
// ============================================================================

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const AGENT = 'agent-w3'
const LINE = 'backend'
const INST = Object.freeze({ sender: 'inst-sender', holder: 'inst-holder', rival: 'inst-rival', race: 'inst-race' })
// 固定基准时刻：租约到期/接管/claim 的 now 全部显式传入，判据不依赖墙钟与 sleep。
const T0 = 1_700_000_000_000

const reverseMode = process.env.DSH_CLAIM_MUTEX_REVERSE || ''
const REVERSE_MUTATIONS = {
  1: {
    name: 'R-W3-1 删掉 lib/store.js:449-453 租约前置检查',
    from: [
      "      const lease = this.#stmt('SELECT * FROM leases WHERE line_id = ?').get(from)",
      '      if (lease === undefined || lease.instance_id !== instanceId || lease.expires_at <= now) {',
      "        throw new LineError('LINE_LEASE_LOST', `Lease for ${from} is not held by this process`, { line: from })",
      '      }',
    ].join('\n'),
    to: '      // R-W3-1 变异：租约前置检查被删掉（不查租约也能 claim）',
    expect: 'red',
  },
  21: {
    name: "R-W3-2b 去掉 claim SELECT 的 state='queued'（允许重复认领）",
    from: [
      "      const rows = this.#stmt(`SELECT * FROM messages",
      "        WHERE to_agent = ? AND to_line = ? AND state = 'queued' AND next_attempt_at <= ?",
      '          AND (expires_at IS NULL OR expires_at > ?)',
      "        ORDER BY created_at ASC LIMIT ?`).all(agentId, line, now, now, limit)",
    ].join('\n'),
    to: [
      '      const rows = this.#stmt(`SELECT * FROM messages',
      '        WHERE to_agent = ? AND to_line = ? AND next_attempt_at <= ?',
      '          AND (expires_at IS NULL OR expires_at > ?)',
      '        ORDER BY created_at ASC LIMIT ?`).all(agentId, line, now, now, limit)',
    ].join('\n'),
    expect: 'red',
  },
  2: {
    name: "R-W3-2 去掉 claim UPDATE 的 WHERE state='queued'",
    expect: 'probe',
    from: [
      "        this.#stmt(`UPDATE messages SET state = 'claimed', claimed_by = ?, claimed_at = ?, attempts = attempts + 1",
      "          WHERE id = ? AND state = 'queued'`).run(instanceId, now, row.id)",
    ].join('\n'),
    to: [
      "        this.#stmt(`UPDATE messages SET state = 'claimed', claimed_by = ?, claimed_at = ?, attempts = attempts + 1",
      '          WHERE id = ?`).run(instanceId, now, row.id)',
    ].join('\n'),
  },
  3: {
    name: 'R-W3-3（补充探针）BEGIN IMMEDIATE 改成 BEGIN',
    expect: 'probe',
    from: ['  #tx(fn) {', "    this.db.exec('BEGIN IMMEDIATE')"].join('\n'),
    to: ['  #tx(fn) {', "    this.db.exec('BEGIN')"].join('\n'),
  },
}

const tmpDirs = []
function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}
function makeTmp(prefix) {
  const dir = mkdtempSync(join(tmpBase(), prefix))
  tmpDirs.push(dir)
  return dir
}

let LineStore
let STORE_FILE = join(ROOT, 'lib', 'store.js')
if (reverseMode === '') {
  ;({ LineStore } = await import('../lib/store.js'))
} else {
  const mutation = REVERSE_MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_CLAIM_MUTEX_REVERSE=' + reverseMode)
  const mutatedRoot = makeTmp('dsh-claim-mutex-reverse-')
  cpSync(join(ROOT, 'lib'), join(mutatedRoot, 'lib'), { recursive: true })
  const file = join(mutatedRoot, 'lib', 'store.js')
  const source = readFileSync(file, 'utf8')
  const hits = source.split(mutation.from).length - 1
  assert.equal(hits, 1, '反向变异点（' + mutation.name + '）必须唯一命中，实际命中 ' + hits + ' 次')
  writeFileSync(file, source.replace(mutation.from, mutation.to))
  STORE_FILE = file
  ;({ LineStore } = await import(pathToFileURL(file).href))
}

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

function snapshotMessages(store) {
  return store.db.prepare('SELECT * FROM messages ORDER BY id').all().map(row => ({ ...row }))
}
function snapshotEvents(store) {
  return store.db.prepare('SELECT * FROM message_events ORDER BY seq').all().map(row => ({ ...row }))
}
function stateCounts(store) {
  const counts = {}
  for (const row of store.db.prepare('SELECT state, COUNT(*) AS n FROM messages GROUP BY state').all()) {
    counts[row.state] = Number(row.n)
  }
  return counts
}
function sumCounts(counts) {
  return Object.values(counts).reduce((sum, n) => sum + n, 0)
}
function totalMessages(store) {
  return Number(store.db.prepare('SELECT COUNT(*) AS n FROM messages').get().n)
}
function claimedEvents(store, messageId) {
  return store.eventsForMessage(messageId).filter(event => event.state === 'claimed')
}

/** 建 sender/目标线并投 N 条消息；目标线的租约给 holder 实例。 */
function seedStore(dbPath, { messages = 1, holder = INST.holder, ttlMs = 1000, now = T0 } = {}) {
  const store = new LineStore(dbPath)
  store.acquire({ agentId: AGENT, line: 'frontend', sessionId: 's-front', instanceId: INST.sender, ttlMs: 600000, now })
  store.acquire({ agentId: AGENT, line: LINE, sessionId: 's-' + holder, instanceId: holder, ttlMs, now })
  const ids = []
  for (let i = 0; i < messages; i++) {
    const sent = store.send({ agentId: AGENT, fromLine: 'frontend', to: LINE, text: 'w3-msg-' + i, now })
    ids.push(sent.id)
  }
  return { store, ids }
}

/** 把一次 claim 的「成功/失败」都收敛成可断言的结构（失败不吞：记 code/detail）。 */
async function attemptClaim(store, args) {
  try {
    const rows = store.claim(args)
    return { ok: true, instanceId: args.instanceId, rows }
  } catch (error) {
    return { ok: false, instanceId: args.instanceId, code: error?.code, detail: error?.detail, message: String(error?.message ?? error) }
  }
}

/**
 * 真并发：两个 worker_threads，各自开一个 LineStore 连接（同一 sqlite 文件），
 * 用共享 Int32Array 作发令闸，父线程 Atomics.notify 后同刻开跑。
 * 两个 worker 用同一个 instanceId（同一逻辑实例的两个连接），因此都能通过租约检查，
 * 抢的是 claim 本身 —— 这正是 BEGIN IMMEDIATE 串行化该防的竞争。
 */
function runClaimWorkers({ dbPath, workers = 2, limit = 1, maxClaims = 200, agentId = AGENT, line = LINE, instanceId = INST.race }) {
  const sab = new SharedArrayBuffer(4)
  const flag = new Int32Array(sab)
  const workerCode = [
    "const { parentPort, workerData } = require('node:worker_threads')",
    "const { pathToFileURL } = require('node:url')",
    ';(async () => {',
    '  const { LineStore } = await import(pathToFileURL(workerData.storeFile).href)',
    '  const flag = new Int32Array(workerData.sab)',
    '  Atomics.wait(flag, 0, 0, 15000)',
    '  const store = new LineStore(workerData.dbPath)',
    '  const got = []',
    '  try {',
    '    for (;;) {',
    '      if (got.length >= workerData.maxClaims) break',
    '      const rows = store.claim({ agentId: workerData.agentId, line: workerData.line, instanceId: workerData.instanceId, limit: workerData.limit })',
    '      if (rows.length === 0) break',
    "      for (const row of rows) got.push({ id: row.id, attempts: row.attempts, claimedBy: row.claimed_by, state: row.state })",
    '    }',
    '    parentPort.postMessage({ ok: true, got })',
    '  } catch (error) {',
    "    parentPort.postMessage({ ok: false, error: String((error && error.code) || error), got })",
    '  } finally {',
    '    store.close()',
    '  }',
    '})()',
  ].join('\n')
  const jobs = []
  for (let i = 0; i < workers; i++) {
    jobs.push(new Promise((resolve, reject) => {
      const worker = new Worker(workerCode, {
        eval: true,
        workerData: { dbPath, storeFile: STORE_FILE, sab, agentId, line, instanceId, limit, maxClaims },
      })
      const timer = setTimeout(() => reject(new Error('worker 超时未返回（claim 可能被锁死）')), 60000)
      worker.once('message', (message) => { clearTimeout(timer); resolve(message) })
      worker.once('error', (error) => { clearTimeout(timer); reject(error) })
      worker.once('exit', (code) => { if (code !== 0) { clearTimeout(timer); reject(new Error('worker rc=' + code)) } })
    }))
  }
  Atomics.store(flag, 0, 1)
  Atomics.notify(flag, 0, workers)
  return Promise.all(jobs)
}

test('W3(i) 两实例并发 claim 同一条消息：只有租约持有者取到且只取一次', async () => {
  const dbPath = join(makeTmp('dsh-claim-two-instances-'), 'lines.db')
  const holder = new LineStore(dbPath)
  const rival = new LineStore(dbPath)
  try {
    holder.acquire({ agentId: AGENT, line: 'frontend', sessionId: 's-front', instanceId: INST.sender, ttlMs: 600000, now: T0 })
    holder.acquire({ agentId: AGENT, line: LINE, sessionId: 's-holder', instanceId: INST.holder, ttlMs: 1000, now: T0 })
    const ids = []
    for (let i = 0; i < 6; i++) ids.push(holder.send({ agentId: AGENT, fromLine: 'frontend', to: LINE, text: 'w3-two-' + i, now: T0 }).id)
    const t1 = T0 + 2000
    // 租约到期后 rival 接管：此刻 holder 是「过期前任」，仍自认为持有者
    rival.acquire({ agentId: AGENT, line: LINE, sessionId: 's-rival', instanceId: INST.rival, ttlMs: 600000, now: t1 })
    const before = snapshotMessages(holder)
    assert.equal(before.length, ids.length)

    // 同一 tick 内把两个连接各自的一次 claim 都排进微任务队列（Promise.all 交错取结果）
    const [fromHolder, fromRival] = await Promise.all([
      attemptClaim(holder, { agentId: AGENT, line: LINE, instanceId: INST.holder, now: t1 }),
      attemptClaim(rival, { agentId: AGENT, line: LINE, instanceId: INST.rival, now: t1 }),
    ])
    const attempts = [fromHolder, fromRival]
    const winners = attempts.filter(item => item.ok)

    assert.equal(winners.length, 1, '同一 (agentId,line) 只允许一个实例 claim 成功，实际成功 ' + winners.length + ' 个：' + JSON.stringify(attempts.map(a => ({ instanceId: a.instanceId, ok: a.ok, code: a.code }))))
    const loser = attempts.find(item => !item.ok)
    assert.equal(loser.code, 'LINE_LEASE_LOST', '未持租约的实例必须抛 LINE_LEASE_LOST，而不是静默返回空数组')
    const winner = winners[0]
    assert.equal(winner.instanceId, INST.rival, '赢家必须是当前租约持有者 inst-rival')

    // 返回值侧：两个实例的 claim 结果合起来，该消息只出现一次
    const union = attempts.flatMap(item => item.rows ?? []).map(row => row.id)
    assert.equal(union.length, ids.length, '两个实例返回值合起来的消息总数必须等于消息数')
    assert.equal(new Set(union).size, ids.length, '同一条消息不得在两个实例的返回值里各出现一次')
    assert.deepEqual(union.slice().sort(), ids.slice().sort())

    // 表内行侧（不能只断言返回值）：claimed_by 唯一、state 只迁移一次、attempts 只加一次
    const rows = rival.messagesForLine({ agentId: AGENT, line: LINE, limit: 1000 })
    assert.equal(rows.length, ids.length)
    assert.deepEqual([...new Set(rows.map(row => row.claimed_by))], [INST.rival], '表内 claimed_by 必须唯一且等于赢家实例')
    for (const row of rows) {
      assert.equal(row.state, 'claimed', '表内 state 必须且只能迁移到 claimed：' + row.id)
      assert.equal(Number(row.attempts), 1, 'attempts 必须只加一次（重复认领会 >1）：' + row.id)
      assert.equal(Number(row.claimed_at), t1, 'claimed_at 必须等于本次 claim 的 now：' + row.id)
      const events = claimedEvents(rival, row.id)
      assert.equal(events.length, 1, 'messages 只允许一条 claimed 事件（state 只迁移一次）：' + row.id)
      assert.equal(events[0].actor, INST.rival)
    }
    assert.deepEqual(snapshotMessages(rival).map(row => row.id).sort(), before.map(row => row.id).sort(), 'claim 不增删 messages 行')
  } finally {
    holder.close()
    rival.close()
  }
})

test('W3(i-b) 同一实例两连接真并发 claim 40 条：每条只被取一次、attempts 全为 1', { timeout: 120000 }, async (t) => {
  const dbPath = join(makeTmp('dsh-claim-race-'), 'lines.db')
  // worker 里 claim 用真实 Date.now()，租约必须按真实时刻签发
  const { store, ids } = seedStore(dbPath, { messages: 40, holder: INST.race, ttlMs: 600000, now: Date.now() })
  try {
    const before = snapshotMessages(store)
    const results = await runClaimWorkers({ dbPath, workers: 2, limit: 1 })
    for (const result of results) {
      assert.equal(result.ok, true, 'worker 的 claim 不得报错（含 SQLITE_BUSY）：' + (result.error ?? ''))
      assert.ok(Array.isArray(result.got), 'worker 必须返回 claim 结果')
    }
    const got = results.flatMap(result => result.got)
    t.diagnostic('两个连接分别取到 ' + results.map(result => result.got.length).join(' / ') + ' 条（合计 ' + got.length + '）')

    assert.equal(got.length, ids.length, '两个连接取到的消息总数必须等于消息数（不丢不重）')
    assert.equal(new Set(got.map(item => item.id)).size, ids.length, '同一条消息不得被两个连接各取一次')
    assert.deepEqual(got.map(item => item.id).sort(), ids.slice().sort())
    for (const item of got) {
      assert.equal(item.state, 'claimed')
      assert.equal(item.claimedBy, INST.race)
      assert.equal(Number(item.attempts), 1, '返回值 attempts 必须为 1：' + item.id)
    }

    // 表内行侧：40 行各 attempts=1、claimed_by 唯一、claimed 事件恰好一条
    const rows = store.messagesForLine({ agentId: AGENT, line: LINE, limit: 1000 })
    assert.equal(rows.length, before.length)
    assert.deepEqual([...new Set(rows.map(row => row.claimed_by))], [INST.race])
    for (const row of rows) {
      assert.equal(row.state, 'claimed')
      assert.equal(Number(row.attempts), 1, '并发下 attempts 必须仍为 1（重复认领会 >1）：' + row.id)
      assert.equal(claimedEvents(store, row.id).length, 1, '并发下每条消息只允许一条 claimed 事件：' + row.id)
    }
  } finally {
    store.close()
  }
})

test('W3(ii) 并发 claim 前后 messages 行数与状态计数守恒（不丢不重）', { timeout: 120000 }, async () => {
  const dbPath = join(makeTmp('dsh-claim-conserve-'), 'lines.db')
  const { store, ids } = seedStore(dbPath, { messages: 25, holder: INST.race, ttlMs: 600000, now: Date.now() })
  try {
    const beforeRows = snapshotMessages(store)
    const beforeCounts = stateCounts(store)
    assert.equal(beforeRows.length, ids.length)
    assert.deepEqual(beforeCounts, { queued: ids.length }, '并发前必须全部 queued')
    assert.equal(sumCounts(beforeCounts), ids.length)

    const results = await runClaimWorkers({ dbPath, workers: 2, limit: 1 })
    for (const result of results) assert.equal(result.ok, true, 'worker 的 claim 不得报错：' + (result.error ?? ''))

    const afterRows = snapshotMessages(store)
    const afterCounts = stateCounts(store)
    assert.equal(afterRows.length, beforeRows.length, '并发前后 messages 行数必须一致（不丢不重）')
    assert.equal(totalMessages(store), ids.length, '全表 messages 行数必须守恒')
    assert.deepEqual(afterRows.map(row => row.id).sort(), beforeRows.map(row => row.id).sort(), '消息 id 集合不得变化')
    assert.deepEqual(afterCounts, { claimed: ids.length }, '并发后必须全部且只迁移到 claimed')
    assert.equal(sumCounts(afterCounts), sumCounts(beforeCounts), 'queued+claimed+delivered+failed+expired 等状态计数合计必须守恒')
    for (const row of afterRows) {
      assert.deepEqual(store.eventsForMessage(row.id).map(event => event.state), ['queued', 'claimed'], 'state 只允许迁移一次（queued -> claimed）：' + row.id)
    }
  } finally {
    store.close()
  }
})

test('W3(iii) 租约被抢/丢失后 claim 抛 LINE_LEASE_LOST 且 messages 行逐列零变化', async () => {
  const dbPath = join(makeTmp('dsh-claim-failpath-'), 'lines.db')
  const holder = new LineStore(dbPath)
  const rival = new LineStore(dbPath)
  try {
    holder.acquire({ agentId: AGENT, line: 'frontend', sessionId: 's-front', instanceId: INST.sender, ttlMs: 600000, now: T0 })
    holder.acquire({ agentId: AGENT, line: LINE, sessionId: 's-holder', instanceId: INST.holder, ttlMs: 1000, now: T0 })
    for (let i = 0; i < 3; i++) holder.send({ agentId: AGENT, fromLine: 'frontend', to: LINE, text: 'w3-fail-' + i, now: T0 })

    const t1 = T0 + 2000
    rival.acquire({ agentId: AGENT, line: LINE, sessionId: 's-rival', instanceId: INST.rival, ttlMs: 600000, now: t1 })

    // 快照：messages 全列 + message_events 全表（后者用来证明「连事件都没写」）
    const messagesBefore = snapshotMessages(holder)
    const eventsBefore = snapshotEvents(holder)
    assert.equal(messagesBefore.length, 3)
    for (const row of messagesBefore) {
      assert.equal(row.state, 'queued')
      assert.equal(row.claimed_by, null)
      assert.equal(row.claimed_at, null)
      assert.equal(Number(row.attempts), 0)
    }

    // 失败路径 1：租约被 rival 抢走，holder 仍拿旧 instanceId 来 claim
    const stolen = await attemptClaim(holder, { agentId: AGENT, line: LINE, instanceId: INST.holder, now: t1 })
    assert.equal(stolen.ok, false, '租约被抢后 holder 的 claim 必须失败')
    assert.equal(stolen.code, 'LINE_LEASE_LOST')
    assert.equal(stolen.detail?.line, AGENT + '#' + LINE)
    assert.deepEqual(snapshotMessages(holder), messagesBefore, '失败路径不得改 messages 任何一列（state/claimed_by/attempts/claimed_at…）')
    assert.deepEqual(snapshotEvents(holder), eventsBefore, '失败路径不得写 message_events（连 claimed 事件都不许有）')

    // 失败路径 2：租约被释放（无 lease 行），原持有者 claim 同样零变化
    rival.release({ agentId: AGENT, line: LINE, instanceId: INST.rival, now: t1 + 1000 })
    const messagesBefore2 = snapshotMessages(holder)
    const eventsBefore2 = snapshotEvents(holder)
    const noLease = await attemptClaim(holder, { agentId: AGENT, line: LINE, instanceId: INST.holder, now: t1 + 1000 })
    assert.equal(noLease.ok, false, '无租约时 claim 必须失败')
    assert.equal(noLease.code, 'LINE_LEASE_LOST')
    assert.deepEqual(snapshotMessages(holder), messagesBefore2, '无租约失败路径不得改 messages 任何一列')
    assert.deepEqual(snapshotEvents(holder), eventsBefore2, '无租约失败路径不得写 message_events')
    for (const row of snapshotMessages(holder)) {
      assert.equal(row.state, 'queued')
      assert.equal(row.claimed_by, null)
      assert.equal(row.claimed_at, null)
      assert.equal(Number(row.attempts), 0)
    }
  } finally {
    holder.close()
    rival.close()
  }
})

// 元判据：正常模式下逐条跑「副本 + 变异」，要求子进程 rc!=0 且至少一条断言失败。
// 反向模式下不递归（同 health.test.js 的写法）。
if (reverseMode === '') {
  for (const key of Object.keys(REVERSE_MUTATIONS).filter(key => REVERSE_MUTATIONS[key].expect === 'red')) {
    test('W3 反向 ' + REVERSE_MUTATIONS[key].name + ' 后判据必须红', { timeout: 300000 }, () => {
      const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
      const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 300000,
        env: { ...baseEnv, DSH_CLAIM_MUTEX_REVERSE: key },
      })
      const output = String(result.stdout ?? '') + String(result.stderr ?? '')
      assert.notEqual(result.status, 0, REVERSE_MUTATIONS[key].name + ' 竟然全绿 —— 判据对它不敏感，作废重写\n' + output)
      assert.match(output, /# fail [1-9]/, REVERSE_MUTATIONS[key].name + ' 应至少有一条断言失败\n' + output)
    })
  }
}
