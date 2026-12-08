/**
 * w22（0.16.0 C）：/api/status 只读状态 API。
 *
 * 正向：node --test test/w22-api-status.test.js
 *   J-API-a GET 200 + schema 必填字段齐；?line= 单线；未知线 404；非 GET 405；
 *   J-API-b live/materialized/activity 恒 {value:null, reason}，unavailable[] 覆盖；
 *   J-API-c DB 面与 line_status 同值（同一夹具下 lifecycle/generation/sessionId/previousSessionIds）；
 *   J-API-d 只读实证：请求前后 DB mtime+行数不变，且请求期间不产生任何新文件。
 * 反向：DSH_API_STATUS_REVERSE=1|2|3
 *   1 = live 面返回伪值 false ⇒ J-API-b 必红；
 *   2 = 请求路径写库（touch lines.db）⇒ J-API-d 必红；
 *   3 = 非 GET 放行 ⇒ J-API-a 必红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { request } from 'node:http'
import { LineStore } from '../lib/store.js'
import { startBoardServer } from '../lib/board-server.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const reverseMode = process.env.DSH_API_STATUS_REVERSE || ''
const tmpDirs = []
function tmpDir() { const d = mkdtempSync(join(process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir(), 'w22-')); tmpDirs.push(d); return d }
test.after(() => { for (const d of tmpDirs) { try { rmSync(d, { recursive: true, force: true }) } catch {} } })

function seedDb(dir) {
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  store.acquire({ agentId: 'ag', line: 'writer', sessionId: 'sess-a', instanceId: 'inst', ttlMs: 600_000 })
  store.rebind({ agentId: 'ag', line: 'writer', sessionId: 'sess-b', migrate: 'none', now: 1000 })
  store.rebind({ agentId: 'ag', line: 'writer', sessionId: 'sess-c', migrate: 'none', now: 2000 })
  store.acquire({ agentId: 'ag', line: 'writer', sessionId: 'sess-c', instanceId: 'inst', ttlMs: 600_000 })  // 重新持租约（rebind 会清租约），供 J-API-c 比对 lease
  // 0.16.0 B：造 pending=2（两条 queued），供 J-API-c 比对
  store.acquire({ agentId: 'ag', line: 'manager', sessionId: 'sess-manager', instanceId: 'inst', ttlMs: 600_000 })
  for (const t of [1, 2]) {
    store.send({ agentId: 'ag', fromLine: 'manager', to: 'writer', text: 'e2e-' + t, noReply: true })
  }
  store.close()
  return dbPath
}

function httpReq(port, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { body += c })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

async function boot() {
  const dir = tmpDir()
  const dbPath = seedDb(dir)
  const { server, url } = await startBoardServer({ dir, dbPath, port: 0 })
  const port = Number(new URL(url).port)
  return { dir, dbPath, server, port }
}

test('J-API-a 200 + schema 必填字段齐；?line= 单线；未知线 404；非 GET 405', { timeout: 300_000 }, async () => {
  const { server, port } = await boot()
  try {
    const r = await httpReq(port, '/api/status')
    assert.equal(r.status, 200, 'J-API-a：GET 必须 200；实际=' + r.status + ' body=' + r.body.slice(0, 200))
    const snap = JSON.parse(r.body)
    for (const k of ['schemaVersion', 'readOnly', 'generatedAt', 'source', 'counts', 'lines', 'unavailable']) {
      assert.ok(Object.prototype.hasOwnProperty.call(snap, k), 'J-API-a：缺字段 ' + k)
    }
    assert.equal(snap.readOnly, true, 'J-API-a：readOnly 必须 true')
    assert.equal(snap.schemaVersion, 1)
    const row = snap.lines.find((l) => l.label === 'writer')
    assert.ok(row, 'J-API-a：必须含 writer 行；实际=' + JSON.stringify(snap.lines.map((l) => l.label)))
    assert.deepEqual(row.previousSessionIds, ['sess-b', 'sess-a'], 'J-API-a：previousSessionIds 必须来自 rebind 链')
    const single = await httpReq(port, '/api/status?line=writer')
    assert.equal(single.status, 200)
    assert.equal(JSON.parse(single.body).lines.length, 1, 'J-API-a：?line= 必须只回一行')
    const unknown = await httpReq(port, '/api/status?line=nope')
    assert.equal(unknown.status, 404, 'J-API-a：未知线必须 404；实际=' + unknown.status)
    const post = await httpReq(port, '/api/status', 'POST')
    assert.equal(post.status, 405, 'J-API-a：非 GET 必须 405（反向 3 放行即红）；实际=' + post.status)
    console.log('J-API-a 实测：' + JSON.stringify({ ok: r.status, single: single.status, unknown: unknown.status, post: post.status }))
  } finally { server.close() }
})

test('J-API-b live/materialized/activity 恒 null+reason，unavailable[] 覆盖', { timeout: 300_000 }, async () => {
  const { server, port } = await boot()
  try {
    const snap = JSON.parse((await httpReq(port, '/api/status')).body)
    for (const row of snap.lines) {
      for (const k of ['live', 'materialized', 'activity']) {
        assert.equal(row[k].value, null, 'J-API-b：' + k + ' 必须 null（不许伪值）；实际=' + JSON.stringify(row[k]))
        assert.equal(typeof row[k].reason, 'string', 'J-API-b：' + k + ' 必须带 reason')
      }
    }
    const fields = snap.unavailable.map((u) => u.field)
    for (const need of ['lines[].live', 'lines[].materialized', 'lines[].activity']) {
      assert.ok(fields.includes(need), 'J-API-b：unavailable[] 必须覆盖 ' + need + '；实际=' + JSON.stringify(fields))
    }
    const reasons = new Set(snap.unavailable.map((u) => u.reason))
    assert.ok([...reasons].every((x) => ['process-local-unavailable', 'persistence-unavailable'].includes(x)), 'J-API-b：reason 必须在词表内；实际=' + JSON.stringify([...reasons]))
    console.log('J-API-b 实测：' + JSON.stringify({ reasons: [...reasons], unavailable: fields }))
  } finally { server.close() }
})

test('J-API-c DB 面与 line_status 同值（lifecycle/generation/sessionId/previousSessionIds）', { timeout: 300_000 }, async () => {
  const { dbPath, server, port } = await boot()
  try {
    const snap = JSON.parse((await httpReq(port, '/api/status')).body)
    const row = snap.lines.find((l) => l.label === 'writer')
    const store = new LineStore(dbPath)
    try {
      const dbRow = store.getLineRow('ag', 'writer')
      assert.equal(row.lifecycle, dbRow.lifecycle, 'J-API-c：lifecycle 必须与 DB 真值一致')
      assert.equal(row.generation, Number(dbRow.generation), 'J-API-c：generation 必须与 DB 真值一致')
      assert.equal(row.sessionId, dbRow.session_id, 'J-API-c：sessionId 必须与 DB 真值一致')
      assert.deepEqual(row.previousSessionIds, store.previousSessionIds({ agentId: 'ag', line: 'writer', limit: 5 }), 'J-API-c：previousSessionIds 必须与 store 链一致')
    } finally { store.close() }
    assert.equal(row.pending, 2, 'J-API-c：pending 必须是该线 queued+claimed 真值（反向 5 恒 0 即红）；实际=' + JSON.stringify(row.pending))
    assert.equal(Number.isInteger(row.lastActivityAt), true, 'J-API-c：lastActivityAt 必须是整数时间戳；实际=' + JSON.stringify(row.lastActivityAt))
    assert.equal(row.lease.instanceId, 'inst', 'J-API-c：lease.instanceId 必须与 DB 一致；实际=' + JSON.stringify(row.lease))
    assert.equal(Number.isFinite(row.lease.expiresAt), true, 'J-API-c：lease.expiresAt 必须存在')
    const dbPending = (() => { const x = new LineStore(dbPath); try { return x.messageCounts({ agentId: 'ag', line: 'writer' }) } finally { x.close() } })()
    assert.equal(row.pending, dbPending.queued + dbPending.claimed, 'J-API-c：pending 必须= store.messageCounts 的 queued+claimed')
    assert.equal(snap.counts.queued >= 2, true, 'J-API-c：counts 必须给全量真值（queued 至少 2）；实际=' + JSON.stringify(snap.counts))
    console.log('J-API-c 实测：' + JSON.stringify({ lifecycle: row.lifecycle, generation: row.generation, sessionId: row.sessionId, prev: row.previousSessionIds, pending: row.pending, lease: row.lease, counts: snap.counts }))
  } finally { server.close() }
})

test('J-API-d 只读实证：DB mtime+行数不变，请求期间不产生任何新文件', { timeout: 300_000 }, async () => {
  const { dir, dbPath, server, port } = await boot()
  try {
    const before = new Map()
    for (const name of readdirSync(dir)) { const st = statSync(join(dir, name)); before.set(name, { size: st.size, mtime: st.mtimeMs }) }
    const beforeRows = (() => { const s = new LineStore(dbPath); try { return s.listLines().length } finally { s.close() } })()
    await httpReq(port, '/api/status')
    await httpReq(port, '/api/status?line=writer')
    const after = new Map()
    for (const name of readdirSync(dir)) { const st = statSync(join(dir, name)); after.set(name, { size: st.size, mtime: st.mtimeMs }) }
    // SQLite 只读打开 WAL 库必然生成 -shm/-wal 共享内存件（不含业务数据，关闭即清理）；其余任何新文件都不许出现。
    const newFiles = [...after.keys()].filter((n) => !before.has(n) && !/^lines.db-(shm|wal)$/.test(n))
    assert.deepEqual(newFiles, [], 'J-API-d：请求期间不得产生新文件（含临时件）；实际=' + JSON.stringify(newFiles))
    const dbBefore = before.get('lines.db')
    const dbAfter = after.get('lines.db')
    assert.equal(dbAfter.size, dbBefore.size, 'J-API-d：lines.db 大小不得变')
    assert.equal(dbAfter.mtime, dbBefore.mtime, 'J-API-d：lines.db mtime 不得变（反向 2 写库即红）')
    const afterRows = (() => { const s = new LineStore(dbPath); try { return s.listLines().length } finally { s.close() } })()
    assert.equal(afterRows, beforeRows, 'J-API-d：行数不得变')
    console.log('J-API-d 实测：' + JSON.stringify({ newFiles, mtimeSame: dbAfter.mtime === dbBefore.mtime, rows: afterRows }))
  } finally { server.close() }
})

test('J-API-f J-S3 故障态不猜：DB 不存在 ⇒ 503 available:false（不得 200 编数据）', { timeout: 300_000 }, async () => {
  const dir = tmpDir()
  const { server, url } = await startBoardServer({ dir, dbPath: join(dir, 'missing.db'), port: 0 })
  const port = Number(new URL(url).port)
  try {
    const r = await httpReq(port, '/api/status')
    assert.equal(r.status, 503, 'J-API-e：DB 不存在必须 503（不许 200）；实际=' + r.status + ' body=' + r.body.slice(0, 120))
    const body = JSON.parse(r.body)
    assert.equal(body.available, false, 'J-API-e：必须 available:false；实际=' + JSON.stringify(body))
    assert.ok(body.error, 'J-API-e：必须带 error 说明')
    assert.equal(body.lines, undefined, 'J-API-e：故障态不得返回 lines 假数据')
    console.log('J-API-e 实测：' + JSON.stringify(body))
  } finally { server.close() }
})

test('J-API-e 2s 超时：注入延迟 ⇒ 503 {error:timeout}（反向：去掉超时 ⇒ 红）', { timeout: 300_000 }, async () => {
  process.env.DSH_API_STATUS_DELAY_MS = '2500'
  const { server, port } = await boot()
  try {
    const r = await httpReq(port, '/api/status')
    assert.equal(r.status, 503, 'J-API-e：计算超 2s 必须 503；实际=' + r.status + ' body=' + r.body.slice(0, 120))
    assert.equal(JSON.parse(r.body).error, 'timeout', 'J-API-e：body 必须 error:timeout；实际=' + r.body.slice(0, 120))
    console.log('J-API-e 实测：' + r.body.slice(0, 80))
  } finally { delete process.env.DSH_API_STATUS_DELAY_MS; server.close() }
})
