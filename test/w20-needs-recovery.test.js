/**
 * w20（0.16.0 ②③）：needsRestart→needsRecovery + 兼容位；reasonCode 四码 + legacyReasonCode。
 *
 * 正向：node --test test/w20-needs-recovery.test.js
 *   J-NR-a needsRecovery 分支：action='needsRecovery'、needsRecovery:true、deprecatedAction:'needsRestart'、legacyReasonCode 存在；
 *   J-NR-b 已恢复分支（action:'none'）不得带 needsRecovery/deprecatedAction 兼容位；
 *   J-NR-c hint 按码分叉：lease-missing 不得劝 rebind（会 LINE_LEASE_HELD）；out-of-process 必须劝 rebind；
 *   J-RS-a 四码判定：unbound / gone / out-of-process / lease-missing 逐格；
 *   J-RS-b legacyReasonCode 旧码映射；
 *   J-RS-c 优先级：unbound > gone > out-of-process > lease-missing。
 * 反向：DSH_NEEDS_RECOVERY_REVERSE=1|2|3|4
 *   1 = 删 deprecatedAction/needsRecovery ⇒ J-NR-a 必红；
 *   2 = 让 action:'none' 分支也带兼容位 ⇒ J-NR-b 必红；
 *   3 = （行为面）DSH_RECOVERY_CODE_REVERSE=1 把 out-of-process 判成 gone ⇒ J-RS-a 必红；
 *   4 = （行为面）DSH_RECOVERY_CODE_REVERSE=2 legacyReasonCode 不映射（恒 'session-missing'）⇒ J-RS-b 必红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createPluginHarness } from '../scripts/lib/plugin-harness.mjs'
import { LineStore } from '../lib/store.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const reverseMode = process.env.DSH_NEEDS_RECOVERY_REVERSE || ''
const AGENT = 'agent-w20'
const SELF = 'inst-w20'
const OTHER = 'inst-w20-other'
const tmpDirs = []
const MANAGER_ROLE = '负责人'

function tmpBase() { const d = mkdtempSync(join(process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir(), 'w20-')); tmpDirs.push(d); return d }
test.after(() => { for (const d of tmpDirs) { try { rmSync(d, { recursive: true, force: true }) } catch {} } })

/** 造四种态：unbound（session_id 空）/ gone（无 live 无盘）/ out-of-process（仅盘）/ borrowed（live 但租约在别实例）。 */
function seed(dbPath, now = Date.now()) {
  const store = new LineStore(dbPath)
  const acq = (line, sessionId, instanceId) => store.acquire({ agentId: AGENT, line, sessionId, instanceId, ttlMs: 600_000, now })
  acq('unbound', 'sess-unbound', SELF)
  acq('gone', 'sess-gone', SELF)
  acq('ondisk', 'sess-on-disk', SELF)
  acq('borrowed', 'sess-borrowed', OTHER)
  for (const line of ['unbound', 'gone', 'ondisk', 'borrowed']) store.setLifecycle({ agentId: AGENT, line, lifecycle: 'active', now })
  store.close()
  const st2 = new LineStore(dbPath)
  st2.db.exec("UPDATE lines SET session_id = '' WHERE line_id = 'agent-w20#unbound'")
  st2.close()
  return now
}

async function boot(extra = {}) {
  const harness = createPluginHarness({
    agentId: AGENT,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: MANAGER_ROLE }],
    liveSessions: ['sess-manager', 'sess-borrowed'],  // borrowed 在本进程；gone/unbound/onDisk 都不在
    tmpBase: tmpBase(),
    ...extra,
  })
  await harness.activate({
    transport: 'sqlite', instanceId: SELF, allowCreate: true, allowClaim: false,
    pollMs: 60_000, leaseTtlMs: 60_000,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: MANAGER_ROLE }],
    createFrom: 'manager',
  })
  seed(harness.dbPath)
  return harness
}

const call = (h, name, args) => h.tools.invoke(name, args, { agent: h.agentFor('sess-manager') })

function mutateIndex(src) {
  if (reverseMode === '1') {
    const anchor = "      const out = { line: label, lifecycle: row.lifecycle, action: 'needsRecovery', reasonCode, restartable: true, already: false, sessionId: row.session_id, recoverable: sessionExistsNow, hint }"
    assert.equal(src.split(anchor).length - 1, 1, 'R-NR-1 反向锚必须唯一命中')
    return src.replace(anchor, "      const out = { line: label, lifecycle: row.lifecycle, action: 'needsRecovery',")
  }
  if (reverseMode === '2') {
    const anchor = "        return { line: label, lifecycle: row.lifecycle, action: 'none', status: 'online', already: true, sessionId: row.session_id }"
    assert.equal(src.split(anchor).length - 1, 1, 'R-NR-2 反向锚必须唯一命中')
    return src.replace(anchor, "        return { line: label, lifecycle: row.lifecycle, action: 'none', status: 'online', already: true, sessionId: row.session_id, needsRecovery: true, deprecatedAction: 'needsRestart' }")
  }
  if (reverseMode === '5') {
    // Lead 指定反向：回退 action 名为 needsRestart
    const a5 = "action: 'needsRecovery', reasonCode, restartable: true"
    assert.equal(src.split(a5).length - 1, 1, 'R-NR-5 反向锚必须唯一命中')
    return src.replace(a5, "action: 'needsRestart', needsRecovery: true, deprecatedAction: 'needsRestart'")
  }
  if (reverseMode === '6') {
    // Lead 指定反向：只删 deprecatedAction（保留 needsRecovery）
    const a6 = "deprecatedAction: 'needsRestart', "
    assert.equal(src.split(a6).length - 1, 1, 'R-NR-6 反向锚必须唯一命中')
    return src.replace(a6, "")
  }
  return src
}
test('J-NR-a 源码面：needsRecovery 分支必带 action/needsRecovery/deprecatedAction/legacyReasonCode', () => {
  const src = mutateIndex(readFileSync(join(ROOT, 'lib', 'index.js'), 'utf8'))
  assert.match(src, /action: 'needsRecovery'/, 'J-NR-a：action 必须是 needsRecovery')
  assert.ok(/needsRecovery: true|needsRecovery = true/.test(src), 'J-NR-a：必须带 needsRecovery:true；反向 1 删掉即红')
  assert.ok(/deprecatedAction: 'needsRestart'|deprecatedAction = 'needsRestart'/.test(src), 'J-NR-a：必须带兼容位 deprecatedAction:needsRestart')
  assert.match(src, /legacyReasonCode/, 'J-NR-a：必须带 legacyReasonCode')
})

test('J-NR-b 已恢复分支（action:none）不得带兼容位', () => {
  const src = mutateIndex(readFileSync(join(ROOT, 'lib', 'index.js'), 'utf8'))
  // 只看 wakeLine 函数体（file 里另有 rebind 分支的 action:'none' 返回体，不能误取）
  const body = src.slice(src.indexOf('const wakeLine'))
  const m = body.match(/action: 'none', status: 'online', already: true, sessionId: row\.session_id[^}]*\}/)
  assert.ok(m, 'J-NR-b：必须能找到 action:none 返回体')
  assert.equal(/needsRecovery|deprecatedAction/.test(m[0]), false, 'J-NR-b：已恢复分支不得带兼容位；反向 2 即此形态')
})

test('J-NR-c hint 按码分叉（lease-missing 不劝 rebind / out-of-process 必须劝 rebind）', () => {
  const src = readFileSync(join(ROOT, 'lib', 'index.js'), 'utf8')
  const hints = src.slice(src.indexOf('const HINTS'), src.indexOf('const hint = HINTS'))
  const lease = (hints.match(/'lease-missing': '([^']*)'/) || [])[1] || ''
  const oop = (hints.match(/'session-out-of-process': '([^']*)'/) || [])[1] || ''
  const gone = (hints.match(/'session-gone': '([^']*)'/) || [])[1] || ''
  assert.equal(/line_rebind/.test(lease), false, 'J-NR-c：lease-missing 的 hint 不得劝 rebind；实际=' + JSON.stringify(lease))
  assert.equal(/line_rebind/.test(oop), true, 'J-NR-c：out-of-process 的 hint 必须劝 rebind；实际=' + JSON.stringify(oop))
  assert.equal(/line_restart/.test(gone), true, 'J-NR-c：session-gone 的 hint 必须指向 line_restart；实际=' + JSON.stringify(gone))
})

test('J-RS-a 行为面：四码逐格（unbound / gone / out-of-process / lease-missing）', async () => {
  const stubPersistence = { stat: async (id) => (String(id) === 'sess-on-disk' ? { header: { cwd: '/tmp/w20ws' } } : undefined) }
  const h = await boot({ sessionPersistence: stubPersistence })
  try {
    const unbound = await call(h, 'line_wake', { line: 'unbound', reason: 'w20' })
    assert.equal(unbound.reasonCode, 'session-unbound', 'J-RS-a：session_id 空 ⇒ session-unbound；实际=' + JSON.stringify(unbound))
    const gone = await call(h, 'line_wake', { line: 'gone', reason: 'w20' })
    assert.equal(gone.reasonCode, 'session-gone', 'J-RS-a：不在进程且盘上没有 ⇒ session-gone；实际=' + JSON.stringify(gone.reasonCode))
    const oop = await call(h, 'line_wake', { line: 'ondisk', reason: 'w20' })
    assert.equal(oop.reasonCode, 'session-out-of-process', 'J-RS-a：盘上有但不在进程 ⇒ session-out-of-process；实际=' + JSON.stringify(oop.reasonCode))
    const lease = await call(h, 'line_wake', { line: 'borrowed', reason: 'w20' })
    assert.equal(lease.reasonCode, 'lease-missing', 'J-RS-a：Session 可解析但本实例无租约 ⇒ lease-missing；实际=' + JSON.stringify(lease.reasonCode))
    console.log('J-RS-a 实测：' + JSON.stringify({ unbound: unbound.reasonCode, gone: gone.reasonCode, outOfProcess: oop.reasonCode, lease: lease.reasonCode }))
  } finally { await h.close() }
})

test('J-RS-b legacyReasonCode 旧码映射（四态）', async () => {
  const stubPersistence = { stat: async (id) => (String(id) === 'sess-on-disk' ? { header: { cwd: '/tmp/w20ws' } } : undefined) }
  const h = await boot({ sessionPersistence: stubPersistence })
  try {
    const unbound = await call(h, 'line_wake', { line: 'unbound', reason: 'w20' })
    assert.equal(unbound.legacyReasonCode, 'session-missing', 'J-RS-b：unbound 回填 session-missing；实际=' + JSON.stringify(unbound.legacyReasonCode))
    const gone = await call(h, 'line_wake', { line: 'gone', reason: 'w20' })
    assert.equal(gone.legacyReasonCode, 'session-missing', 'J-RS-b：gone 回填 session-missing；实际=' + JSON.stringify(gone.legacyReasonCode))
    const oop = await call(h, 'line_wake', { line: 'ondisk', reason: 'w20' })
    assert.equal(oop.legacyReasonCode, 'session-missing', 'J-RS-b：out-of-process 回填 session-missing；实际=' + JSON.stringify(oop.legacyReasonCode))
    const lease = await call(h, 'line_wake', { line: 'borrowed', reason: 'w20' })
    assert.equal(lease.legacyReasonCode, 'lease-not-held', 'J-RS-b：lease-missing 回填 lease-not-held；实际=' + JSON.stringify(lease.legacyReasonCode))
    console.log('J-RS-b 实测：' + JSON.stringify({ unbound: unbound.legacyReasonCode, gone: gone.legacyReasonCode, oop: oop.legacyReasonCode, lease: lease.legacyReasonCode }))
  } finally { await h.close() }
})

test('J-RS-c 优先级：unbound 压过 gone（空 session_id 不得判成 gone）', async () => {
  const h = await boot({ sessionPersistence: { stat: async () => undefined } })
  try {
    const unbound = await call(h, 'line_wake', { line: 'unbound', reason: 'w20' })
    assert.equal(unbound.reasonCode, 'session-unbound', 'J-RS-c：空 session_id 必须判 unbound（不是 gone）；实际=' + JSON.stringify(unbound.reasonCode))
    assert.equal(unbound.legacyReasonCode, 'session-missing', 'J-RS-c：unbound 的旧码仍是 session-missing')
  } finally { await h.close() }
})

// ---- 端到端（真 store + 真工具，不 mock 返回体）：J-NR-e2e / J-RS-e2e ----
test('J-NR-e2e 真调 line_wake：未醒分支必须 needsRecovery+compat+四码之一；醒着分支不得带兼容位', { timeout: 300_000 }, async () => {
  const stub = { stat: async (id) => (String(id) === 'sess-on-disk' ? { header: { cwd: '/tmp/w20' } } : undefined) }
  const h = await boot({ sessionPersistence: stub })
  try {
    const awake = await call(h, 'line_wake', { line: 'borrowed', reason: 'e2e' })
    assert.equal(awake.action, 'needsRecovery', 'J-NR-e2e：未醒分支 action 必须 needsRecovery；实际=' + JSON.stringify(awake))
    assert.equal(awake.needsRecovery, true, 'J-NR-e2e：needsRecovery 必须 true（反向 1 删兼容位即红）')
    assert.equal(awake.deprecatedAction, 'needsRestart', 'J-NR-e2e：兼容位必须是 needsRestart')
    assert.ok(['session-unbound', 'session-gone', 'session-out-of-process', 'lease-missing'].includes(awake.reasonCode), 'J-NR-e2e：reasonCode 必须在四码内；实际=' + JSON.stringify(awake.reasonCode))
    assert.ok(awake.legacyReasonCode, 'J-NR-e2e：必须带 legacyReasonCode')
    const online = await h.tools.invoke('line_wake', { line: 'manager', reason: 'e2e' }, { agent: h.agentFor('sess-manager') })
    assert.equal(online.action, 'none', 'J-NR-e2e：醒着分支应 none；实际=' + JSON.stringify(online))
    assert.equal(online.needsRecovery, undefined, 'J-NR-e2e：已恢复分支不得带 needsRecovery')
    assert.equal(online.deprecatedAction, undefined, 'J-NR-e2e：已恢复分支不得带 deprecatedAction')
    console.log('J-NR-e2e 实测：' + JSON.stringify({ action: awake.action, needsRecovery: awake.needsRecovery, deprecatedAction: awake.deprecatedAction, reasonCode: awake.reasonCode, legacy: awake.legacyReasonCode }))
  } finally { await h.close() }
})

test('J-RS-e2e 真调 line_wake 四态：reasonCode + legacy 映射 + hint 分叉（lease 不劝 rebind）', { timeout: 300_000 }, async () => {
  const stub = { stat: async (id) => (String(id) === 'sess-on-disk' ? { header: { cwd: '/tmp/w20' } } : undefined) }
  const h = await boot({ sessionPersistence: stub })
  try {
    const unbound = await call(h, 'line_wake', { line: 'unbound', reason: 'e2e' })
    const gone = await call(h, 'line_wake', { line: 'gone', reason: 'e2e' })
    const oop = await call(h, 'line_wake', { line: 'ondisk', reason: 'e2e' })
    const lease = await call(h, 'line_wake', { line: 'borrowed', reason: 'e2e' })
    assert.equal(unbound.reasonCode, 'session-unbound')
    assert.equal(gone.reasonCode, 'session-gone')
    assert.equal(oop.reasonCode, 'session-out-of-process')
    assert.equal(lease.reasonCode, 'lease-missing')
    assert.equal(unbound.legacyReasonCode, 'session-missing')
    assert.equal(gone.legacyReasonCode, 'session-missing')
    assert.equal(oop.legacyReasonCode, 'session-missing')
    assert.equal(lease.legacyReasonCode, 'lease-not-held')
    assert.equal(/line_rebind/.test(String(lease.hint)), false, 'J-RS-e2e：lease-missing 的 hint 不得劝 rebind（反向 2 即红）；实际=' + JSON.stringify(lease.hint))
    assert.equal(/LINE_LEASE_HELD/.test(String(lease.hint)), true, 'J-RS-e2e：lease-missing 的 hint 必须提 LINE_LEASE_HELD')
    assert.equal(/line_rebind/.test(String(oop.hint)), true, 'J-RS-e2e：out-of-process 的 hint 必须劝 rebind')
    console.log('J-RS-e2e 实测：' + JSON.stringify({ unbound: [unbound.reasonCode, unbound.legacyReasonCode], gone: [gone.reasonCode, gone.legacyReasonCode], oop: [oop.reasonCode, oop.legacyReasonCode], lease: [lease.reasonCode, lease.legacyReasonCode] }))
  } finally { await h.close() }
})
