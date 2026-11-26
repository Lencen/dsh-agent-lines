import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { LineStore } from '../lib/store.js'
import { normalizeConfig } from '../lib/index.js'

// W2 / J-W4a：心跳停摆可判（零迁移，纯存储级 + 真实 DeliveryLoop）。
// 0.14.4 W5 起止血口径对齐「health 枚举冻结」§3/§4：stalled 只在 stalledForMs >= 阈值时为真，
// 阈值从配置归一化处读，测试不再各写一份 300000。
// 正向：node --test test/heartbeat-stall.test.js
// 反向：DSH_HEARTBEAT_STALL_REVERSE=1 node --test test/heartbeat-stall.test.js
//   反向把 lib/delivery.js 里 tick() 的 store.heartbeat(...) 调用删掉（旧行为），
//   (i) 必须转红。
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const reverse = process.env.DSH_HEARTBEAT_STALL_REVERSE === '1'
const tmpDirs = []

const AGENT = 'agent-hb'
const INSTANCE = 'i-owner'
// 冻结件 §4：阈值只在 lib/index.js 的配置归一化处定义；测试跟着配置走，避免第三处硬编码。
const STALL_THRESHOLD_MS = normalizeConfig({}).stalledThresholdMs
// 活动样本要比阈值更老，否则新口径下“过期租约 + pending”只会落进行 5（ok）。
const STALE_ACTIVITY_MS = STALL_THRESHOLD_MS + 100_000

function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

async function loadDeliveryLoop() {
  if (!reverse) return import('../lib/delivery.js')
  const dir = mkdtempSync(join(tmpBase(), 'dsh-heartbeat-reverse-'))
  tmpDirs.push(dir)
  cpSync(join(root, 'lib'), join(dir, 'lib'), { recursive: true })
  const file = join(dir, 'lib', 'delivery.js')
  const source = readFileSync(file, 'utf8')
  const heartbeat = '    this.store.heartbeat({ agentId, line, instanceId, ttlMs: leaseTtlMs })\n'
  assert.equal(source.split(heartbeat).length - 1, 1, '反向变异点 lib/delivery.js:70 store.heartbeat 调用未唯一命中')
  writeFileSync(file, source.replace(heartbeat, ''))
  return import(pathToFileURL(file).href)
}

const { DeliveryLoop } = await loadDeliveryLoop()

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

function loopConfig(overrides = {}) {
  return {
    agentId: AGENT,
    line: 'worker',
    sessionId: 'sess-worker',
    instanceId: INSTANCE,
    pollMs: 50,
    leaseTtlMs: 30_000,
    claimBatch: 10,
    claimTimeoutMs: 60_000,
    deliveryTimeoutMs: 5_000,
    maxAttempts: 8,
    maxMessageBytes: 65_536,
    ...overrides,
  }
}

function quietCtx() {
  return {
    sessionController: { async prompt() { return { ok: true } } },
    logger: { info() {}, warn() {}, debug() {}, error() {} },
  }
}

/**
 * worker 线：租约由本实例持有且未过期；消息的 created_at（即 lastActivityAt，禁用 last_seen）
 * 停在 STALE_ACTIVITY_MS 之前，一条 pending 但不能被 claim 的消息。
 * 这样停 tick 后 stalledForMs >= 阈值，新口径仍判 stalled=true；而初始有效租约仍满足守卫断言。
 */
function fixture() {
  const store = new LineStore(':memory:')
  const acquiredAt = Date.now()
  const staleAt = acquiredAt - STALE_ACTIVITY_MS
  store.acquire({ agentId: AGENT, line: 'manager', sessionId: 'sess-manager', instanceId: INSTANCE, ttlMs: 60_000, role: '负责人', now: acquiredAt })
  store.acquire({ agentId: AGENT, line: 'worker', sessionId: 'sess-worker', instanceId: INSTANCE, ttlMs: 60_000, role: '执行', now: acquiredAt })
  store.send({ agentId: AGENT, fromLine: 'manager', to: 'worker', text: 'stall fixture', now: staleAt })
  const claimed = store.claim({ agentId: AGENT, line: 'worker', instanceId: INSTANCE, limit: 10, claimTimeoutMs: 60_000 })
  assert.equal(claimed.length, 1, '夹具消息应能被 claim 一次')
  store.markError(claimed[0].id, INSTANCE, 'fixture: hold pending without delivery', {
    nextAttemptAt: Date.now() + 600_000,
    maxAttempts: 8,
  })
  return { store, acquiredAt }
}

function lineOf(store) {
  const line = store.listLines(Date.now()).find(entry => entry.label === 'worker')
  assert.ok(line, 'worker line missing')
  return line
}

/**
 * 与 J-W4a / W5 同源判定：冻结件 §3/§4。
 * stalled = !谓词-2 && pending > 0 && stalledForMs >= 阈值（不用 last_seen；样本缺失不算 stalled）。
 * stalledForMs = now - max(lease.expires_at ?? lastActivityAt, lastActivityAt)。
 */
function stallOf(store, now = Date.now()) {
  const line = lineOf(store)
  const leaseLive = line.lease !== null && line.lease.expiresAt > now && line.lease.instanceId === INSTANCE
  const expiresAt = line.lease === null ? null : Number(line.lease.expiresAt)
  const lastActivityAt = line.lastActivityAt === null ? null : Number(line.lastActivityAt)
  const samples = [expiresAt, lastActivityAt].filter(value => value !== null)
  const stalledForMs = samples.length === 0 ? null : Math.max(0, now - Math.max(...samples))
  const stalled = !leaseLive && line.pending > 0 && stalledForMs !== null && stalledForMs >= STALL_THRESHOLD_MS
  return { leaseLive, pending: line.pending, stalled, stalledForMs, lastSeen: line.last_seen, lease: line.lease }
}

async function waitFor(predicate, { timeout = 3_000, interval = 10, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout
  for (;;) {
    if (await predicate()) return
    if (Date.now() >= deadline) throw new Error('timed out waiting for ' + label)
    await new Promise(resolve => setTimeout(resolve, interval))
  }
}

test('W2/J-W4a：(i) 停 tick 后 last_seen 不推进 (ii) 租约失效+pending 且样本超阈值停摆为真 (iii) 恢复 tick 后转假', async () => {
  const { store, acquiredAt } = fixture()
  const loop = new DeliveryLoop({ ctx: quietCtx(), config: loopConfig(), store })
  try {
    loop.start()
    await waitFor(() => lineOf(store).last_seen > acquiredAt, { label: 'running tick to advance last_seen' })
    const ticking = stallOf(store)
    assert.equal(ticking.leaseLive, true, '运行中的 tick 必须维持本实例租约')
    assert.equal(ticking.stalled, false, 'tick 在跑且有有效租约时不得判停摆')

    // 停 tick：DeliveryLoop.stop() 会 release 租约（进程退出/崩溃等价面），之后不再有心跳。
    await loop.stop()
    const frozen = lineOf(store).last_seen
    await new Promise(resolve => setTimeout(resolve, 300))
    const later = lineOf(store).last_seen
    assert.equal(later, frozen, '(i) 停 tick 后 last_seen 仍在推进 —— 心跳未真正停止')

    const stopped = stallOf(store)
    assert.equal(stopped.leaseLive, false, '停 tick 后不应再有本实例有效租约')
    assert.equal(stopped.pending > 0, true, '夹具必须仍有 pending 消息')
    assert.equal(stopped.stalledForMs >= STALL_THRESHOLD_MS, true, '(ii) 夹具的活动样本必须已经超过阈值，否则新口径只会是行 5（ok）')
    assert.equal(stopped.stalled, true, '(ii) 租约失效 + pending>0 + stalledForMs>=阈值 必须判为投递停摆')

    // 恢复 tick：重新 acquire（进程内的现有 tokenTimer/claimTimer/重试路径等价面）再启动。
    store.acquire({ agentId: AGENT, line: 'worker', sessionId: 'sess-worker', instanceId: INSTANCE, ttlMs: 30_000, role: '执行' })
    loop.start()
    await waitFor(() => lineOf(store).last_seen > frozen, { label: 'recovered tick to advance last_seen' })
    const resumed = stallOf(store)
    assert.equal(resumed.leaseLive, true, '恢复后租约必须重新有效')
    assert.equal(resumed.stalled, false, '(iii) 恢复 tick 后停摆判定必须转假')
  } finally {
    try { await loop.stop() } catch { /* best effort */ }
    store.close()
  }
})

test('W2 判据不是恒真：有效租约 + pending>0 时 stalled 必须为假', () => {
  const { store } = fixture()
  try {
    const state = stallOf(store)
    assert.equal(state.pending > 0, true, '夹具必须 pending>0')
    assert.equal(state.leaseLive, true, '夹具必须持有效租约')
    assert.equal(state.stalled, false, '用 pending>0 单条件判停摆 = 恒真量，判据作废')
  } finally {
    store.close()
  }
})

if (!reverse) {
  test('W2 反向：删掉 lib/delivery.js:70 的 heartbeat 调用后本判据必须红', () => {
    const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
    const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
      cwd: root,
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...baseEnv, DSH_HEARTBEAT_STALL_REVERSE: '1' },
    })
    const output = String(result.stdout ?? '') + String(result.stderr ?? '')
    assert.notEqual(result.status, 0, '反向竟然全绿 —— 判据对心跳缺失不敏感，作废重写\n' + output)
    assert.match(output, /# fail [1-9]/, '反向应至少有一条断言失败\n' + output)
  })
}
