/**
 * w19（0.16.0 ④a 地基）：line_status 新字段 cwd/workspaceId/previousSessionIds + recoverable 统一 sessionExists。
 *
 * 正向：node --test test/w19-status-fields.test.js
 *   J-ST-a 字段齐全且取值对：cwd/workspaceId 来自持久化 header，previousSessionIds 覆盖多次 rebind 链（去重、最近优先、≤5）；
 *   J-ST-b 两处同名同义：line_status.recoverable 与 line_wake.recoverable 都等于 sessionExists（进程内或持久层可解析）。
 * 反向：DSH_STATUS_FIELDS_REVERSE=1|2|3
 *   1 = recoverable 恒 false ⇒ J-ST-b 必红；
 *   2 = previousSessionIds 只取最后一次（退回 oldSessionId）⇒ J-ST-a 必红；
 *   3 = cwd 回填调用方路径（不读持久化 header）⇒ J-ST-a 必红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { LineStore } from '../lib/store.js'
import { createPluginHarness } from '../scripts/lib/plugin-harness.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const reverseMode = process.env.DSH_STATUS_FIELDS_REVERSE || ''
const tmpDirs = []
function newDir() { const d = mkdtempSync(join(tmpdir(), 'w19-')); tmpDirs.push(d); return d }
const cleanup = () => { for (const d of tmpDirs) { try { rmSync(d, { recursive: true, force: true }) } catch {} } }

// ---- 直接对实现源码做反向变异（不改树；data: URL 载入） ----
async function loadToolsSource(mutate) {
  const src = mutate(readFileSync(join(ROOT, 'lib', 'tools.js'), 'utf8'))
  const href = 'data:text/javascript;base64,' + Buffer.from(src, 'utf8').toString('base64')
  return import(href)
}

function mutateTools(src) {
  if (reverseMode === '1') {
    // 反向 1：recoverable 恒 false
    const anchor = '          recoverable: persisted,'
    assert.equal(src.split(anchor).length - 1, 1, 'R-ST-1 反向锚必须唯一命中')
    return src.replace(anchor, '          recoverable: false,  // R-ST-1：恒 false')
  }
  if (reverseMode === '2') {
    // 反向 2：previousSessionIds 退化成只取最后一次
    const anchor = ": store.previousSessionIds({ agentId: line.agent_id, line: line.label, limit: 5 }),"
    assert.equal(src.split(anchor).length - 1, 1, 'R-ST-2 反向锚必须唯一命中')
    return src.replace(anchor, ": [store.lastLineEvent({ agentId: line.agent_id, line: line.label, action: 'rebind' })?.old_session_id].filter(Boolean),  // R-ST-2：只取最后一次")
  }
  if (reverseMode === '3') {
    // 反向 3：cwd 回填调用方路径（不读持久化 header）
    const anchor = "? ((await persistence.stat(line.session_id))?.header?.cwd ?? null)"
    assert.equal(src.split(anchor).length - 1, 1, 'R-ST-3 反向锚必须唯一命中')
    return src.replace(anchor, '? (process.cwd() as any)')  // R-ST-3：回填调用方路径
  }
  return src
}

// ---- 夹具：真 store + 多次 rebind 造出 previousSessionIds 链 ----
function seedLineWithRebinds() {
  const dir = newDir()
  const store = new LineStore(join(dir, 'lines.db'))
  const AG = 'ag', LINE = 'w'
  store.acquire({ agentId: AG, line: 'mgr', sessionId: 's-mgr', instanceId: 'i-mgr', ttlMs: 600000 })
  store.acquire({ agentId: AG, line: LINE, sessionId: 'sess-a', instanceId: 'i-w', ttlMs: 600000 })
  // 三次 rebind：a→b→c→d（previousSessionIds 期望 [c,b,a] 最近优先）
  store.rebind({ agentId: AG, line: LINE, sessionId: 'sess-b', reason: 'r1', migrate: 'none', now: 1000 })
  store.rebind({ agentId: AG, line: LINE, sessionId: 'sess-c', reason: 'r2', migrate: 'none', now: 2000 })
  store.rebind({ agentId: AG, line: LINE, sessionId: 'sess-d', reason: 'r3', migrate: 'none', now: 3000 })
  const ids = store.previousSessionIds({ agentId: AG, line: LINE, limit: 5 })
  return { store, dir, AG, LINE, ids }
}

test('J-ST-a-1 store.previousSessionIds：多次 rebind 链去重、最近优先、≤5', () => {
  const { store, ids } = seedLineWithRebinds()
  try {
    assert.deepEqual(ids, ['sess-c', 'sess-b', 'sess-a'], 'J-ST-a：必须最近优先且含全部三代；实际=' + JSON.stringify(ids))
    assert.equal(new Set(ids).size, ids.length, 'J-ST-a：必须去重')
    const capped = store.previousSessionIds({ agentId: 'ag', line: 'w', limit: 2 })
    assert.deepEqual(capped, ['sess-c', 'sess-b'], 'J-ST-a：limit 必须生效（≤2）；实际=' + JSON.stringify(capped))
  } finally { store.close() }
})

test('J-ST-a-2 源码面：line_status 行必须含 cwd/workspaceId/previousSessionIds 且 cwd 来自持久化 header（不回填调用方路径）', () => {
  const src = mutateTools(readFileSync(join(ROOT, 'lib', 'tools.js'), 'utf8'))
  assert.match(src, /: store\.previousSessionIds\(\{ agentId: line\.agent_id, line: line\.label, limit: 5 \}\)/, 'J-ST-a：previousSessionIds 必须来自 store 链查询（≤5）')
  assert.match(src, /\(await persistence\.stat\(line\.session_id\)\)\?\.header\?\.cwd \?\? null/, 'J-ST-a：cwd 必须读持久化 header（反向 3 回填调用方路径即红）')
  assert.match(src, /workspaceId = ws\?\.id \?\? ws\?\.workspaceId \?\? null/, 'J-ST-a：workspaceId 必须由 resolveByPath 解析')
  assert.match(src, /cwd,/, 'J-ST-a：返回体必须含 cwd')
  assert.match(src, /workspaceId,/, 'J-ST-a：返回体必须含 workspaceId')
})

test('J-ST-b 两处同名同义：line_status.recoverable 与 line_wake.recoverable 都= sessionExists（进程内或持久层）', () => {
  const tools = mutateTools(readFileSync(join(ROOT, 'lib', 'tools.js'), 'utf8'))
  const index = readFileSync(join(ROOT, 'lib', 'index.js'), 'utf8')
  assert.match(tools, /recoverable: persisted,/, 'J-ST-b：line_status.recoverable 必须= persisted(=sessionExists)；反向 1 恒 false 即红')
  assert.match(tools, /const persisted = live \? true : await/, 'J-ST-b：persisted 必须= live 或持久层 stat 命中')
  assert.match(index, /recoverable: sessionExistsNow/, 'J-ST-b：line_wake.recoverable 必须= sessionExistsNow')
  assert.match(index, /const sessionExistsNow = sessionLive \? true : await/, 'J-ST-b：sessionExistsNow 必须= live 或持久层 stat 命中')
  // 两处都必须走同一判据：进程内 → 持久层 stat
  assert.match(tools, /await persistence\.stat\(line\.session_id\)/, 'J-ST-b：line_status 必须查持久层')
  assert.match(index, /await persistence\.stat\(row\.session_id\)/, 'J-ST-b：line_wake 必须查持久层')
})


test('J-ST-a-3 端到端：真调 line_status 取行，cwd/workspaceId/previousSessionIds 必须与实际一致（反向 2/3 在此必红）', { timeout: 300_000 }, async () => {
  const stubPersistence = { stat: async (id) => (String(id).startsWith('sess-') ? { header: { cwd: '/home/e2e/novel' } } : undefined) }
  const stubWorkspace = { resolveByPath: async (p) => (p === '/home/e2e/novel' ? { id: 'ws-e2e-novel' } : undefined) }
  const harness = createPluginHarness({
    agentId: 'agent-e2e',
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    liveSessions: ['sess-manager'],
    sessionPersistence: stubPersistence,
    workspaceRegistry: stubWorkspace,
    tmpBase: newDir(),
  })
  try {
    await harness.activate({ transport: 'sqlite', instanceId: 'inst-e2e', allowCreate: true, allowClaim: false, pollMs: 60_000, leaseTtlMs: 60_000, lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }], createFrom: 'manager' })
    // 造 rebind 链：sess-a → sess-b → sess-c → sess-d（期望 previousSessionIds = [sess-c, sess-b, sess-a]）
    const store = new LineStore(harness.dbPath)
    store.acquire({ agentId: 'agent-e2e', line: 'e2e', sessionId: 'sess-a', instanceId: 'seed', ttlMs: 600_000 })
    store.rebind({ agentId: 'agent-e2e', line: 'e2e', sessionId: 'sess-b', migrate: 'none', now: 1000 })
    store.rebind({ agentId: 'agent-e2e', line: 'e2e', sessionId: 'sess-c', migrate: 'none', now: 2000 })
    store.rebind({ agentId: 'agent-e2e', line: 'e2e', sessionId: 'sess-d', migrate: 'none', now: 3000 })
    store.close()
    const res = await harness.tools.invoke('line_status', {}, { agent: harness.agentFor('sess-manager') })
    const row = (res.lines || []).find((l) => l.label === 'e2e')
    assert.ok(row, 'J-ST-a-3：line_status 必须返回 e2e 行；实际=' + JSON.stringify(res.lines?.map((l) => l.label)))
    assert.equal(row.cwd, '/home/e2e/novel', 'J-ST-a-3：cwd 必须来自持久化 header；反向 3 回填调用方路径即红；实际=' + JSON.stringify(row.cwd))
    assert.equal(row.workspaceId, 'ws-e2e-novel', 'J-ST-a-3：workspaceId 必须由 resolveByPath 解析；实际=' + JSON.stringify(row.workspaceId))
    assert.deepEqual(row.previousSessionIds, ['sess-c', 'sess-b', 'sess-a'], 'J-ST-a-3：previousSessionIds 必须为三次 rebind 链（最近优先）；反向 2 只取最后一次即红；实际=' + JSON.stringify(row.previousSessionIds))
    assert.equal(row.recoverable, true, 'J-ST-a-3：recoverable 必须= sessionExists（mock stat 命中）')
    console.log('J-ST-a-3 实测：' + JSON.stringify({ cwd: row.cwd, workspaceId: row.workspaceId, previousSessionIds: row.previousSessionIds, recoverable: row.recoverable }))
  } finally { await harness.close() }
})
test('cleanup', () => { cleanup() })
