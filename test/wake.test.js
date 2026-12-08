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
// W6 唤醒三分支 + P3-A（J-W1b）：already 只表示「重复调用」，当前状态另给 action/status
//
// 先红（首例，对应 Lead P1-A 复现器 plugin-team/tools/repro/p1a-fake-wake.mjs）：
//   线 lifecycle=active、Session 不在本进程、本实例无有效租约 ->
//   旧实现 lib/index.js#wakeLine 的 if (row.lifecycle !== 'hibernating') return { already: true }
//   返回 already:true（「已醒着」是假话）。该断言在旧实现上必红。
//
// 三分支（后绿）：
//   1) row.lifecycle === 'hibernating' -> 唤醒：刷租约 + 置 active + 起 loop，action='resumed'
//   2) !hibernating 但未真正醒着     -> action='needsRestart' + reasonCode（本版不自动重建会话）
//   3) 真醒（Session 在本进程 + 本实例持有效租约）-> action='none'、already=true
//
// 反向：把 needsRestart 分支改回旧行为（already:true）-> 首例必红（见文件末尾元判据）。
// ============================================================================

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const AGENT = 'agent-w6'
const SELF = 'inst-w6-self'
const OTHER = 'inst-w6-other'
const LIVE = ['sess-manager', 'sess-awake', 'sess-awake2']
const tmpDirs = []

function tmpBase(prefix = 'agent-lines-w6-') {
  const dir = mkdtempSync(join(process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

test.after(() => {
  for (const dir of tmpDirs) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } }
})

/** 播种六条夹具线，覆盖三分支与 P3-A。 */
function seed(dbPath, now = Date.now()) {
  const store = new LineStore(dbPath)
  const acquire = (line, sessionId, instanceId, { ttlMs = 600_000, at = now } = {}) =>
    store.acquire({ agentId: AGENT, line, sessionId, instanceId, ttlMs, now: at })
  const drop = (line) => store.release({ agentId: AGENT, line, instanceId: 'seed', now })

  // P1-A 首例：active + Session 不在进程 + 租约属别的实例
  acquire('fake', 'sess-worker', OTHER)
  store.setLifecycle({ agentId: AGENT, line: 'fake', lifecycle: 'active', now })

  // 分支3：真醒（Session 在进程 + 本实例租约有效）
  acquire('awake', 'sess-awake', SELF)
  store.setLifecycle({ agentId: AGENT, line: 'awake', lifecycle: 'active', now })

  // 分支2 变体 a：Session 活着但租约在别的实例手上
  acquire('borrowed', 'sess-awake2', OTHER)
  store.setLifecycle({ agentId: AGENT, line: 'borrowed', lifecycle: 'active', now })

  // 分支2 变体 b：本实例租约有效但 Session 不在进程
  acquire('ghost', 'sess-ghost', SELF)
  store.setLifecycle({ agentId: AGENT, line: 'ghost', lifecycle: 'active', now })

  // 分支1：休眠线（无租约）
  acquire('sleeper', 'sess-sleeper', 'seed')
  drop('sleeper')
  store.setLifecycle({ agentId: AGENT, line: 'sleeper', lifecycle: 'hibernating', now })

  // P3-A：可反复 hibernate 的线
  acquire('napper', 'sess-napper', SELF)
  store.setLifecycle({ agentId: AGENT, line: 'napper', lifecycle: 'active', now })

  store.close()
  return now
}

async function boot() {
  const harness = createPluginHarness({
    agentId: AGENT,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: MANAGER_ROLE }],
    liveSessions: LIVE,
    tmpBase: tmpBase(),
  })
  await harness.activate({
    transport: 'sqlite',
    instanceId: SELF,
    allowCreate: true,
    allowClaim: false,
    pollMs: 60_000,
    leaseTtlMs: 60_000,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: MANAGER_ROLE }],
    createFrom: 'manager',
  })
  seed(harness.dbPath)
  return harness
}

const MANAGER_ROLE = '负责人'

const call = (harness, name, args) =>
  harness.tools.invoke(name, args, { agent: harness.agentFor('sess-manager') })

test('P1-A 首例：Session 不在本进程且本实例无租约，wake 不得回 already:true（先红点）', async () => {
  const harness = await boot()
  try {
    const res = await call(harness, 'line_wake', { line: 'fake', reason: 'w6-fake-wake' })
    assert.equal(res.already, false, 'P1-A：Session 不在本进程且本实例无租约，wake 不得返回 already:true；实际=' + JSON.stringify(res))
    assert.equal(res.action, 'needsRecovery', 'J-NR-a（0.16.0 ②）：未真正醒着时 action 必须是 needsRecovery；实际=' + JSON.stringify(res))
    // 0.16.0 ③：四码 —— 无 persistence 能力时 sessionExists 视为可解析 ⇒ out-of-process；旧码进 legacyReasonCode
    assert.equal(res.reasonCode, 'session-out-of-process', 'J-RS-a：Session 不在进程且无持久层证据 ⇒ out-of-process；实际=' + JSON.stringify(res.reasonCode))
    assert.equal(res.legacyReasonCode, 'session-and-lease-missing', 'J-RS-b：旧码兼容位必须回填 session-and-lease-missing；实际=' + JSON.stringify(res.legacyReasonCode))
    assert.equal(res.needsRecovery, true, 'J-NR-a：needsRecovery 必须为 true')
    assert.equal(res.deprecatedAction, 'needsRestart', 'J-NR-a：兼容位 deprecatedAction 必须是 needsRestart')
    assert.equal(res.restartable, true, 'needsRecovery 必须显式说可重启，否则调用方无从判断')
    assert.equal(res.lifecycle, 'active', 'lifecycle 是当前状态，不因未醒着而改写')
  } finally { await harness.close() }
})

test('分支2：Session 活着但租约在别的实例 -> needsRecovery/lease-missing（旧码 lease-not-held），且不得改库', async () => {
  const harness = await boot()
  try {
    const before = new LineStore(harness.dbPath)
    const lifecycleBefore = before.getLineRow(AGENT, 'borrowed').lifecycle
    before.close()
    const res = await call(harness, 'line_wake', { line: 'borrowed' })
    assert.equal(res.action, 'needsRecovery')
    assert.equal(res.reasonCode, 'lease-missing', 'J-RS-a：Session 可解析、只是没租约 ⇒ lease-missing')
    assert.equal(res.legacyReasonCode, 'lease-not-held', 'J-RS-b：旧码回填 lease-not-held')
    assert.equal(/line_rebind/.test(String(res.hint)), false, 'J-NR-c：lease-missing 的 hint 不得劝 rebind（会撞 LINE_LEASE_HELD）；实际=' + JSON.stringify(res.hint))
    assert.equal(res.already, false)
    const after = new LineStore(harness.dbPath)
    assert.equal(after.getLineRow(AGENT, 'borrowed').lifecycle, lifecycleBefore, 'needsRestart 不得改写 lifecycle')
    assert.equal(after.listLines().find(line => line.label === 'borrowed').lease.instanceId, OTHER, 'needsRestart 不得抢别人的租约')
    after.close()
  } finally { await harness.close() }
})

test('分支2：本实例租约有效但 Session 不在进程 -> needsRecovery/session-out-of-process（旧码 session-missing）', async () => {
  const harness = await boot()
  try {
    const res = await call(harness, 'line_wake', { line: 'ghost' })
    assert.equal(res.action, 'needsRecovery')
    assert.equal(res.reasonCode, 'session-out-of-process', 'J-RS-a：Session 不在进程、持久层可解析 ⇒ out-of-process')
    assert.equal(res.legacyReasonCode, 'session-missing', 'J-RS-b：旧码回填 session-missing')
    assert.equal(res.already, false)
  } finally { await harness.close() }
})

test('分支3：真醒（Session 在进程 + 本实例租约）才允许 already:true', async () => {
  const harness = await boot()
  try {
    const res = await call(harness, 'line_wake', { line: 'awake' })
    assert.equal(res.already, true)
    assert.equal(res.action, 'none')
    assert.equal(res.status, 'online')
    assert.equal(res.lifecycle, 'active')
  } finally { await harness.close() }
})

test('分支1：休眠线唤醒后回到 active、租约归本实例、事件可查', async () => {
  const harness = await boot()
  try {
    const res = await call(harness, 'line_wake', { line: 'sleeper', reason: 'w6-resume' })
    assert.equal(res.action, 'resumed')
    assert.equal(res.already, false)
    assert.equal(res.lifecycle, 'active')
    assert.equal(res.status, 'online')
    assert.equal(res.sessionId, 'sess-sleeper', '唤醒必须复用原 Session，不得新建')
    const store = new LineStore(harness.dbPath)
    const line = store.listLines().find(row => row.label === 'sleeper')
    assert.equal(line.lease.instanceId, SELF, '唤醒后租约必须归本实例')
    assert.ok(line.lease.expiresAt > Date.now(), '唤醒后租约必须未过期')
    assert.equal(store.getLineRow(AGENT, 'sleeper').lifecycle, 'active')
    assert.equal(store.lastLineEvent({ agentId: AGENT, line: 'sleeper', action: 'active' }).action, 'active')
    store.close()
  } finally { await harness.close() }
})

test('P3-A：hibernate 的 already 只表示重复调用，当前状态另给 action/status', async () => {
  const harness = await boot()
  try {
    const first = await call(harness, 'line_hibernate', { line: 'napper', reason: 'w6-first' })
    assert.equal(first.already, false, '第一次休眠不是「重复调用」')
    assert.equal(first.action, 'hibernated')
    assert.equal(first.status, 'offline')
    assert.equal(first.lifecycle, 'hibernating')
    const second = await call(harness, 'line_hibernate', { line: 'napper', reason: 'w6-second' })
    assert.equal(second.already, true, '重复调用才是 already:true 的语义')
    assert.equal(second.action, 'none')
    assert.equal(second.status, 'offline')
    assert.equal(second.lifecycle, 'hibernating', 'already:true 时仍须给出当前状态')
  } finally { await harness.close() }
})


test('P3-A retire：already 与 action 分离（首次 retired / 重复 none）', async () => {
  const harness = await boot()
  try {
    const store0 = new LineStore(harness.dbPath)
    store0.acquire({ agentId: AGENT, line: 'leaver', sessionId: 'sess-leaver', instanceId: SELF, ttlMs: 60_000 })
    store0.setLifecycle({ agentId: AGENT, line: 'leaver', lifecycle: 'active' })
    store0.close()
    const first = await call(harness, 'line_retire', { line: 'leaver', reason: 'w7-retire' })
    assert.equal(first.already, false, '第一次退役不是「重复调用」')
    assert.equal(first.action, 'retired')
    assert.equal(first.status, 'offline')
    assert.equal(first.lifecycle, 'retired')
    const second = await call(harness, 'line_retire', { line: 'leaver', reason: 'w7-retire-again' })
    assert.equal(second.already, true, '重复退役才是 already:true')
    assert.equal(second.action, 'none', 'already:true 时 action 必须是 none（没有变化）')
    assert.equal(second.lifecycle, 'retired')
  } finally { await harness.close() }
})

// ---------------------------------------------------------------------------
// 反向元判据：把 needsRestart 分支改回旧行为（already:true），首例必须红。
// 手法：整树复制 lib + scripts + 本测试到临时目录 -> 断言变异锚点唯一 -> replace ->
//      在副本里 spawn `node --test test/wake.test.js` -> 父进程断言 rc!=0 且输出含 '# fail [1-9]'。
// ---------------------------------------------------------------------------
const MUTATION = {
  name: '把 needsRestart 分支改回旧行为 already:true',
  // 0.15.3：needsRestart 返回新增 recoverable/hint（加法位）——变异锚同步到新形态，不写死旧串
  // 0.16.0 ③ 起返回体改为 out 对象拼装（含端到端反向开关）——变异锚改为「needsRecovery 分支首行」
  from: "      const out = { line: label, lifecycle: row.lifecycle, action: 'needsRecovery', reasonCode, restartable: true, already: false, sessionId: row.session_id, recoverable: sessionExistsNow, hint }",
  to: '      return { line: label, lifecycle: row.lifecycle, already: true, sessionId: row.session_id }  // 旧行为',
}

test('反向：needsRestart 改回 already:true -> 首例必红', { skip: process.env.DSH_WAKE_REVERSE === '1' }, () => {
  const dir = tmpBase('agent-lines-w6-reverse-')
  cpSync(join(ROOT, 'lib'), join(dir, 'lib'), { recursive: true })
  cpSync(join(ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true })
  cpSync(join(ROOT, 'test', 'wake.test.js'), join(dir, 'test', 'wake.test.js'))
  const file = join(dir, 'lib', 'index.js')
  const source = readFileSync(file, 'utf8')
  const hits = source.split(MUTATION.from).length - 1
  assert.equal(hits, 1, '反向变异点（' + MUTATION.name + '）必须唯一命中，实际命中 ' + hits + ' 次')
  writeFileSync(file, source.replace(MUTATION.from, MUTATION.to))
  const run = spawnSync(process.execPath, ['--test', 'test/wake.test.js'], {
    cwd: dir,
    env: (() => {
      const env = { ...process.env, DSH_WAKE_REVERSE: '1', DSH_PLUGIN_HARNESS_TMP: tmpBase('agent-lines-w6-rtmp-') }
      // 子进程必须脱离父测试运行器上下文，否则 node:test 会拒绝再跑一遍文件（run() recursively -> skipping）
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
