import assert from 'node:assert/strict'
import test from 'node:test'
import { cpSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { registerToolsForAgent } from '../lib/tools.js'

// P0（2026-12-06 D992）：DSH 0.2.2-rc.5 移除 agentTeams.tryMembership/listMembers 后的兼容层判据。
// 三形态：legacy / modern / none（判据1-4）；反向：DSH_TEAM_API_REVERSE=1 删能力探测 → 旧 TypeError 必须让本套件红（判据2，rc=1）。

const REVERSE = process.env.DSH_TEAM_API_REVERSE || ''
const LIB_DIR = dirname(fileURLToPath(new URL('../lib/tools.js', import.meta.url)))

function fixtureLines() {
  const now = Date.now()
  return [
    { label: 'manager', role: 'manager', title: '负责人', session_id: 'session-manager', lifecycle: 'active', status: 'online', generation: 1, unread: 0, pending: 0, last_seen: now, lease: { instanceId: 'test-instance', expiresAt: now + 60000 } },
    { label: 'backend', role: 'backend', title: '后端', session_id: 'session-backend', lifecycle: 'active', status: 'online', generation: 1, unread: 0, pending: 1, last_seen: now - 1000, lease: null },
  ]
}

const fixtureTasks = () => ([{ id: 't1', revision: 1, subject: 'P0 夹具任务', description: '', status: 'pending', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [], ownerName: 'manager' }])

function harness({ service, lines = fixtureLines(), register = registerToolsForAgent } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'team-api-p0-'))
  const managerSessionId = 'session-manager'
  const lineDefs = new Map([[managerSessionId, { label: 'manager', sessionId: managerSessionId, lineId: 'manager', agentId: 'a1', lifecycle: 'active', status: 'online' }]])
  const registered = {}
  const agent = {
    session: { id: managerSessionId },
    ctx: {
      tools: { register: (tool) => { registered[tool.name] = tool; return () => {} } },
      agents: { get: (sid) => (sid === managerSessionId ? agent : { session: { id: sid }, ctx: { get: () => service } }), roots: () => [] },
      get: (name) => (name === 'agentTeams' ? service : undefined),
    },
  }
  const store = {
    listLines: () => lines,
    recentMessages: () => [], pendingApprovals: () => [], parentTaskFor: () => null, policyForTask: () => null,
    messagesForTask: () => [], latestPolicyForLine: () => null,
    messageStats: () => ({ total: 0, byKind: {}, byState: {} }), messageTrend: () => [], tokenTrend: () => ({ lines: [] }), ackOverdue: () => [],
  }
  const config = { createFrom: 'manager', agentId: 'a1', dbPath: join(dir, 'lines.db'), instanceId: 'test-instance', stalledThresholdMs: 600000, allowCreate: true }
  register(agent, lineDefs.get(managerSessionId), { config, store, lineDefs, createLine() {}, moveLineWorkspace() {}, retireLine() {}, rebindLine() {}, renameLine() {}, restartLine() {}, hibernateLine() {}, wakeLine() {}, setRoleLine() {}, initTeam() {}, handoverManager() {} })
  return { tools: registered, agent, config, dir }
}

const legacyService = () => ({ tryMembership: () => ({ role: 'lead' }), listMembers: () => [{ name: 'manager' }, { name: 'backend' }], listTasks: fixtureTasks })
const modernService = () => ({ listTasks: fixtureTasks, isEnabled: () => true })
const noneService = () => ({ isEnabled: () => true })

test('判据1a legacy（0.2.1-rc.x）：line_team_board available:true，走 tryMembership 旧 API', async () => {
  const h = harness({ service: legacyService() })
  const out = await h.tools.line_team_board.execute({}, { agent: h.agent })
  assert.equal(out.available, true)
  assert.equal(out.manager.role, 'lead')
  assert.equal(out.tasks[0].id, 't1')
  const snap = JSON.parse(readFileSync(join(dirname(h.config.dbPath), 'team-board.json'), 'utf8'))
  assert.equal(snap.available, true)
  assert.equal(typeof snap.generatedAt, 'number')
})

test('判据1b modern（0.2.2-rc.5）：available:true + 真 tasks + lines 派生成员 + lead 按 manager 线', async () => {
  const h = harness({ service: modernService() })
  const out = await h.tools.line_team_board.execute({}, { agent: h.agent })
  assert.equal(out.available, true)
  assert.equal(out.tasks[0].id, 't1')
  assert.equal(out.manager.role, 'lead')
  const metrics = await h.tools.line_metrics.execute({}, { agent: h.agent })
  const backend = metrics.lines.find(l => l.label === 'backend')
  assert.equal(backend.officialTeamAvailable, true)
  assert.equal(metrics.sessions.officialMembers >= 2, true)
  assert.equal(typeof metrics.snapshotStaleAt, 'number')
})

test('判据1c none：fail-closed，reason 带期望 API 与实见方法，不是裸 TypeError；快照照写带 staleReason', async () => {
  const h = harness({ service: noneService() })
  const out = await h.tools.line_team_board.execute({}, { agent: h.agent })
  assert.equal(out.available, false)
  assert.match(out.reason, /tryMembership/)
  assert.match(out.reason, /listTasks/)
  assert.equal(out.reason.includes('TypeError'), false)
  const snap = JSON.parse(readFileSync(join(dirname(h.config.dbPath), 'team-board.json'), 'utf8'))
  assert.equal(snap.available, false)
  assert.match(snap.staleReason, /tryMembership/)
  const metrics = await h.tools.line_metrics.execute({}, { agent: h.agent })
  assert.equal(typeof metrics.snapshotStaleAt, 'number')
})

test('判据3 降级不阻断：modern 下 department_board 返回真任务', async () => {
  const h = harness({ service: modernService() })
  const out = await h.tools.line_department_board.execute({ line: 'backend' }, { agent: h.agent })
  assert.equal(out.available, true)
  assert.equal(out.tasks.length >= 1, true)
})

if (REVERSE === '1') {
  test('判据2 反向 R-P0-1：删掉能力探测 → modern 场景旧 TypeError 复现（本用例必须红，rc=1）', async () => {
    const revDir = mkdtempSync(join(tmpdir(), 'team-api-rev-'))
    cpSync(LIB_DIR, revDir, { recursive: true })
    const src = readFileSync(join(LIB_DIR, 'tools.js'), 'utf8')
    const probeAnchor = "if (typeof service.tryMembership === 'function') {"
    const modernAnchor = "if (typeof service.listTasks === 'function') {"
    assert.ok(src.includes(probeAnchor), 'R-P0-1 反向锚未命中：生产探测行已变（先更新反向夹具再验）')
    assert.ok(src.includes(modernAnchor), 'R-P0-1 反向锚(modern)未命中')
    const patched = src.replace(probeAnchor, 'if (true) { // （反向 R-P0-1：能力探测已删——退回 0.15.1 形态：legacy 分支直接调用，modern 场景恒 unavailable）')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(revDir, 'tools.js'), patched)
    const { registerToolsForAgent: registerReverse } = await import(pathToFileURL(join(revDir, 'tools.js')).href)
    const h = harness({ service: modernService(), register: registerReverse })
    const out = await h.tools.line_team_board.execute({}, { agent: h.agent })
    // 判据2：新用例断言（modern 必须 available:true）在删探测后必红——0.15.1 旧路径 catch TypeError 转 available:false（novel-studio 实测形态）
    assert.equal(out.available, true, 'R-P0-1 反向：删掉能力探测后 modern 场景退回 0.15.1 恒 unavailable——reason=' + String(out && out.reason))
  })
} else if (REVERSE !== '') {
  throw new Error('未知的 DSH_TEAM_API_REVERSE=' + REVERSE + '（只支持 1）')
}