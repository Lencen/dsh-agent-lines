import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { LineStore } from '../lib/store.js'
import { dedupeDigest } from '../lib/protocol.js'
import { registerToolsForAgent } from '../lib/tools.js'
import { raceConcurrentSends } from './helpers/send-race.js'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function storeHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-dedupe-'))
  const store = new LineStore(join(dir, 'lines.db'))
  store.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 60000 })
  store.acquire({ agentId: 'agent-demo', line: 'worker', sessionId: 's-w', instanceId: 'i-w', ttlMs: 60000 })
  return { dir, store, cleanup() { store.close(); rmSync(dir, { recursive: true, force: true }) } }
}

function send(store, now, extra = {}) {
  return store.send({
    agentId: 'agent-demo', fromLine: 'manager', to: 'worker', text: 'same task',
    dedupeDigest: dedupeDigest({ from: 'agent-demo#manager', to: 'agent-demo#worker', text: 'same task' }),
    dedupeWindowMs: 5000, now, ...extra,
  })
}

test('sliding dedupe collapses sends across the old bucket boundary', () => {
  const h = storeHarness()
  try {
    const first = send(h.store, 4999)
    const second = send(h.store, 5001)
    assert.equal(second.id, first.id)
    assert.equal(second.deduplicated, true)
    assert.equal(h.store.messagesForLine({ agentId: 'agent-demo', line: 'worker', limit: 10 }).length, 1)
  } finally { h.cleanup() }
})

test('sliding dedupe allows a send outside the window', () => {
  const h = storeHarness()
  try {
    const first = send(h.store, 1000)
    const second = send(h.store, 6001)
    assert.notEqual(second.id, first.id)
    assert.equal(second.deduplicated, false)
    assert.equal(h.store.messagesForLine({ agentId: 'agent-demo', line: 'worker', limit: 10 }).length, 2)
  } finally { h.cleanup() }
})

test('explicit idempotencyKey remains exact-once', () => {
  const h = storeHarness()
  try {
    const first = h.store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'worker', text: 'k', idempotencyKey: 'fixed-1' })
    const second = h.store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'worker', text: 'k', idempotencyKey: 'fixed-1' })
    assert.equal(second.id, first.id)
    assert.equal(second.deduplicated, true)
  } finally { h.cleanup() }
})

// ---------------------------------------------------------------------------
// W7 / 判据 (iv) 扩充：同一 idempotencyKey 的并发去重（真并发，不是顺序调用）
//
// 顺序调用本来就能命中 SELECT-then-INSERT 的去重分支；真正需要钉住的是「两个连接同时看到空表」。
// 这里用两个子进程各开一条 sqlite 连接，父进程用第三方写锁屏障让两者的 INSERT 同时排队
// （见 test/helpers/send-race.js），因此：
//   - 有 messages.idempotency_key 的 UNIQUE 约束（正常模式）=> 只有 1 行落地；
//   - 去掉 UNIQUE（R-W7-2 的变异）=> 两行落地，本判据必红。
// ---------------------------------------------------------------------------
const RACE_STORE_CHILD = [
  "const { writeFileSync } = await import('node:fs')",
  "const { LineStore } = await import(process.env.STORE_URL)",
  "const store = new LineStore(process.env.RACE_DB)",
  "process.stdout.write('READY\\n')",
  "process.stdin.setEncoding('utf8')",
  "process.stdin.once('data', () => {",
  "  try {",
  "    const row = store.send({ agentId: process.env.RACE_AGENT, fromLine: 'manager', to: 'worker', text: process.env.RACE_TEXT, idempotencyKey: process.env.RACE_KEY })",
  "    writeFileSync(process.env.RACE_OUT, JSON.stringify({ ok: true, id: row.id, deduplicated: row.deduplicated === true }))",
  "  } catch (error) {",
  "    writeFileSync(process.env.RACE_OUT, JSON.stringify({ ok: false, code: String((error && error.code) || error), message: String((error && error.message) || error) }))",
  "  }",
  "  store.close()",
  "  process.exit(0)",
  "})",
  "process.stdin.resume()",
].join('\n')

test('两个进程同刻用同一 idempotencyKey 发送：表内只有 1 行（真并发）', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-dedupe-race-'))
  try {
    const dbPath = join(dir, 'lines.db')
    const seed = new LineStore(dbPath)
    try {
      seed.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 600000 })
      seed.acquire({ agentId: 'agent-demo', line: 'worker', sessionId: 's-w', instanceId: 'i-w', ttlMs: 600000 })
    } finally { seed.close() }

    const results = await raceConcurrentSends({
      dir,
      dbPath,
      count: 2,
      childCode: RACE_STORE_CHILD,
      env: {
        STORE_URL: pathToFileURL(join(ROOT, 'lib', 'store.js')).href,
        RACE_AGENT: 'agent-demo',
        RACE_TEXT: 'race same key',
        RACE_KEY: 'race-fixed-1',
      },
    })

    for (const result of results) {
      assert.notEqual(result.ok, 'NO_MARKER', 'race 子进程 ' + result.index + ' 未写结果：' + String(result.stderr ?? ''))
      if (result.ok === false) {
        const message = String(result.message ?? '')
        assert.ok(result.code === 'ERR_SQLITE_ERROR' || result.code === 'SQLITE_CONSTRAINT' || /constraint/i.test(message),
          '并发第二次只允许 deduplicated 或可识别的唯一约束错误，实际：' + JSON.stringify(result))
      }
    }
    const successes = results.filter((result) => result.ok === true)
    assert.ok(successes.length >= 1, '至少一个并发发送必须成功：' + JSON.stringify(results))
    assert.equal(new Set(successes.map((result) => result.id)).size, 1, '并发成功发送必须指向同一行：' + JSON.stringify(successes))

    const store = new LineStore(dbPath)
    try {
      const rows = store.db.prepare('SELECT id, state FROM messages WHERE idempotency_key = ?').all('caller:race-fixed-1')
      assert.equal(rows.length, 1, '同 idempotencyKey 并发后表内必须只有 1 行，实际 ' + rows.length + ' 行：' + JSON.stringify(results))
      assert.equal(rows[0].state, 'queued')
      for (const result of successes) assert.equal(result.id, rows[0].id)
    } finally { store.close() }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('line_send 显式 idempotencyKey 经工具层重复发送仍只落 1 行', async () => {
  const h = toolHarness()
  try {
    const send = h.registered.get('line_send')
    const first = await send.execute({ to: 'worker', text: 'keyed task', idempotencyKey: 'w7-key-1' }, h.exec('manager'))
    const second = await send.execute({ to: 'worker', text: 'keyed task', idempotencyKey: 'w7-key-1' }, h.exec('manager'))
    assert.equal(second.id, first.id, '同 key 的第二次必须返回同一行')
    assert.equal(second.deduplicated, true)
    const rows = h.store.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE idempotency_key = ?').get('caller:w7-key-1')
    assert.equal(Number(rows.n), 1, '同 key 两次经工具层发送后表内必须只有 1 行')
  } finally { h.cleanup() }
})

function toolHarness({ allowSelfSend = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-dedupe-tool-'))
  const store = new LineStore(join(dir, 'lines.db'))
  const config = {
    agentId: 'agent-demo', createFrom: 'manager', allowCreate: false,
    dedupeWindowMs: 5000, maxReplyDepth: 8, allowSelfSend, bootstrapOnCreate: false,
    maxMessageBytes: 65536, ackTimeoutMs: 60000, lines: [],
  }
  const lineDefs = new Map()
  const defs = {}
  const registered = new Map()
  for (const label of ['manager', 'worker']) {
    const sessionId = 'session-' + label
    store.acquire({ agentId: 'agent-demo', line: label, sessionId, instanceId: 'i-' + label, ttlMs: 60000 })
    const def = { label, agentId: 'agent-demo', sessionId, lineId: 'agent-demo#' + label }
    lineDefs.set(sessionId, def)
    defs[label] = def
  }
  const ctx = { tools: { register: (tool) => { registered.set(tool.name, tool); return () => {} } }, agents: { get: () => undefined }, agentTeams: { listTasks: () => [], listMembers: () => [] } }
  registerToolsForAgent({ ctx, session: { id: defs.manager.sessionId } }, defs.manager, {
    config, store, lineDefs, createLine: async () => ({}), moveLineWorkspace: async () => ({}),
    retireLine: async () => ({}), rebindLine: async () => ({}), renameLine: async () => ({}),
  })
  const exec = (label) => ({ agent: { session: { id: defs[label].sessionId } } })
  return { store, registered, exec, cleanup() { store.close(); rmSync(dir, { recursive: true, force: true }) } }
}

test('line_send dedupes by default and forceDistinct bypasses it', async () => {
  const h = toolHarness()
  try {
    const send = h.registered.get('line_send')
    const a = await send.execute({ to: 'worker', text: 'same tool task' }, h.exec('manager'))
    const b = await send.execute({ to: 'worker', text: 'same tool task' }, h.exec('manager'))
    assert.equal(b.id, a.id)
    assert.equal(b.deduplicated, true)
    const c = await send.execute({ to: 'worker', text: 'same tool task', forceDistinct: true }, h.exec('manager'))
    const d = await send.execute({ to: 'worker', text: 'same tool task', forceDistinct: true }, h.exec('manager'))
    assert.equal(c.deduplicated, false)
    assert.equal(d.deduplicated, false)
    assert.notEqual(c.id, d.id)
  } finally { h.cleanup() }
})

test('line_send rejects self-send when allowSelfSend is false', async () => {
  const h = toolHarness({ allowSelfSend: false })
  try {
    await assert.rejects(() => h.registered.get('line_send').execute({ to: 'manager', text: 'self' }, h.exec('manager')), /Self-send/) 
  } finally { h.cleanup() }
})

test('CLI send uses the same sliding window', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-dedupe-cli-'))
  try {
    const db = join(dir, 'lines.db')
    const store = new LineStore(db)
    store.acquire({ agentId: 'agent-deepseek', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 60000 })
    store.acquire({ agentId: 'agent-deepseek', line: 'worker', sessionId: 's-w', instanceId: 'i-w', ttlMs: 60000 })
    store.close()
    const args = ['bin/dsh-agent-lines.js', '--db', db, '--json', 'send', '--from', 'manager', '--to', 'worker', '--text', 'cli same']
    // 判据硬化：两次 CLI 冷启动串行（实测 1.6-2.0s/次）会挤爆默认 5000ms 窗口；本用例只测「同窗口去重」，
    // 故显式把窗口拉到 60s（只影响本用例，不改 bin 默认值）。
    const cliEnv = { ...process.env, DSH_AGENT_LINES_DEDUPE_WINDOW_MS: '60000' }
    const first = JSON.parse(execFileSync(process.execPath, args, { cwd: process.cwd(), encoding: 'utf8', env: cliEnv }))
    const second = JSON.parse(execFileSync(process.execPath, args, { cwd: process.cwd(), encoding: 'utf8', env: cliEnv }))
    assert.equal(first.deduplicated, false)
    assert.equal(second.deduplicated, true)
    assert.equal(second.id, first.id)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('CLI task send shares the tool digest and dedupes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-dedupe-cli-task-'))
  try {
    const db = join(dir, 'lines.db')
    const setup = new LineStore(db)
    setup.acquire({ agentId: 'agent-deepseek', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 60000 })
    setup.acquire({ agentId: 'agent-deepseek', line: 'worker', sessionId: 's-w', instanceId: 'i-w', ttlMs: 60000 })
    setup.close()
    const args = ['bin/dsh-agent-lines.js', '--db', db, '--json', 'send', '--from', 'manager', '--to', 'worker', '--text', 'task same', '--kind', 'task', '--task-ref', 'T-1']
    const first = JSON.parse(execFileSync(process.execPath, args, { cwd: process.cwd(), encoding: 'utf8' }))
    assert.equal(first.kind, 'task')
    assert.equal(first.deduplicated, false)
    const store = new LineStore(db)
    const digest = dedupeDigest({ from: 'agent-deepseek#manager', to: 'agent-deepseek#worker', text: 'task same', replyTo: undefined, kind: 'task', ccManager: true, taskRef: 'T-1' })
    const second = store.send({ agentId: 'agent-deepseek', fromLine: 'manager', to: 'worker', text: 'task same', kind: 'task', ccManager: true, taskRef: 'T-1', dedupeDigest: digest, dedupeWindowMs: 5000 })
    assert.equal(second.deduplicated, true)
    assert.equal(second.id, first.id)
    store.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('schema v14 库重开升到当前版本并回填 dedupe_digest（v15 判据，B2 后目标=16）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-dedupe-backfill-'))
  try {
    const db = join(dir, 'lines.db')
    const setup = new LineStore(db)
    setup.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 60000 })
    setup.acquire({ agentId: 'agent-demo', line: 'worker', sessionId: 's-w', instanceId: 'i-w', ttlMs: 60000 })
    const digest = dedupeDigest({ from: 'agent-demo#manager', to: 'agent-demo#worker', text: 'legacy' })
    const row = setup.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'worker', text: 'legacy', dedupeDigest: digest, dedupeWindowMs: 5000 })
    setup.db.prepare('UPDATE messages SET idempotency_key = ?, dedupe_digest = NULL WHERE id = ?').run('window:123:' + digest, row.id)
    setup.db.exec('PRAGMA user_version = 14')
    setup.close()
    const reopened = new LineStore(db)
    assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version, 16)  // B2 G12（D1013）：v14 库重开升到当前 SCHEMA_VERSION=16（prio 列 additive 同事务；dedupe 回填不变）
    assert.equal(reopened.db.prepare('SELECT dedupe_digest FROM messages WHERE id = ?').get(row.id).dedupe_digest, digest)
    const plan = reopened.db.prepare('EXPLAIN QUERY PLAN SELECT * FROM messages WHERE dedupe_digest = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1').all(digest, 0).map(r => r.detail).join(' ')
    assert.match(plan, /USING INDEX messages_dedupe/)
    reopened.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
