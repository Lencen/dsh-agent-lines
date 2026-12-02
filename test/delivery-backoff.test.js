import test from 'node:test'
import assert from 'node:assert/strict'
import { DeliveryLoop } from '../lib/delivery.js'

// 0.15.1 P5 agent-busy 短退避 + P6 心跳节流（用户可见功能 2/3、3/3）。判据仿 delivery.test.js 夹具。
function config (overrides = {}) {
  return {
    agentId: 'agent-demo', line: 'backend', sessionId: 'session-backend', instanceId: 'i-b',
    pollMs: 100000, leaseTtlMs: 30000, claimBatch: 10, claimTimeoutMs: 60000,
    deliveryTimeoutMs: 5000, maxAttempts: 3, maxMessageBytes: 65536, ...overrides,
  }
}

function fakeStore (row, heartbeatThrows = false) {
  const calls = { delivered: [], errors: [], heartbeat: 0 }
  return {
    calls,
    heartbeat () { calls.heartbeat += 1; if (heartbeatThrows) throw new Error('LINE_LEASE_LOST') },
    claim () { return row ? [row] : [] },
    markDelivered (id, instance) { calls.delivered.push([id, instance]) },
    markError (id, instance, error, options) { calls.errors.push({ id, instance, error, options }) },
    release () {},
  }
}

const mkLoop = (store, overrides = {}, log = []) => new DeliveryLoop({
  ctx: { sessionController: { prompt: async () => { const e = new Error('busy'); e.code = overrides._errCode || 'session/agent-busy'; throw e } }, logger: { info (...a) { log.push(['info', ...a]) }, warn () {} } },
  config: config(overrides), store,
})

const busyRow = (attempts) => ({ id: 'msg_b' + attempts, from_agent: 'agent-demo', from_line: 'frontend', body: 'hi', reply_to: null, attempts })

test('J-P5-1 agent-busy ⇒ nextAttemptAt-now ≤ 5s（config.busyBackoffMs 可覆盖）', async () => {
  const store = fakeStore(busyRow(1))
  const loop = mkLoop(store)
  await loop.tick()
  assert.equal(store.calls.errors.length, 1)
  const gap = store.calls.errors[0].options.nextAttemptAt - Date.now()
  assert.ok(gap <= 5000 && gap > 0, 'P5 busy 短退避必须 ≤5s（实测 ' + gap + 'ms；反向：退避分档删掉则回落 60s 上限此断言红）')
  const store2 = fakeStore(busyRow(1))
  const loop2 = mkLoop(store2, { busyBackoffMs: 1500 })
  await loop2.tick()
  const gap2 = store2.calls.errors[0].options.nextAttemptAt - Date.now()
  assert.ok(gap2 <= 1500 && gap2 > 0, 'P5 busyBackoffMs 覆盖必须生效（实测 ' + gap2 + 'ms）')
})

test('J-P5-2 非 busy 错误（conflict）⇒ 仍指数退避 ≥30s', async () => {
  // attempts=6：指数中段（1000*2^5=32000ms）——派单口径「60000 量级（≥30000）」指指数曲线高位，不是 attempts=1
  const store = fakeStore(busyRow(6))
  const loop = mkLoop(store, { _errCode: 'session/conflict', maxAttempts: 10 })
  await loop.tick()
  const gap = store.calls.errors[0].options.nextAttemptAt - Date.now()
  assert.ok(gap >= 30000, 'P5 非 busy 必须保持指数退避（实测 ' + gap + 'ms；反向：全量改短退避则此断言红）')
})

test('J-P5-3 持续 busy 60s 内不得 terminal（时间预算防丢消息）', async () => {
  const row = busyRow(1)
  const store = fakeStore(row)
  const loop = mkLoop(store)
  // maxAttempts=3：attempts 打满前若纯按次数就该 terminal；预算内必须仍可重试（nextAttemptAt 有值）
  for (let i = 0; i < 3; i++) await loop.tick()
  const terminalErr = store.calls.errors.filter((e) => e.options.nextAttemptAt === undefined)
  assert.equal(terminalErr.length, 0, 'P5 busy 预算（默认 120s）内不得 terminal（60s 实测窗内全部仍可重试；反向：预算删掉则 attempts 打满即 failed 此断言红）')
})

test('J-P6-1 心跳节流：成功后 <Ttl/3 内再调 ⇒ 跳过（计数出口）', async () => {
  const store = fakeStore(null)
  const log = []
  const loop = mkLoop(store, {}, log)
  await loop.tick()
  const first = store.calls.heartbeat
  await loop.tick()
  assert.equal(store.calls.heartbeat, first, 'P6 Ttl/3 内第二次 tick 必须跳过心跳（leaseTtlMs=30000 ⇒ 节流窗 10s；反向：节流删掉则此断言红）')
  assert.ok(log.some((l) => String(l[1]).includes('heartbeat throttled')), 'P6 跳过必须有计数出口日志（skipped=N）')
})

test('J-P6-2 失败不节流：写入失败后立刻再调 ⇒ 必须重试', async () => {
  const store = fakeStore(null, true)
  const loop = mkLoop(store)
  await assert.rejects(() => loop.tick())
  const afterFirst = store.calls.heartbeat
  await assert.rejects(() => loop.tick())
  assert.equal(store.calls.heartbeat, afterFirst + 1, 'P6 失败后下一 tick 必须重试心跳，不许被节流吞掉（反向：失败也节流则此断言红）')
})