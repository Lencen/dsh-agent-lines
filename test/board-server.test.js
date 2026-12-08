import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join as pathJoin } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startBoardServer } from '../lib/board-server.js'
import { LineStore } from '../lib/store.js'
import { DEFAULT_PRIORITY, resolvePriority } from '../lib/priority-config.mjs'

test('board server serves snapshots read-only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-'))
  writeFileSync(join(dir, 'team-board.json'), JSON.stringify({ schemaVersion: 1, available: true, tasks: [{ id: 't1', subject: 'x' }], lines: [{ label: 'writer', status: 'online' }] }))
  writeFileSync(join(dir, 'team-metrics.json'), JSON.stringify({ schemaVersion: 1, tasks: { manager: { total: 1 } }, sessions: { lines: 1, officialMembers: 0 }, messages: { total: 1 }, tokens: { total: 0 } }))
  writeFileSync(join(dir, 'team-board.writer.json'), JSON.stringify({ schemaVersion: 1, available: true, line: 'writer', tasks: [] }))
  const { server, url } = await startBoardServer({ dir, host: '127.0.0.1', port: 0 })
  try {
    const html = await fetch(url)
    assert.equal(html.status, 200)
    assert.match(await html.text(), /团队看板/)
    const vendor = await fetch(new URL('/vendor/echarts.min.js', url)); assert.equal(vendor.status, 200); assert.match(vendor.headers.get('content-type')||'', /javascript/)
    const board = await fetch(new URL('/api/team-board', url))
    assert.equal(board.status, 200)
    assert.equal((await board.json()).tasks[0].id, 't1')
    const metrics = await fetch(new URL('/api/team-metrics', url))
    assert.equal(metrics.status, 200)
    assert.equal((await metrics.json()).tasks.manager.total, 1)
    const dept = await fetch(new URL('/api/team-board/writer', url))
    assert.equal(dept.status, 200)
    assert.equal((await dept.json()).line, 'writer')
    const missing = await fetch(new URL('/api/team-board/reviewer', url))
    assert.equal(missing.status, 404)
    const post = await fetch(url, { method: 'POST' })
    assert.equal(post.status, 405)
  } finally {
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})
test('board server /api/live reads lines.db read-only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-live-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  store.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 60000 })
  store.acquire({ agentId: 'agent-demo', line: 'writer', sessionId: 's-w', instanceId: 'i-w', ttlMs: 60000 })
  store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'writer', text: 'hello' })
  store.rebind({ agentId: 'agent-demo', line: 'writer', sessionId: 's-w2', reason: 'context full', migrate: 'queued' })
  store.close()
  const { server, url } = await startBoardServer({ dir, dbPath, host: '127.0.0.1', port: 0 })
  try {
    const live = await fetch(new URL('/api/live', url))
    assert.equal(live.status, 200)
    const payload = await live.json()
    assert.equal(payload.available, true)
    assert.equal(payload.schemaVersion, 1)
    assert.deepEqual(payload.lines.map(line => line.label).sort(), ['manager', 'writer'])
    assert.equal(payload.messages.total, 1)
    assert.ok(Array.isArray(payload.messages.trend))
    // S1 只读派生字段：按日全量 + 按线按日（参与口径 = from + to 双向计数）
    assert.ok(Array.isArray(payload.messages.byDay))
    assert.equal(payload.messages.byDay.reduce((n, d) => n + Number(d.count), 0), payload.messages.total)
    assert.ok(Array.isArray(payload.messages.byLineDay))
    assert.equal(payload.messages.byLineDay.reduce((n, d) => n + Number(d.count), 0), payload.messages.total * 2)
    const etag = live.headers.get('etag')
    assert.ok(etag)
    const cached = await fetch(new URL('/api/live', url), { headers: { 'if-none-match': etag } })
    assert.equal(cached.status, 304)
  } finally {
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('board server tolerates malformed double-slash path without crashing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-slash-'))
  const { server, url } = await startBoardServer({ dir, host: '127.0.0.1', port: 0 })
  try {
    const { request } = await import('node:http')
    const status = await new Promise((resolve, reject) => {
      const u = new URL(url)
      const req = request({ host: u.hostname, port: u.port, path: '//' }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)) })
      req.on('error', reject)
      req.end()
    })
    assert.ok(status === 404 || status === 405 || status === 200, 'status=' + status)
    const alive = await fetch(new URL('/api/health', url))
    assert.equal(alive.status, 200)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('board server /api/members exposes line identity fields read-only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-members-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  store.acquire({ agentId: 'agent-id-1', line: 'manager', sessionId: 'sess-m-1', instanceId: 'inst-1', ttlMs: 60000 })
  store.acquire({ agentId: 'agent-id-1', line: 'writer', sessionId: 'sess-w-1', instanceId: 'inst-2', ttlMs: 60000 })
  store.close()
  const { server, url } = await startBoardServer({ dir, dbPath, host: '127.0.0.1', port: 0 })
  try {
    const res = await fetch(new URL('/api/members', url))
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.available, true)
    assert.equal(body.members.length, 2)
    const m = body.members.find(x => x.label === 'manager')
    assert.equal(m.sessionId, 'sess-m-1')
    assert.equal(m.agentId, 'agent-id-1')
    assert.equal(m.instanceId, 'inst-1')
    assert.equal(typeof m.createdAt, 'number')
    // 字段白名单（fail-closed）：不得泄漏消息正文 / token / prompt 等
    const allowed = new Set(['kind', 'id', 'label', 'title', 'role', 'lifecycle', 'generation', 'lastSeen', 'sessionId', 'agentId', 'instanceId', 'createdAt'])
    for (const member of body.members) {
      for (const key of Object.keys(member)) assert.ok(allowed.has(key), 'unexpected member field: ' + key)
    }
    assert.equal(/"(body|text|token|tokens|decodeTokens|prompt)"/.test(JSON.stringify(body)), false)
  } finally {
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('board server /api/live reports unavailable without a db', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-nodb-'))
  const { server, url } = await startBoardServer({ dir, host: '127.0.0.1', port: 0 })
  try {
    const live = await fetch(new URL('/api/live', url))
    assert.equal(live.status, 503)
    assert.equal((await live.json()).available, false)
  } finally {
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})
test('board server /api/live exposes teamGoal and decisions from teamRoot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-goal-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  store.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 60000 })
  store.close()
  const teamRoot = join(dir, 'team')
  mkdirSync(join(teamRoot, 'decisions'), { recursive: true })
  writeFileSync(join(teamRoot, 'TEAM.md'), ['# 团队目标','','## 团队目标','完成小说','## 简介','小说团','## 规划','本月完本','## 计划节奏','日更2章'].join(String.fromCharCode(10)))
  writeFileSync(join(teamRoot, 'decisions/d1.md'), ['# 发布许可','','## 来源类型','任务','## 背景','终审完成','## 决策建议','同意发布'].join(String.fromCharCode(10)))
  const { server, url } = await startBoardServer({ dir, dbPath, teamRoot, host: '127.0.0.1', port: 0 })
  try {
    const live = await fetch(new URL('/api/live', url))
    assert.equal(live.status, 200)
    const payload = await live.json()
    assert.equal(payload.teamGoal.objective, '完成小说')
    assert.equal(payload.decisions.length, 1)
    assert.equal(payload.decisions[0].id, 'd1')
    assert.equal(payload.decisions[0].suggestion, '同意发布')
  } finally {
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})


test('board server resolves a parent teamRoot to the newest child team', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-parent-'))
  const parent = join(dir, 'teams')
  mkdirSync(join(parent, 'alpha'), { recursive: true })
  writeFileSync(join(parent, 'alpha', 'TEAM.md'), ['# 团队目标','','## 团队目标','写小说','## 简介','小说团','## 规划','分卷','## 计划节奏','日更','## 协作流程','设定 → 大纲 → 初稿'].join(String.fromCharCode(10)))
  writeFileSync(join(parent, 'alpha', 'registry.json'), JSON.stringify({ version: 1, lines: [] }))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  store.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 60000 })
  store.close()
  const { server, url } = await startBoardServer({ dir, dbPath, teamRoot: parent, host: '127.0.0.1', port: 0 })
  try {
    const live = await (await fetch(new URL('/api/live', url))).json()
    assert.equal(live.teamName, 'alpha')
    assert.equal(live.teamGoal.objective, '写小说')
    assert.equal(live.teamGoal.workflow, '设定 → 大纲 → 初稿')
  } finally {
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P1-01 /api/live exposes rebinds and counts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-rebind-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  store.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 60000 })
  store.acquire({ agentId: 'agent-demo', line: 'writer', sessionId: 's-w1', instanceId: 'i-w', ttlMs: 60000 })
  store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'writer', text: 'hello' })
  store.rebind({ agentId: 'agent-demo', line: 'writer', sessionId: 's-w2', reason: 'context full', migrate: 'queued' })
  store.close()
  const { server, url } = await startBoardServer({ dir, dbPath, host: '127.0.0.1', port: 0 })
  try {
    const payload = await (await fetch(new URL('/api/live', url))).json()
    const writer = payload.lines.find(line => line.label === 'writer')
    assert.equal(writer.oldSessionId, 's-w1')
    assert.equal(writer.rebinds.length, 1)
    assert.equal(writer.rebinds[0].from, 's-w1')
    assert.equal(writer.rebinds[0].to, 's-w2')
    assert.equal(writer.rebinds[0].reason, 'context full')
    assert.equal(payload.messages.counts.queued, 1)
    assert.equal(payload.counts.queued, 1)
  } finally { await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }) }
})

test('P1-04 team-board snapshot shapes are normalized', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-shape-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  store.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 60000 })
  store.close()
  const { server, url } = await startBoardServer({ dir, dbPath, host: '127.0.0.1', port: 0 })
  try {
    writeFileSync(join(dir, 'team-board.json'), JSON.stringify({ available: true, tasks: { 'task-1': { id: 'task-1', subject: 'x', status: 'completed' } } }))
    let payload = await (await fetch(new URL('/api/team-board', url))).json()
    assert.equal(payload.tasksShape, 'object')
    assert.equal(payload.tasks.length, 1)
    writeFileSync(join(dir, 'team-board.json'), JSON.stringify({ available: true, tasks: 5 }))
    payload = await (await fetch(new URL('/api/team-board', url))).json()
    assert.equal(payload.tasksShape, 'count')
    assert.equal(payload.tasks.length, 0)
    assert.match(payload.tasksDiagnostic, /缺少任务明细/)
  } finally { await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }) }
})

test('P1-01 rebind history is capped at 10 per line (single SQL window)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-rebindcap-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  store.acquire({ agentId: 'agent-demo', line: 'writer', sessionId: 's-0', instanceId: 'i', ttlMs: 60000 })
  for (let i = 1; i <= 12; i++) store.rebind({ agentId: 'agent-demo', line: 'writer', sessionId: 's-' + i, reason: 'r' + i, migrate: 'queued' })
  store.close()
  const { server, url } = await startBoardServer({ dir, dbPath, host: '127.0.0.1', port: 0 })
  try {
    const payload = await (await fetch(new URL('/api/live', url))).json()
    const writer = payload.lines.find(line => line.label === 'writer')
    assert.equal(writer.rebinds.length, 10)
    assert.equal(writer.oldSessionId, 's-11')
    assert.equal(writer.rebinds[0].from, 's-11')
  } finally { await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }) }
})

test('0.11.3 /api/live exposes lineTasks and no stale tokens field', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-linetasks-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  store.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 60000 })
  store.acquire({ agentId: 'agent-demo', line: 'writer', sessionId: 's-w', instanceId: 'i-w', ttlMs: 60000 })
  store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'writer', text: '写第 1 章', kind: 'task', taskRef: 'T-1' })
  store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'writer', text: '子任务', kind: 'task', taskRef: 'T-2', parentTaskRef: 'T-1' })
  store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'writer', text: '普通消息' })
  store.close()
  const { server, url } = await startBoardServer({ dir, dbPath, host: '127.0.0.1', port: 0 })
  try {
    const payload = await (await fetch(new URL('/api/live', url))).json()
    assert.equal(payload.tokens, undefined)
    assert.equal(payload.lineTasks.available, true)
    assert.equal(payload.lineTasks.total, 2)
    assert.equal(payload.lineTasks.byLine[0].line, 'writer')
    const child = payload.lineTasks.recent.find(row => row.taskRef === 'T-2')
    assert.ok(child, 'T-2 present')
    assert.equal(child.parentTaskRef, 'T-1')
    assert.equal(payload.lineTasks.recent.find(row => row.taskRef === 'T-1').parentTaskRef, null)
  } finally { await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }) }
})

test('0.11.3 board reads team-root sidecar when --team-root is absent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-sidecar-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath); store.close()
  writeFileSync(join(dir, 'TEAM.md'), '# 团队\n\n## 目标\n- 测试团队侧车\n')
  writeFileSync(join(dir, 'team-root'), dir + '\n')
  const started = await startBoardServer({ dir, dbPath, host: '127.0.0.1', port: 0 })
  try {
    assert.equal(started.teamRoot, dir)
    const payload = await (await fetch(new URL('/api/live', started.url))).json()
    assert.equal(payload.teamName, dir.split('/').pop())
  } finally { await new Promise(resolve => started.server.close(resolve)); rmSync(dir, { recursive: true, force: true }) }
})

test('board server /api/live 两个数（G12 看板面）：队列急件数 / 普通超龄数，且旧库无 prio 列 ⇒ available=false 两数 null（未采集不装 0）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-prio-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  store.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 600000 })
  store.acquire({ agentId: 'agent-demo', line: 'writer', sessionId: 's-w', instanceId: 'i-w', ttlMs: 600000 })
  const now = Date.now()
  store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'writer', text: '急件一', prio: 'INTERRUPT', now })
  store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'writer', text: '急件二', prio: 'PRIORITY', now: now + 1 })
  store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'writer', text: '普通新件', now: now + 2 })
  // 普通超龄件：直接改 created_at 造超龄（只读视图按阈值判龄，不看 claim 侧事件）
  const aged = store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'writer', text: '普通超龄件', now: now + 3 })
  store.db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(now - 1800000 - 60000, aged.id)
  store.close()
  const { server, url } = await startBoardServer({ dir, dbPath, host: '127.0.0.1', port: 0 })
  try {
    const payload = await (await fetch(new URL('/api/live', url))).json()
    assert.ok(payload.priorityQueue, '/api/live 必须带 priorityQueue（看板两个数的数据源）')
    assert.equal(payload.priorityQueue.available, true, 'prio 列存在 ⇒ available=true')
    assert.equal(payload.priorityQueue.urgent, 2, '队列急件数必须=2（INTERRUPT+PRIORITY 且 queued）；实际=' + JSON.stringify(payload.priorityQueue))
    assert.equal(payload.priorityQueue.overAge, 1, '普通超龄数必须=1；实际=' + JSON.stringify(payload.priorityQueue))
    assert.equal(typeof payload.priorityQueue.windowMs, 'number', '必须带超龄阈值 windowMs（口径可查）')
    // 旧库形态：删 prio 列所在的表 → 用只读连接看不到列时 available=false（用 PRAGMA 模拟不了删列，改测「无 messages 表」等价缺列路径）
    const dir2 = mkdtempSync(join(tmpdir(), 'agent-lines-board-prio-old-'))
    const dbPath2 = join(dir2, 'lines.db')
    const s2 = new LineStore(dbPath2)
    s2.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 600000 })
    s2.close()
    // 造 0.15.1 形态：把 prio 列从表里去掉（SQLite 3.35+ 支持 DROP COLUMN）
    const { DatabaseSync } = await import('node:sqlite')
    const raw = new DatabaseSync(dbPath2)
    raw.exec('PRAGMA user_version = 16')
    raw.exec('DROP INDEX IF EXISTS messages_prio_created')  // 列上还有索引时 DROP COLUMN 会报错
    raw.exec('ALTER TABLE messages DROP COLUMN prio')
    raw.close()
    const started2 = await startBoardServer({ dir: dir2, dbPath: dbPath2, host: '127.0.0.1', port: 0 })
    try {
      const p2 = await (await fetch(new URL('/api/live', started2.url))).json()
      assert.equal(p2.priorityQueue.available, false, '无 prio 列 ⇒ available=false（不得假装有数）')
      assert.equal(p2.priorityQueue.urgent, null, '无 prio 列 ⇒ 急件数 null（未采集，禁 0 兜底）')
      assert.equal(p2.priorityQueue.overAge, null, '无 prio 列 ⇒ 超龄数 null（未采集，禁 0 兜底）')
    } finally {
      await new Promise(resolve => started2.server.close(resolve))
      rmSync(dir2, { recursive: true, force: true })
    }
  } finally {
    await new Promise(resolve => server.close(resolve))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('board server priorityQueue 口径单源（审计⑥ 2026-12-07）：注入 priority ⇒ 与 config 同值；未注入 ⇒ injected=false 且读单源默认；env 不再生效', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-board-prio-src-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  store.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 600000 })
  const now = Date.now()
  store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'manager', text: '急件', prio: 'INTERRUPT', now })
  const aged = store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'manager', text: '超龄普通件', now: now + 1 })
  store.db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(now - DEFAULT_PRIORITY.starvationMs - 60000, aged.id)
  store.close()
  // ① env 设成「开」，但未注入 priority ⇒ 必须仍按单源默认（enabled=false），证明 env 不再生效
  const savedEnabled = process.env.DSH_AGENT_LINES_PRIORITY_ENABLED
  const savedStarve = process.env.DSH_AGENT_LINES_STARVATION_MS
  process.env.DSH_AGENT_LINES_PRIORITY_ENABLED = '1'
  process.env.DSH_AGENT_LINES_STARVATION_MS = '1000'
  try {
    const plain = await startBoardServer({ dir, dbPath, host: '127.0.0.1', port: 0 })
    try {
      const pq = (await (await fetch(new URL('/api/live', plain.url))).json()).priorityQueue
      assert.equal(pq.injected, false, '未注入 ⇒ injected=false（看板须知道口径来自默认而非配置）')
      assert.equal(pq.enabled, DEFAULT_PRIORITY.enabled, '未注入且 env=1 ⇒ enabled 仍取单源默认 false（env 不再生效）')
      assert.equal(pq.windowMs, DEFAULT_PRIORITY.starvationMs, '未注入且 env=1000 ⇒ 阈值仍取单源默认（env 不再生效）')
    } finally { await new Promise((r) => plain.server.close(r)) }
    // ② 显式注入 ⇒ 与注入值同值（且优先级高于 env）
    const injected = { enabled: true, starvationMs: 60000, urgentWindowMs: 30000, urgentMaxRatio: 0.3 }
    const wired = await startBoardServer({ dir, dbPath, host: '127.0.0.1', port: 0, priority: injected })
    try {
      const pq = (await (await fetch(new URL('/api/live', wired.url))).json()).priorityQueue
      assert.equal(pq.injected, true, '注入 ⇒ injected=true')
      assert.equal(pq.enabled, true, '注入 enabled=true ⇒ 看板 enabled=true（与 config 同源）')
      assert.equal(pq.windowMs, 60000, '注入 starvationMs=60000 ⇒ 看板阈值同步（不再与 config 脱钩）')
      assert.equal(pq.urgentWindowMs, 30000, '注入 urgentWindowMs 必须透传（口径可查）')
      assert.equal(pq.urgentMaxRatio, 0.3, '注入 urgentMaxRatio 必须透传（口径可查）')
      assert.equal(pq.urgent, 1, '急件数仍按库算=1')
      assert.equal(pq.overAge, 1, '注入阈值 60s ⇒ 该件（1.8M 前创建）必超龄=1（证明阈值真按注入值算）；实际=' + pq.overAge)
    } finally { await new Promise((r) => wired.server.close(r)) }
  } finally {
    if (savedEnabled === undefined) delete process.env.DSH_AGENT_LINES_PRIORITY_ENABLED; else process.env.DSH_AGENT_LINES_PRIORITY_ENABLED = savedEnabled
    if (savedStarve === undefined) delete process.env.DSH_AGENT_LINES_STARVATION_MS; else process.env.DSH_AGENT_LINES_STARVATION_MS = savedStarve
    rmSync(dir, { recursive: true, force: true })
  }
})

test('priority 默认值单源：index 配置解析默认 === lib/priority-config.mjs DEFAULT_PRIORITY（防两处各写一份）', async () => {
  // resolvePriority(null) 就是单源默认；配置解析在 raw.priority 缺省时应产出同一组值
  assert.deepEqual(resolvePriority(null), { ...DEFAULT_PRIORITY }, 'resolvePriority(null) 必须等于单源默认')
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'index.js'), 'utf8')
  for (const key of ['urgentWindowMs', 'urgentMaxRatio', 'starvationMs']) {
    assert.ok(src.includes('DEFAULT_PRIORITY.' + key), 'lib/index.js 的 ' + key + ' 默认必须引用 DEFAULT_PRIORITY（禁写死字面量）')
  }
  const serverSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'board-server.js'), 'utf8')
  assert.doesNotMatch(serverSrc, /DSH_AGENT_LINES_PRIORITY_ENABLED|DSH_AGENT_LINES_STARVATION_MS/, 'board-server 不得再读 priority 相关环境变量（审计⑥）')
})
