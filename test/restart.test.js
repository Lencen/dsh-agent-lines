import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { LineStore } from '../lib/store.js'
import { createPluginHarness } from '../scripts/lib/plugin-harness.mjs'

// ============================================================================
// J-W1c（P3-B）：line_restart —— Session 丢失/租约不在本实例时重建新 Session。
//   wake     = 叫醒休眠线，复用原 Session
//   restart  = 重建会话，新 Session，旧 Session 保留
//   hibernate= 停投递保 Session
// 真醒着调 restart 必须回 action='none'、already=true，且**一次会话创建都不发生**（不许把重启做成空转）。
// 反向：删掉「真醒短路」-> 每次都重建 -> 用例『真醒不重建』必红。
// ============================================================================

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const AGENT = 'agent-restart'
const SELF = 'inst-restart-self'
const OTHER = 'inst-restart-other'
const NEW_SESSION = 'sess-restarted'
const LIVE = ['sess-manager', NEW_SESSION]
const tmpDirs = []

function tmpBase(prefix = 'agent-lines-restart-') {
  const dir = mkdtempSync(join(process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

test.after(() => {
  for (const dir of tmpDirs) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } }
})

function seeded(dbPath, now = Date.now()) {
  const store = new LineStore(dbPath)
  const acquire = (line, sessionId, instanceId, ttlMs = 600_000) => store.acquire({ agentId: AGENT, line, sessionId, instanceId, ttlMs, now })
  // 夹具 1：Session 不在本进程 + 租约在别的实例
  acquire('stale', 'sess-stale', OTHER)
  store.setLifecycle({ agentId: AGENT, line: 'stale', lifecycle: 'active', now })
  // 夹具 2：真醒着（Session 在进程 + 本实例租约）
  acquire('awake', 'sess-manager', SELF)
  store.setLifecycle({ agentId: AGENT, line: 'awake', lifecycle: 'active', now })
  // 夹具 3：休眠 + Session 不在进程
  acquire('sleeper', 'sess-gone', 'seed')
  store.release({ agentId: AGENT, line: 'sleeper', instanceId: 'seed', now })
  store.setLifecycle({ agentId: AGENT, line: 'sleeper', lifecycle: 'hibernating', now })
  // 夹具 4：已退役
  acquire('gone', 'sess-gone2', SELF)
  store.retire({ agentId: AGENT, line: 'gone', actor: 'seed', reason: 'fixture', now })
  store.close()
  return now
}

async function boot() {
  const created = []
  const prompts = []
  const harness = createPluginHarness({
    agentId: AGENT,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    liveSessions: LIVE,
    tmpBase: tmpBase(),
    sessionController: {
      async create(args) { created.push(args); return { sessionId: NEW_SESSION } },
      async prompt(request) { prompts.push(request); return { ok: true } },
      async rename() { return { ok: true } },
    },
  })
  await harness.activate({
    transport: 'sqlite',
    instanceId: SELF,
    allowCreate: true,
    allowClaim: false,
    pollMs: 60_000,
    leaseTtlMs: 60_000,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    createFrom: 'manager',
  })
  seeded(harness.dbPath)
  return { harness, created, prompts }
}

const call = (harness, name, args) => harness.tools.invoke(name, args, { agent: harness.agentFor('sess-manager') })

test('line_restart：Session 不在本进程 -> 重建新 Session，旧 Session 保留，租约归本实例', async () => {
  const { harness, created } = await boot()
  try {
    const before = new LineStore(harness.dbPath)
    const oldSession = before.getLineRow(AGENT, 'stale').session_id
    before.send({ agentId: AGENT, fromLine: 'manager', to: 'stale', text: '重启前排队 1' })
    before.send({ agentId: AGENT, fromLine: 'manager', to: 'stale', text: '重启前排队 2' })
    const queuedBefore = before.messageCounts({ agentId: AGENT, line: 'stale' }).queued
    before.close()
    const res = await call(harness, 'line_restart', { line: 'stale', reason: 'restart 实测' })
    assert.equal(res.action, 'restarted')
    assert.equal(res.already, false)
    assert.equal(res.status, 'online')
    assert.equal(res.lifecycle, 'active')
    assert.equal(res.sessionId, NEW_SESSION)
    assert.equal(res.previousSessionId, oldSession, '必须报出被替换掉的旧 Session，否则调用方无法对账')
    assert.equal(created.length, 1, '一次 restart 只允许创建 1 个会话')
    const store = new LineStore(harness.dbPath)
    const row = store.getLineRow(AGENT, 'stale')
    assert.equal(row.session_id, NEW_SESSION)
    assert.equal(row.lifecycle, 'active')
    const line = store.listLines().find(item => item.label === 'stale')
    assert.equal(line.lease.instanceId, SELF, '重启后租约必须归本实例')
    assert.ok(line.lease.expiresAt > Date.now(), '重启后租约必须未过期')
    const after = store.messageCounts({ agentId: AGENT, line: 'stale' })
    const kept = Number(after.queued) + Number(after.claimed) + Number(after.delivered) + Number(after.acked)
    assert.equal(kept, queuedBefore, '入队语义不变：重启后排队消息一条不丢（新会话可能已立即投递，故按 queued+claimed+delivered+acked 计）')
    assert.equal(Number(after.failed), 0, '重启不得把排队消息打成 failed')
    assert.equal(Number(after.expired), 0, '重启不得把排队消息打成 expired')
    assert.equal(store.lastLineEvent({ agentId: AGENT, line: 'stale', action: 'rebind' }).action, 'rebind', '会话切换必须留 rebind 事件')
    store.close()
  } finally { await harness.close() }
})

test('line_restart：真醒着 -> action=none/already=true，且一次会话创建都不发生', async () => {
  const { harness, created } = await boot()
  try {
    const res = await call(harness, 'line_restart', { line: 'awake' })
    assert.equal(res.action, 'none')
    assert.equal(res.already, true)
    assert.equal(res.status, 'online')
    assert.equal(res.previousSessionId, null)
    assert.equal(created.length, 0, '真醒着还创建会话 = 把重启做成空转，必须为 0')
  } finally { await harness.close() }
})

test('line_restart：休眠线也能重启（新 Session），lifecycle 回到 active', async () => {
  const { harness } = await boot()
  try {
    const res = await call(harness, 'line_restart', { line: 'sleeper' })
    assert.equal(res.action, 'restarted')
    assert.equal(res.lifecycle, 'active')
    const store = new LineStore(harness.dbPath)
    assert.equal(store.getLineRow(AGENT, 'sleeper').lifecycle, 'active')
    store.close()
  } finally { await harness.close() }
})

test('line_restart：manager 线与退役线都拒，错误码不同', async () => {
  const { harness } = await boot()
  try {
    await assert.rejects(() => call(harness, 'line_restart', { line: 'manager' }), error => error.code === 'LINE_MANAGER_RESTART_UNSUPPORTED')
    await assert.rejects(() => call(harness, 'line_restart', { line: 'gone' }), error => error.code === 'LINE_RETIRED')
    await assert.rejects(() => call(harness, 'line_restart', { line: 'no-such-line' }), error => error.code === 'LINE_NOT_FOUND')
  } finally { await harness.close() }
})


test('rebind 也把 already 与 action 分离（同一 Session 二次回 none）', async () => {
  const { harness } = await boot()
  try {
    const first = await call(harness, 'line_rebind', { line: 'awake', sessionId: NEW_SESSION, reason: 'rebind 实测' })
    assert.equal(first.action, 'rebound', '真正换了 Session 必须说明发生了什么（action=rebound）')
    assert.equal(first.already, false)
    assert.equal(first.status, 'online')
    assert.equal(first.newSessionId, NEW_SESSION)
    const second = await call(harness, 'line_rebind', { line: 'awake', sessionId: NEW_SESSION, reason: 'rebind 重复' })
    assert.equal(second.action, 'none', 'already:true 时 action 必须是 none')
    assert.equal(second.already, true)
  } finally { await harness.close() }
})

// ---------------------------------------------------------------------------
// 反向：删掉「真醒短路」-> 每次 restart 都重建新会话 -> 用例『真醒不重建』必红。
// 手法：整树复制 lib/scripts/本测试 -> 断言变异锚点唯一 -> replace -> 副本里 spawn node --test。
// ---------------------------------------------------------------------------
const MUTATION = {
  name: '删掉 restartLine 的真醒短路（每次都重建）',
  from: [
    '    if (leaseLive && sessionLive) {',
    "      return { line: label, lifecycle: row.lifecycle, action: 'none', status: 'online', already: true, sessionId: row.session_id, previousSessionId: null }",
    '    }',
  ].join('\n'),
  to: '    // 反向：真醒短路被删除 —— 真醒着也会重建会话',
};

test('反向：删掉真醒短路 -> 真醒不重建必红', { skip: process.env.DSH_RESTART_REVERSE === '1' }, () => {
  const dir = tmpBase('agent-lines-restart-reverse-')
  cpSync(join(ROOT, 'lib'), join(dir, 'lib'), { recursive: true })
  cpSync(join(ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true })
  cpSync(join(ROOT, 'test', 'restart.test.js'), join(dir, 'test', 'restart.test.js'))
  const file = join(dir, 'lib', 'index.js')
  const source = readFileSync(file, 'utf8')
  const hits = source.split(MUTATION.from).length - 1
  assert.equal(hits, 1, '反向变异点（' + MUTATION.name + '）必须唯一命中，实际命中 ' + hits + ' 次')
  writeFileSync(file, source.replace(MUTATION.from, MUTATION.to))
  const run = spawnSync(process.execPath, ['--test', 'test/restart.test.js'], {
    cwd: dir,
    env: (() => {
      const env = { ...process.env, DSH_RESTART_REVERSE: '1', DSH_PLUGIN_HARNESS_TMP: tmpBase('agent-lines-restart-rtmp-') }
      delete env.NODE_TEST_CONTEXT
      return env
    })(),
    encoding: 'utf8',
    timeout: 180_000,
  })
  const output = String(run.stdout ?? '') + String(run.stderr ?? '')
  assert.notEqual(run.status, 0, '旧行为下测试必须退出非零；实际 rc=' + run.status + '\n' + output.slice(-2000))
  assert.match(output, /# fail [1-9]/, '旧行为下必须出现真实失败计数（# fail N，N>=1）\n' + output.slice(-2000))
})
