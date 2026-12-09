/**
 * w21（0.16.0 ①）：line_recover 七级阶梯 + action 四值 + 上下文/交接/workspace/blocked 语义。
 *
 * 正向：node --test test/w21-line-recover.test.js
 *   J-RC-a 醒着且持租约 ⇒ action:'none'、不建 Session、generation 不变；
 *   J-RC-b 本行 Session 在盘（不在进程）⇒ 'rebound' + contextPreserved:true + sessionId 不变；
 *   J-RC-c 只能重建且 allowRestart:false ⇒ 'none' + blocked:'restart-not-allowed'、不抛错、不建 Session；
 *   J-RC-d allowRestart:true + session-gone ⇒ 'restarted' + contextPreserved:false + needsHandoff:true；
 *   J-RC-e 同参重复调用幂等（第二次 none，Session 数量不变）；
 *   J-RC-f 返回体字段齐全（action 四值在枚举内、contextPreserved/needsHandoff/blocked/workspace/previousSessionIds/message/deprecatedAction）。
 * 反向：DSH_RECOVER_REVERSE=1|2|3|4
 *   1 = 阶梯 2 删掉（醒着也往下走）⇒ J-RC-a 必红；
 *   2 = out-of-process 分支删掉（直接掉到 restart）⇒ J-RC-b 必红；
 *   3 = allowRestart=false 时抛错 ⇒ J-RC-c 必红；
 *   4 = restarted 时 needsHandoff 恒 false ⇒ J-RC-d 必红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createPluginHarness } from '../scripts/lib/plugin-harness.mjs'
import { LineStore } from '../lib/store.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const AGENT = 'agent-w21'
const SELF = 'inst-w21'
const MANAGER_ROLE = '负责人'
const tmpDirs = []
function tmpBase() { const d = mkdtempSync(join(process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir(), 'w21-')); tmpDirs.push(d); return d }
test.after(() => { for (const d of tmpDirs) { try { rmSync(d, { recursive: true, force: true }) } catch {} } })

function seed(dbPath, now = Date.now()) {
  const store = new LineStore(dbPath)
  const acq = (line, sid, inst) => store.acquire({ agentId: AGENT, line, sessionId: sid, instanceId: inst, ttlMs: 600_000, now })
  acq('awake', 'sess-awake', SELF)
  acq('ondisk', 'sess-on-disk', 'seed')
  acq('gone', 'sess-gone', 'seed')
  for (const line of ['awake', 'ondisk', 'gone']) store.setLifecycle({ agentId: AGENT, line, lifecycle: 'active', now })
  store.close()
}

function stubPersistence() {
  return { stat: async (id) => (String(id) === 'sess-on-disk' ? { header: { cwd: '/home/w21/novel' } } : undefined) }
}

async function boot(extra = {}) {
  const harness = createPluginHarness({
    agentId: AGENT,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: MANAGER_ROLE }],
    liveSessions: ['sess-manager', 'sess-awake'],
    sessionPersistence: stubPersistence(),
    workspaceRegistry: { resolveByPath: async (p) => (p === '/home/w21/novel' ? { id: 'ws-w21' } : undefined) },
    tmpBase: tmpBase(),
    ...extra,
  })
  await harness.activate({ transport: 'sqlite', instanceId: SELF, allowCreate: true, allowClaim: false, pollMs: 60_000, leaseTtlMs: 60_000, lines: [{ label: 'manager', sessionId: 'sess-manager', role: MANAGER_ROLE }], createFrom: 'manager' })
  seed(harness.dbPath)
  return harness
}
const call = (h, args) => h.tools.invoke('line_recover', args, { agent: h.agentFor('sess-manager') })

test('J-RC-a 醒着且持租约 ⇒ none，不建 Session、generation 不变', { timeout: 300_000 }, async () => {
  const h = await boot()
  try {
    const before = new LineStore(h.dbPath)
    const genBefore = before.getLineRow(AGENT, 'awake').generation
    before.close()
    const res = await call(h, { line: 'awake' })
    assert.equal(res.action, 'none', 'J-RC-a：醒着必须 none；实际=' + JSON.stringify(res))
    assert.equal(res.contextPreserved, true, 'J-RC-a：none 时上下文未动')
    assert.equal(res.blocked, null, 'J-RC-a：none 不该有 blocked')
    const after = new LineStore(h.dbPath)
    assert.equal(after.getLineRow(AGENT, 'awake').generation, genBefore, 'J-RC-a：generation 不得变（反向 1 删阶梯 2 即红）')
    after.close()
    console.log('J-RC-a 实测：' + JSON.stringify({ action: res.action, contextPreserved: res.contextPreserved }))
  } finally { await h.close() }
})

test('J-RC-b 本行 Session 在盘 ⇒ rebound + contextPreserved + sessionId 不变', { timeout: 300_000 }, async () => {
  const h = await boot()
  try {
    const res = await call(h, { line: 'ondisk' })
    assert.equal(res.action, 'rebound', 'J-RC-b：盘上 Session 必须 rebound；实际=' + JSON.stringify(res))
    assert.equal(res.contextPreserved, true, 'J-RC-b：rebound 必须保留上下文')
    assert.equal(res.sessionId, 'sess-on-disk', 'J-RC-b：必须绑回本行 Session；实际=' + JSON.stringify(res.sessionId))
    assert.equal(res.needsHandoff, false, 'J-RC-b：rebound 不需要交接')
    console.log('J-RC-b 实测：' + JSON.stringify({ action: res.action, sessionId: res.sessionId, contextPreserved: res.contextPreserved }))
  } finally { await h.close() }
})

test('J-RC-c 只能重建且 allowRestart:false ⇒ none + blocked，不抛错、不建 Session', { timeout: 300_000 }, async () => {
  const h = await boot()
  try {
    const res = await call(h, { line: 'gone' })
    assert.equal(res.action, 'none', 'J-RC-c：未授权不得直接重建；实际=' + JSON.stringify(res))
    assert.equal(res.blocked, 'restart-not-allowed', 'J-RC-c：必须返回 blocked 而不是抛错；实际=' + JSON.stringify(res.blocked))
    assert.equal(res.needsHandoff, true, 'J-RC-c：未恢复时必须提示需交接')
    console.log('J-RC-c 实测：' + JSON.stringify({ action: res.action, blocked: res.blocked }))
  } finally { await h.close() }
})

test('J-RC-d allowRestart:true + session-gone ⇒ restarted + contextPreserved:false + needsHandoff:true', { timeout: 300_000 }, async () => {
  const h = await boot()
  try {
    const res = await call(h, { line: 'gone', allowRestart: true })
    assert.equal(res.action, 'restarted', 'J-RC-d：授权后必须 restart；实际=' + JSON.stringify(res))
    assert.equal(res.contextPreserved, false, 'J-RC-d：restart 必须说上下文未保留')
    assert.equal(res.needsHandoff, true, 'J-RC-d：restart 必须提示需交接（反向 4 恒 false 即红）')
    assert.ok(res.sessionId && res.sessionId !== 'sess-gone', 'J-RC-d：必须给新 Session id；实际=' + JSON.stringify(res.sessionId))
    console.log('J-RC-d 实测：' + JSON.stringify({ action: res.action, contextPreserved: res.contextPreserved, needsHandoff: res.needsHandoff, workspace: res.workspace }))
  } finally { await h.close() }
})

test('J-RC-e 幂等：同参重复调用第二次仍 none，Session 不被反复创建', { timeout: 300_000 }, async () => {
  const h = await boot()
  try {
    const first = await call(h, { line: 'awake' })
    const second = await call(h, { line: 'awake' })
    assert.equal(first.action, 'none')
    assert.equal(second.action, 'none', 'J-RC-e：第二次仍必须 none；实际=' + JSON.stringify(second.action))
    assert.equal(second.sessionId, first.sessionId, 'J-RC-e：Session 不得变')
  } finally { await h.close() }
})

test('J-RC-f 返回体字段齐全（四值枚举 + 上下文/交接/workspace/previousSessionIds/message/deprecatedAction）', { timeout: 300_000 }, async () => {
  const h = await boot()
  try {
    const res = await call(h, { line: 'ondisk' })
    for (const k of ['line', 'action', 'reasonCode', 'contextPreserved', 'sessionId', 'previousSessionIds', 'workspace', 'needsHandoff', 'blocked', 'message', 'deprecatedAction']) {
      assert.ok(Object.prototype.hasOwnProperty.call(res, k), 'J-RC-f：返回体缺字段 ' + k + '；实际=' + JSON.stringify(res))
    }
    assert.ok(['none', 'resumed', 'rebound', 'restarted'].includes(res.action), 'J-RC-f：action 必须在四值枚举内；实际=' + JSON.stringify(res.action))
    assert.equal(typeof res.workspace.attached, 'boolean', 'J-RC-f：workspace.attached 必须布尔')
    assert.ok(Array.isArray(res.previousSessionIds), 'J-RC-f：previousSessionIds 必须数组')
  } finally { await h.close() }
})
