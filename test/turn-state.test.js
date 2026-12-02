import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LineStore, deriveTurnState } from '../lib/store.js'

// 0.15.1 P2-B 派生状态（用户可见功能 1/3）：零迁移（只用现有 claimed_at 列）；
// J-T4 = 派单要求的反向：事件源（claimed_at）抽掉 ⇒ 必须落 unknown，不许落 idle。
function harness () {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-turn-'))
  const store = new LineStore(join(dir, 'lines.db'))
  store.acquire({ agentId: 'agent-demo', line: 'manager', sessionId: 's-m', instanceId: 'i-m', ttlMs: 60000 })
  store.acquire({ agentId: 'agent-demo', line: 'worker', sessionId: 's-w', instanceId: 'i-w', ttlMs: 60000 })
  return { dir, store, cleanup () { store.close(); rmSync(dir, { recursive: true, force: true }) } }
}

function claimN (store, n) {
  const got = []
  for (let i = 0; i < n; i++) {
    store.send({ agentId: 'agent-demo', fromLine: 'manager', to: 'worker', text: 'msg-' + i })
    const rows = store.claim({ agentId: 'agent-demo', line: 'worker', instanceId: 'i-w', limit: 1, claimTimeoutMs: 60000 })
    got.push(...rows)
  }
  return got
}

const ageBack = (store, ms) => store.db.prepare('UPDATE messages SET claimed_at = claimed_at - ? WHERE state = \'claimed\'').run(ms)
const nullBack = (store) => store.db.prepare('UPDATE messages SET claimed_at = NULL WHERE state = \'claimed\'').run()
const THRESHOLD = 120_000

test('J-T1 inFlight = claimed 条数', () => {
  const { store, cleanup } = harness()
  try {
    claimN(store, 2)
    const s = store.lineTurnStats({ agentId: 'agent-demo', line: 'worker' })
    assert.equal(s.inFlight, 2, 'P2-B 在途认领数必须等于 claimed 条数（反向：inFlight 计数被删则此断言红）')
    assert.equal(s.withTs, 2)
  } finally { cleanup() }
})

test('J-T2 oldestClaimAgeMs = now - 最老 claimed_at；无 claimed ⇒ null', () => {
  const { store, cleanup } = harness()
  try {
    claimN(store, 1)
    ageBack(store, 5000)
    const s = store.lineTurnStats({ agentId: 'agent-demo', line: 'worker' })
    const d = deriveTurnState(s, THRESHOLD)
    assert.ok(d.oldestClaimAgeMs >= 5000 && d.oldestClaimAgeMs < 5600, 'P2-B 最老认领年龄必须按 claimed_at 派生（实测 ' + d.oldestClaimAgeMs + 'ms；反向：年龄改为 0/缺省则此断言红）')
    assert.equal(d.turnState, 'thinking')
    const empty = deriveTurnState(store.lineTurnStats({ agentId: 'agent-demo', line: 'manager' }), THRESHOLD)
    assert.equal(empty.oldestClaimAgeMs, null, 'P2-B 无在途认领时 oldestClaimAgeMs 必须是 null（不许给 0 = 1970 心跳）')
    assert.equal(empty.turnState, 'idle')
  } finally { cleanup() }
})

test('J-T3 四态映射：thinking < 阈值 <= stuck；阈值可从入参换（config 可覆盖）', () => {
  const { store, cleanup } = harness()
  try {
    claimN(store, 1)
    ageBack(store, 5000)
    assert.equal(deriveTurnState(store.lineTurnStats({ agentId: 'agent-demo', line: 'worker' }), THRESHOLD).turnState, 'thinking', '阈值内必须 thinking')
    ageBack(store, 130_000)
    assert.equal(deriveTurnState(store.lineTurnStats({ agentId: 'agent-demo', line: 'worker' }), THRESHOLD).turnState, 'stuck', 'P2-B 超阈值必须 stuck（反向：stuck 分支删掉则此断言红）')
    assert.equal(deriveTurnState(store.lineTurnStats({ agentId: 'agent-demo', line: 'worker' }), 200_000).turnState, 'thinking', '阈值换入参必须生效（config 可覆盖的反向证据）')
  } finally { cleanup() }
})

test('J-T4 反向：事件源抽掉（claimed_at 全 NULL）⇒ unknown，不许落 idle', () => {
  const { store, cleanup } = harness()
  try {
    claimN(store, 1)
    nullBack(store)
    const s = store.lineTurnStats({ agentId: 'agent-demo', line: 'worker' })
    assert.equal(s.inFlight, 1, '事件源抽掉后仍有 1 条在途认领（行还在）')
    assert.equal(s.withTs, 0, '时间戳全缺 = 事件源断裂')
    const d = deriveTurnState(s, THRESHOLD)
    assert.equal(d.turnState, 'unknown', 'P2-B 事件源断裂必须显式 unknown（反向：把它猜成 idle/thinking 则此断言红）')
    assert.equal(d.oldestClaimAgeMs, null, '不可判时年龄必须 null 不许造数')
    const boom = deriveTurnState(null, THRESHOLD)
    assert.equal(boom.turnState, 'unknown', '查询失败路径也必须 unknown（不许 throw 也不许猜）')
  } finally { cleanup() }
})