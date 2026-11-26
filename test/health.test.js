import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { LineStore } from '../lib/store.js'
import { normalizeConfig } from '../lib/index.js'

// W5：line_list 派生字段对齐「health 枚举冻结」唯一口径
// （/home/xiaoqi/DSH使用/plugin-team/core/2026-11-27-HEALTH-ENUM-FREEZE.md，md5 77bc5bc7）。
// 正向：node --test test/health.test.js
// 反向（六条旧行为/错误实现都必须转红）：
//   DSH_HEALTH_REVERSE=1 node --test test/health.test.js   # R-1 用谓词-1 代替谓词-2（stalled 改回 !live）
//   DSH_HEALTH_REVERSE=2 node --test test/health.test.js   # R-2 把样本缺失当 stalled（删/改判定第 3 行）
//   DSH_HEALTH_REVERSE=3 node --test test/health.test.js   # R-3 阈值硬编码 300000（不读 config）
//   DSH_HEALTH_REVERSE=4 node --test test/health.test.js   # R-4 hibernating 也置 stalled=true
//   DSH_HEALTH_REVERSE=5 node --test test/health.test.js   # R-5 删掉 A2 retired 判定（retired 落回后面分支）
//   DSH_HEALTH_REVERSE=6 node --test test/health.test.js   # R-6 idle 改回 live ? 'ok' : 'idle'（按谓词-1）
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const reverseMode = process.env.DSH_HEALTH_REVERSE || ''
const tmpDirs = []

const AGENT = 'agent-w'
const SELF = 'inst-self'
// 冻结件 §2：闭集五值，多一个即红。
const HEALTH_VALUES = ['ok', 'idle', 'stalled', 'hibernating', 'unavailable']
// 冻结件 §4：阈值既不在 tools.js 也不在本测试里写死，统一从配置归一化处读。（下面另有一条断言钉住 300000 这个规格值）
const DEFAULT_THRESHOLD_MS = normalizeConfig({}).stalledThresholdMs
const STALE_MS = DEFAULT_THRESHOLD_MS + 100_000
// sess-idle-live 用于 (ix)/A5：live=true 但无租约、pending=0 的线必须仍是 idle（R-6 定点）。
const LIVE_SESSIONS = ['sess-manager', 'sess-liveworker', 'sess-foreign', 'sess-idle-live']

function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

// 每条反向只改 lib/tools.js 里唯一的一处锚点，再拿副本跑同一批判据。
const REVERSE_MUTATIONS = {
  1: {
    name: 'R-1 用谓词-1 代替谓词-2（stalled 改回 !live）',
    from: "  if (!leaseLive && pending > 0) {",
    to: "  if (!live && pending > 0) {",
  },
  2: {
    name: 'R-2 把样本缺失当 stalled',
    from: "    if (stalledForMs === null) return { live, leaseLive, stalled: false, health: 'unavailable' }",
    to: "    if (stalledForMs === null) return { live, leaseLive, stalled: true, health: 'stalled', stalledForMs: 0 }",
  },
  3: {
    name: 'R-3 阈值硬编码 300000（不读 config）',
    from: '  const threshold = Number(stalledThresholdMs)',
    to: '  const threshold = 300000',
  },
  4: {
    name: 'R-4 hibernating 也置 stalled=true',
    from: "  if (lifecycle === 'hibernating') return { live, leaseLive, stalled: false, health: 'hibernating' }",
    to: "  if (lifecycle === 'hibernating') return { live, leaseLive, stalled: true, health: 'hibernating' }",
  },
  5: {
    name: 'R-5 删掉 A2 retired 判定（retired 落回后面分支）',
    from: "  if (lifecycle === 'retired') return { live, leaseLive, stalled: false, health: 'unavailable' }",
    to: "  // R-5 变异：A2 retired 分支被删 —— retired 将落回行 4/5/6/7",
  },
  6: {
    name: 'R-6 idle 判定改回旧行为（health = live ? ok : idle）',
    from: "  if (!leaseLive && pending === 0) return { live, leaseLive, stalled: false, health: 'idle' }",
    to: "  if (!leaseLive && pending === 0) return { live, leaseLive, stalled: false, health: live ? 'ok' : 'idle' }",
  },
}

async function loadHarnessFactory() {
  if (reverseMode === '') {
    const harnessModule = await import('../scripts/lib/plugin-harness.mjs')
    const toolsModule = await import('../lib/tools.js')
    return { createPluginHarness: harnessModule.createPluginHarness, deriveLineHealth: toolsModule.deriveLineHealth }
  }
  const mutation = REVERSE_MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_HEALTH_REVERSE=' + reverseMode)
  const dir = mkdtempSync(join(tmpBase(), 'dsh-health-reverse-'))
  tmpDirs.push(dir)
  cpSync(join(root, 'lib'), join(dir, 'lib'), { recursive: true })
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true })
  cpSync(join(root, 'scripts', 'lib', 'plugin-harness.mjs'), join(dir, 'scripts', 'lib', 'plugin-harness.mjs'))
  const file = join(dir, 'lib', 'tools.js')
  const source = readFileSync(file, 'utf8')
  assert.equal(source.split(mutation.from).length - 1, 1, '反向变异点（' + mutation.name + '）未唯一命中')
  writeFileSync(file, source.replace(mutation.from, mutation.to))
  const harnessModule = await import(pathToFileURL(join(dir, 'scripts', 'lib', 'plugin-harness.mjs')).href)
  const toolsModule = await import(pathToFileURL(file).href)
  return { createPluginHarness: harnessModule.createPluginHarness, deriveLineHealth: toolsModule.deriveLineHealth }
}

const { createPluginHarness, deriveLineHealth } = await loadHarnessFactory()

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

/**
 * 夹具：§3 七行判定里可由真实存储造出的六行（第 3 行“样本缺失”见下面 deriveLineHealth 单测），
 * 外加五值闭集与 §4 两种基准（租约 expires_at 优先 / lastActivityAt 单独兜底）。
 */
function seed(dbPath) {
  const store = new LineStore(dbPath)
  const now = Date.now()
  const staleAt = now - STALE_MS
  const send = (to, text, at) => store.send({ agentId: AGENT, fromLine: 'manager', to, text, now: at })
  const acquire = (line, sessionId, instanceId, { ttlMs = 600_000, at = now } = {}) =>
    store.acquire({ agentId: AGENT, line, sessionId, instanceId, ttlMs, now: at })
  const dropLease = (line) => store.release({ agentId: AGENT, line, instanceId: 'seed', now })

  // 本实例的 manager（激活时插件自己会再 acquire 一次）
  acquire('manager', 'sess-manager', SELF)

  // 行 7：leaseLive=true（会话不在进程内也一样 ok，证明判定只看谓词-2）
  acquire('alive', 'sess-alive', SELF)
  send('alive', 'q-alive', now)

  // 行 4 + R-1 定点：会话活着、本实例租约已过期、pending>0、样本 >= 阈值
  // 正确判据 = stalled；把谓词-2 换成谓词-1（!live）会跳过这里 => ok => 红。
  acquire('expired-live', 'sess-liveworker', SELF, { ttlMs: 30_000, at: staleAt })
  send('expired-live', 'q-expired-live', staleAt)

  // 行 4 + “lastActivityAt 单独兜底”：无租约行（release 后行保留、租约删除），只有旧活动样本
  acquire('released', 'sess-released', 'seed')
  dropLease('released')
  send('released', 'q-released', staleAt)

  // 行 5：无有效租约 + pending>0，但 stalledForMs 还在容忍窗口内 => ok，且不得带 stalledForMs
  acquire('fresh', 'sess-fresh', 'seed')
  dropLease('fresh')
  send('fresh', 'q-fresh', now)

  // 谓词-2 字段陷阱：lease 行未过期（store 的 lease.live=true）但 instance_id 是别的实例
  acquire('foreign', 'sess-foreign', 'other-inst')
  send('foreign', 'q-foreign', now)

  // 行 1 / A10：hibernating 优先于一切；夹具仍持有效租约、仍有 pending，仍必须 hibernating + stalled=false + 无 ms
  acquire('dormant', 'sess-dormant', SELF)
  send('dormant', 'q-dormant', now)
  store.setLifecycle({ agentId: AGENT, line: 'dormant', lifecycle: 'hibernating', now })

  // 行 2：retired 优先于 leaseLive=true；同夹具必须 unavailable 而非 ok
  acquire('retired', 'sess-retired', SELF)
  send('retired', 'q-retired', now)
  store.setLifecycle({ agentId: AGENT, line: 'retired', lifecycle: 'retired', now })

  // 行 6 + 样本缺失不 panic：无租约、无消息、lastActivityAt=null => idle（不是 unavailable，也不是 stalled）
  acquire('ghost', 'sess-ghost', 'seed')
  dropLease('ghost')

  // Lead 补正 (vii)/A2 + R-5 定点：retired 的老线（无租约 + pending>0 + 旧活动样本）也必须 unavailable，
  // 不得因为“该活没活”落成 stalled。注意 send 拒绝往 retired 线投递（LINE_RETIRED），故先投递后退役。
  acquire('retired-stale', 'sess-retired-stale', 'seed', { ttlMs: 30_000, at: staleAt })
  send('retired-stale', 'q-retired-stale', staleAt)
  dropLease('retired-stale')
  store.setLifecycle({ agentId: AGENT, line: 'retired-stale', lifecycle: 'retired', now })

  // Lead 补正 (ix)/A5 + R-6 定点：两条都无租约、pending=0；一条 Session 在进程内（live=true），一条不在。
  // 行 6 只读谓词-2，两条都必须 idle。
  acquire('idle-live', 'sess-idle-live', 'seed')
  dropLease('idle-live')
  acquire('idle-dead', 'sess-idle-dead', 'seed')
  dropLease('idle-dead')

  // Lead 补正 (viii)/A3 阈值边界：样本年龄 250000 / 299000 / 301000 / 恰好阈值。
  // 恰好阈值那一行从 DEFAULT_THRESHOLD_MS 取，测试里不写 300000 字面量。
  for (const [label, ageMs] of [
    ['boundary-250s', 250_000],
    ['boundary-299s', 299_000],
    ['boundary-301s', 301_000],
    ['boundary-equal', DEFAULT_THRESHOLD_MS],
  ]) {
    acquire(label, 'sess-' + label, 'seed')
    send(label, 'q-' + label, now - ageMs)
    dropLease(label)
  }

  store.close()
  return { now, staleAt }
}

async function boot(options = {}) {
  const harness = createPluginHarness({
    agentId: AGENT,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    liveSessions: LIVE_SESSIONS,
    tmpBase: tmpBase(),
  })
  seed(harness.dbPath)
  try {
    await harness.activate({
      transport: 'sqlite',
      instanceId: SELF,
      allowCreate: false,
      allowClaim: false,
      pollMs: 60_000,
      leaseTtlMs: 600_000,
      lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
      createFrom: 'manager',
      ...options,
    })
  } catch (error) {
    await harness.close()
    throw error
  }
  return harness
}

function assertNoMs(view, label, why) {
  assert.equal(Object.hasOwn(view, 'stalledForMs'), false, label + '：' + why + '，stalledForMs 字段必须缺失（不是 0/null）')
}

test('冻结件 §2/§3/§4：五值闭集、判定顺序、stalledForMs 公式（真存储 + line_list）', async () => {
  const harness = await boot()
  try {
    const result = await harness.tools.invoke('line_list', {}, { agent: harness.agentFor('sess-manager') })
    const byLabel = new Map(result.lines.map(line => [line.label, line]))
    const expectedLabels = [
      'manager', 'alive', 'expired-live', 'released', 'fresh', 'foreign', 'dormant', 'retired', 'ghost',
      // Lead 补正 (vii)(viii)(ix) 的夹具线
      'retired-stale', 'idle-live', 'idle-dead',
      'boundary-250s', 'boundary-299s', 'boundary-301s', 'boundary-equal',
    ]
    for (const label of expectedLabels) assert.ok(byLabel.has(label), 'line_list 缺少夹具线 ' + label)

    // §2：(a) 闭集五值全部出现，(b) 一个都不许多
    const values = new Set(result.lines.map(line => line.health))
    for (const value of values) assert.ok(HEALTH_VALUES.includes(value), 'health 出现五值之外的值（五值之外必须红）: ' + value)
    // A4 五值闭集：整套夹具必须恰好覆盖 ok|idle|stalled|hibernating|unavailable —— 少一个值、多一个值都必须红。
    assert.deepEqual([...values].sort(), [...HEALTH_VALUES].sort(), '夹具必须恰好覆盖五值闭集（ok/idle/stalled/hibernating/unavailable）；五值之外必须红')

    // §5/§2：全量自洽 + stalledForMs 只在 stalled=true 时出现
    for (const line of result.lines) {
      assert.equal(typeof line.stalled, 'boolean', line.label + '：stalled 必须恒为 true|false')
      assert.equal(line.stalled, line.health === 'stalled', line.label + '：stalled=true ⟺ health=stalled 必须自洽')
      if (line.stalled === true) {
        assert.ok(Object.hasOwn(line, 'stalledForMs'), line.label + '：stalled=true 必须带 stalledForMs')
        assert.equal(Number.isFinite(line.stalledForMs), true, line.label + '：stalledForMs 必须是有限数')
        assert.ok(line.stalledForMs >= DEFAULT_THRESHOLD_MS, line.label + '：stalled=true 时 stalledForMs 必须 >= 阈值，实际=' + line.stalledForMs)
      } else {
        assertNoMs(line, line.label, 'stalled=false')
      }
    }

    // 行 7：leaseLive=true => ok（alive 的 Session 不在进程内，仍 ok；证明不是 live 驱动）
    for (const label of ['manager', 'alive']) {
      const line = byLabel.get(label)
      assert.equal(line.leaseLive, true, label + '：本实例有效租约 => leaseLive=true')
      assert.equal(line.health, 'ok', label + '：行 7 leaseLive => ok')
      assert.equal(line.stalled, false, label + '：行 7 不得 stalled')
    }

    // 谓词-2 字段：lease.live 只看 expires_at，把 foreign 判成 live；leaseLive 还要看 instance_id
    const foreign = byLabel.get('foreign')
    assert.equal(foreign.lease.live, true, 'store 的 lease.live 只看 expires_at，foreign 此处应为 true（陷阱）')
    assert.equal(foreign.leaseLive, false, 'foreign：instance_id 是别的实例 => leaseLive 必须 false')
    assert.equal(foreign.pending > 0, true, 'foreign 夹具必须 pending>0')
    assert.equal(foreign.live, true, 'foreign 的 Session 必须在进程里（live=true）')
    assert.equal(foreign.stalled, false, 'foreign 的过期基准在未来 => stalledForMs=0 < 阈值 => 行 5 ok（不是 stalled）')
    assertNoMs(foreign, 'foreign', '行 5 容忍窗口')

    // 行 1 / A10：hibernating 无 ms、stalled=false（夹具仍有有效租约与 pending，顺序必须优先）
    const dormant = byLabel.get('dormant')
    assert.equal(dormant.lifecycle, 'hibernating', 'dormant 夹具必须 lifecycle=hibernating')
    assert.equal(dormant.health, 'hibernating', '行 1：hibernating => health=hibernating')
    assert.equal(dormant.stalled, false, 'A10：hibernating 不得 stalled=true')
    assertNoMs(dormant, 'dormant', 'A10')

    // 行 2：retired => unavailable（夹具持有效租约，顺序必须优先于行 7）
    const retired = byLabel.get('retired')
    assert.equal(retired.leaseLive, true, 'retired 夹具仍持本实例有效租约（用于证明顺序）')
    assert.equal(retired.health, 'unavailable', '行 2：retired => unavailable')
    assert.equal(retired.stalled, false, '行 2：retired 不得 stalled')
    assertNoMs(retired, 'retired', '行 2')

    // 行 6：无租约、无活可干 => idle；样本缺失（lastActivityAt=null）也不得 panic/不得 unavailable
    const ghost = byLabel.get('ghost')
    assert.equal(ghost.pending, 0, 'ghost 夹具必须 pending=0')
    assert.equal(ghost.lastActivityAt, null, 'ghost 夹具必须无活动样本')
    assert.equal(ghost.health, 'idle', '行 6：!leaseLive && pending=0 => idle')
    assert.equal(ghost.stalled, false, '行 6 不得 stalled')
    assertNoMs(ghost, 'ghost', '行 6')

    // 行 4 + R-1 定点：live=true 但本实例租约已过期，样本 370000ms >= 阈值 => stalled
    const expiredLive = byLabel.get('expired-live')
    assert.equal(expiredLive.live, true, 'expired-live 的 Session 必须在进程里（live=true）')
    assert.equal(expiredLive.leaseLive, false, 'expired-live 的租约已过期 => leaseLive=false')
    assert.equal(expiredLive.pending > 0, true, 'expired-live 夹具必须 pending>0')
    assert.equal(expiredLive.stalled, true, '行 4：!leaseLive + pending>0 + 样本 >= 阈值 => stalled=true（用谓词-1 会漏）')
    assert.equal(expiredLive.health, 'stalled', '行 4：health=stalled')
    assert.ok(expiredLive.stalledForMs >= DEFAULT_THRESHOLD_MS, '行 4：stalledForMs 必须 >= 阈值')

    // 行 4 + lastActivityAt 单独兜底：无 lease 行，stalledForMs 只能用 lastActivityAt 算
    const released = byLabel.get('released')
    assert.equal(released.lease, null, 'released 夹具必须无 lease 行')
    assert.equal(released.pending > 0, true, 'released 夹具必须 pending>0')
    assert.equal(released.stalled, true, '行 4：无租约 + pending>0 + 旧 lastActivityAt => stalled')
    assert.ok(released.stalledForMs >= DEFAULT_THRESHOLD_MS, 'released：stalledForMs 必须 >= 阈值')

    // 行 5：无有效租约 + pending>0 但 stalledForMs < 阈值 => ok（不是 stalled）
    const fresh = byLabel.get('fresh')
    assert.equal(fresh.leaseLive, false, 'fresh 必须无有效租约')
    assert.equal(fresh.pending > 0, true, 'fresh 夹具必须 pending>0')
    assert.equal(fresh.health, 'ok', '行 5：容忍窗口内 => ok')
    assert.equal(fresh.stalled, false, '行 5：不得 stalled')
    assertNoMs(fresh, 'fresh', '行 5')

    // §4 公式：now - max(lease.expires_at ?? lastActivityAt, lastActivityAt)，不得为负
    const nowAfter = Date.now()
    const expectedExpired = Math.max(0, nowAfter - Math.max(Number(expiredLive.lease.expiresAt), Number(expiredLive.lastActivityAt)))
    assert.ok(Math.abs(expiredLive.stalledForMs - expectedExpired) <= 1_500,
      '§4 公式（lease.expires_at 优先）：stalledForMs=' + expiredLive.stalledForMs + ' 期望≈' + expectedExpired)
    const expectedReleased = Math.max(0, nowAfter - Number(released.lastActivityAt))
    assert.ok(Math.abs(released.stalledForMs - expectedReleased) <= 1_500,
      '§4 公式（lastActivityAt 单独兜底）：stalledForMs=' + released.stalledForMs + ' 期望≈' + expectedReleased)
    // 若把基准换成 lastActivityAt，expired-live 会多算 STALE_MS 那段差；1.5s 容差下必红
    assert.ok(expiredLive.stalledForMs < expectedReleased - 1_500,
      '§4 基准必须是 max(lease.expires_at, lastActivityAt)，不是只用 lastActivityAt')
  } finally {
    await harness.close()
  }
})

test('冻结件 §4：阈值随 config.stalledThresholdMs 变化（夹具传 0，同一库同一行必须翻转）', async () => {
  const harness = await boot({ stalledThresholdMs: 0 })
  try {
    const result = await harness.tools.invoke('line_list', {}, { agent: harness.agentFor('sess-manager') })
    const fresh = result.lines.find(line => line.label === 'fresh')
    assert.ok(fresh, '缺少 fresh 夹具线')
    // 默认阈值下 fresh=ok（上一条用例）；配置改成 0 后同一行必须变 stalled：证明判定确实读配置
    assert.equal(fresh.stalled, true, '配置阈值 0 时 fresh({!leaseLive,pending>0,stalledForMs=0}) 必须 stalled —— 写死阈值会红')
    assert.equal(fresh.health, 'stalled', '配置阈值 0 时 fresh.health 必须 stalled')
    assert.ok(fresh.stalledForMs >= 0, '阈值 0 时 stalledForMs 仍不得为负')
    // 阈值不影响 leaseLive 行
    const alive = result.lines.find(line => line.label === 'alive')
    assert.equal(alive.stalled, false, '阈值变化不得让有效租约线变 stalled')
  } finally {
    await harness.close()
  }
})

test('冻结件 §4：默认阈值只在配置归一化处定义一次（300000ms）', () => {
  assert.equal(DEFAULT_THRESHOLD_MS, 300000, 'stalledThresholdMs 缺省必须是 300000')
  assert.equal(normalizeConfig({ stalledThresholdMs: 1 }).stalledThresholdMs, 1, '显式配置必须覆盖缺省')
  assert.equal(normalizeConfig({ stalledThresholdMs: 0 }).stalledThresholdMs, 0, '0 必须是合法配置值（用来钉住“读配置”）')
})

test('冻结件 §3 七行判定顺序：deriveLineHealth 纯函数逐行覆盖（含第 3 行样本缺失）', () => {
  const now = 1_000_000
  const threshold = DEFAULT_THRESHOLD_MS
  const liveLease = { instanceId: SELF, expiresAt: now + 60_000 }
  const base = { pending: 0, lifecycle: 'active', lease: null, lastActivityAt: null }
  const rows = [
    {
      row: 1,
      label: 'hibernating 优先于有效租约',
      line: { ...base, lifecycle: 'hibernating', lease: liveLease, pending: 3, lastActivityAt: now },
      expect: { health: 'hibernating', stalled: false, ms: false, leaseLive: true },
    },
    {
      row: 2,
      label: 'retired 优先于有效租约',
      line: { ...base, lifecycle: 'retired', lease: liveLease, pending: 3, lastActivityAt: now },
      expect: { health: 'unavailable', stalled: false, ms: false, leaseLive: true },
    },
    {
      row: 3,
      label: '样本缺失 + pending>0 => unavailable（不许猜 stalled；真实存储里 pending>0 必有 created_at，故此行走纯函数夹具）',
      line: { ...base, pending: 2 },
      expect: { health: 'unavailable', stalled: false, ms: false, leaseLive: false },
    },
    {
      row: 4,
      label: '无租约 + pending>0 + 样本 >= 阈值 => stalled',
      line: { ...base, pending: 1, lastActivityAt: now - threshold - 100_000 },
      expect: { health: 'stalled', stalled: true, ms: true, leaseLive: false },
    },
    {
      row: 5,
      label: '无租约 + pending>0 + 样本 < 阈值 => ok（容忍窗口）',
      line: { ...base, pending: 1, lastActivityAt: now - 1_000 },
      expect: { health: 'ok', stalled: false, ms: false, leaseLive: false },
    },
    {
      row: 6,
      label: '无租约 + pending=0 => idle（即使样本缺失）',
      line: { ...base, pending: 0 },
      expect: { health: 'idle', stalled: false, ms: false, leaseLive: false },
    },
    {
      row: 7,
      label: 'leaseLive => ok（即使 pending=0、无活动样本）',
      line: { ...base, lease: liveLease },
      expect: { health: 'ok', stalled: false, ms: false, leaseLive: true },
    },
  ]
  for (const { row, label, line, expect } of rows) {
    const result = deriveLineHealth(line, { now, instanceId: SELF, live: false, stalledThresholdMs: threshold })
    assert.equal(result.health, expect.health, '§3 行 ' + row + '：' + label + ' => health=' + expect.health)
    assert.equal(result.stalled, expect.stalled, '§3 行 ' + row + '：' + label + ' => stalled=' + expect.stalled)
    assert.equal(result.leaseLive, expect.leaseLive, '§3 行 ' + row + '：' + label + ' => leaseLive')
    assert.equal(typeof result.stalled, 'boolean', '§3 行 ' + row + '：stalled 恒有 true|false')
    assert.equal(result.stalled, result.health === 'stalled', '§3 行 ' + row + '：stalled=true ⟺ health=stalled')
    if (expect.ms) {
      assert.ok(Object.hasOwn(result, 'stalledForMs'), '§3 行 ' + row + '：stalled=true 必须有 stalledForMs')
      assert.ok(result.stalledForMs >= threshold, '§3 行 ' + row + '：stalledForMs 必须 >= 阈值')
    } else {
      assert.equal(Object.hasOwn(result, 'stalledForMs'), false, '§3 行 ' + row + '：' + label + ' 不得带 stalledForMs')
    }
  }
})

test('冻结件 §4 公式：两种样本、?? 回退、max 取值、非负截断', () => {
  const now = 1_000_000
  const call = (line, stalledThresholdMs = 1) => deriveLineHealth(line, { now, instanceId: SELF, live: false, stalledThresholdMs })
  const base = { pending: 1, lifecycle: 'active', lease: null, lastActivityAt: null }

  // 只有 lease.expires_at（无 lastActivityAt）：样本存在，基准=expires_at
  const leaseOnly = call({ ...base, lease: { instanceId: 'other', expiresAt: now - 80_000 } }, 10_000)
  assert.equal(leaseOnly.health, 'stalled', '只有租约样本也必须能算出 stalledForMs')
  assert.equal(leaseOnly.stalledForMs, 80_000, '只有 lease.expires_at 时 stalledForMs = now - expires_at')

  // lease.expires_at 为 null 时按 ?? 回退到 lastActivityAt
  const nullExpiry = call({ ...base, lease: { instanceId: 'other', expiresAt: null }, lastActivityAt: now - 70_000 }, 10_000)
  assert.equal(nullExpiry.health, 'stalled', 'expires_at=null 时必须回退到 lastActivityAt')
  assert.equal(nullExpiry.stalledForMs, 70_000, 'expires_at ?? lastActivityAt 回退后的 stale 值')

  // max 取较大者：租约比活动新 => 用租约
  const leaseNewer = call({ ...base, lease: { instanceId: 'other', expiresAt: now - 30_000 }, lastActivityAt: now - 90_000 }, 10_000)
  assert.equal(leaseNewer.stalledForMs, 30_000, 'max(lease.expires_at, lastActivityAt) 必须取较大者（租约新）')
  // max 取较大者：活动比租约新 => 用活动
  const activityNewer = call({ ...base, lease: { instanceId: 'other', expiresAt: now - 90_000 }, lastActivityAt: now - 30_000 }, 10_000)
  assert.equal(activityNewer.stalledForMs, 30_000, 'max(lease.expires_at, lastActivityAt) 必须取较大者（活动新）')

  // 基准在未来 => 非负截断为 0；阈值 0 时 stalledForMs=0 仍是 stalled
  const futureBase = call({ ...base, lease: { instanceId: 'other', expiresAt: now + 50_000 } }, 0)
  assert.equal(futureBase.health, 'stalled', '阈值 0 时 0 >= 0 必须 stalled')
  assert.equal(futureBase.stalledForMs, 0, 'stalledForMs 不得为负，未来样本必须截断为 0')

  // 阈值随配置：同一行在不同阈值下翻转（R-3 定点之二）
  const sameLine = { ...base, lastActivityAt: now - 5_000 }
  assert.equal(call(sameLine, 1).health, 'stalled', '阈值 1 时 5000ms 必须 stalled')
  assert.equal(call(sameLine, DEFAULT_THRESHOLD_MS).health, 'ok', '阈值 300000 时 5000ms 必须 ok')
})

/**
 * Lead W5 补正 (vi)~(ix)：用例编号对齐 Lead 要求（e33c762 版口径），行为以冻结件 §3/§4 为准。
 * 仍走真 LineStore + 假 ctx 的 line_list 端到端；只有存储层物理上造不出的行才用 deriveLineHealth 纯函数夹具。
 */
test('Lead 补正 (vi) A1：样本缺失（!leaseLive + pending>0 + 无 lastActivityAt）=> unavailable，stalled=false，无 stalledForMs', () => {
  // 存储层造不出本行：pending 来自 messages 行，而 line_list 的 lastActivityAt = MAX(messages.created_at)，
  // 只要 pending>0 就必然存在一个 created_at 样本 —— 所以这一行只能用纯函数夹具（与 §3 行 3 同源）。
  const now = 1_000_000
  const missing = { pending: 2, lifecycle: 'active', lease: null, lastActivityAt: null }
  const result = deriveLineHealth(missing, { now, instanceId: SELF, live: true, stalledThresholdMs: DEFAULT_THRESHOLD_MS })
  assert.equal(result.leaseLive, false, '(vi)/A1：无租约行 => leaseLive=false')
  assert.equal(result.health, 'unavailable', '(vi)/A1：样本缺失 => health=unavailable（不许猜成 stalled）')
  assert.equal(result.stalled, false, '(vi)/A1：样本缺失 => stalled 必须 false（J-W4c）')
  assert.equal(Object.hasOwn(result, 'stalledForMs'), false, '(vi)/A1：样本缺失 => 不得出现 stalledForMs 字段')
  // 判定不看谓词-1：live 只影响输出，翻转 live 不得改变 health/stalled/字段有无
  const notLive = deriveLineHealth(missing, { now, instanceId: SELF, live: false, stalledThresholdMs: DEFAULT_THRESHOLD_MS })
  assert.equal(notLive.health, result.health, '(vi)/A1：live 不影响 health')
  assert.equal(notLive.stalled, result.stalled, '(vi)/A1：live 不影响 stalled')
  assert.equal(Object.hasOwn(notLive, 'stalledForMs'), false, '(vi)/A1：live 不影响 stalledForMs 字段有无')
})

test('Lead 补正 (vii) A2：retired => unavailable、stalled=false、无 stalledForMs；retired 也不得被算成 stalled', async () => {
  const harness = await boot()
  try {
    const result = await harness.tools.invoke('line_list', {}, { agent: harness.agentFor('sess-manager') })
    const byLabel = new Map(result.lines.map(line => [line.label, line]))

    // 造法一：retired 但本实例仍持有效租约（证明行 2 优先于行 7 => 不是 ok）
    const retired = byLabel.get('retired')
    assert.ok(retired, '缺少 retired 夹具线')
    assert.equal(retired.lifecycle, 'retired', 'retired 夹具必须 lifecycle=retired')
    assert.equal(retired.leaseLive, true, 'retired 夹具仍持本实例有效租约（用于证明判定顺序）')
    assert.equal(retired.health, 'unavailable', '(vii)/A2：retired => health=unavailable（优先于行 7 的 ok）')
    assert.equal(retired.stalled, false, '(vii)/A2：retired 不得 stalled=true')
    assertNoMs(retired, 'retired', '(vii)/A2')

    // 造法二（R-5 定点）：retired + 无租约 + pending>0 + 旧样本 —— 删掉行 2 它会落进行 4 变 stalled
    const stale = byLabel.get('retired-stale')
    assert.ok(stale, '缺少 retired-stale 夹具线')
    assert.equal(stale.lifecycle, 'retired', 'retired-stale 夹具必须 lifecycle=retired')
    assert.equal(stale.lease, null, 'retired-stale 夹具必须无 lease 行')
    assert.equal(stale.pending > 0, true, 'retired-stale 夹具必须 pending>0')
    assert.ok(stale.lastActivityAt !== null && Date.now() - Number(stale.lastActivityAt) >= DEFAULT_THRESHOLD_MS,
      'retired-stale 的活动样本必须已过阈值（否则“被算成 stalled”不可观测）')
    assert.equal(stale.health, 'unavailable', '(vii)/A2：retired + pending>0 + 无租约 => unavailable（不是 stalled）')
    assert.equal(stale.stalled, false, '(vii)/A2：retired 不得被算成 stalled=true')
    assertNoMs(stale, 'retired-stale', '(vii)/A2')
  } finally {
    await harness.close()
  }
})

test('Lead 补正 (viii) A3：默认阈值四个边界（250000 / 299000 / 301000 / 恰好 = 阈值）', async () => {
  const harness = await boot()
  try {
    const result = await harness.tools.invoke('line_list', {}, { agent: harness.agentFor('sess-manager') })
    const byLabel = new Map(result.lines.map(line => [line.label, line]))
    // 冻结件 §4：阈值只从配置归一化处读，测试里不写 300000 字面量。
    const threshold = DEFAULT_THRESHOLD_MS

    for (const [label, ageMs, human] of [
      ['boundary-250s', 250_000, '4分10秒'],
      ['boundary-299s', 299_000, '4分59秒'],
    ]) {
      const line = byLabel.get(label)
      assert.ok(line, '缺少 ' + label + ' 夹具线')
      assert.equal(line.leaseLive, false, label + '：夹具必须无有效租约')
      assert.equal(line.pending > 0, true, label + '：夹具必须 pending>0')
      assert.ok(line.lastActivityAt !== null && Date.now() - Number(line.lastActivityAt) >= ageMs,
        label + '：活动样本年龄必须 >= ' + ageMs + 'ms')
      assert.equal(line.health, 'ok', '(viii)/A3：' + ageMs + 'ms（' + human + '）< 阈值 ' + threshold + ' => ok')
      assert.equal(line.stalled, false, '(viii)/A3：' + ageMs + 'ms 未到阈值 => stalled=false')
      assertNoMs(line, label, '(viii)/A3 低于阈值')
    }

    // 301000ms（5分01秒）> 阈值 => stalled，且必带 >= 阈值的 stalledForMs
    const above = byLabel.get('boundary-301s')
    assert.ok(above, '缺少 boundary-301s 夹具线')
    assert.equal(above.leaseLive, false, 'boundary-301s：夹具必须无有效租约')
    assert.equal(above.pending > 0, true, 'boundary-301s：夹具必须 pending>0')
    assert.equal(above.health, 'stalled', '(viii)/A3：301000ms（5分01秒）> 阈值 => stalled')
    assert.equal(above.stalled, true, '(viii)/A3：301000ms => stalled=true')
    assert.ok(Object.hasOwn(above, 'stalledForMs'), '(viii)/A3：stalled=true 必带 stalledForMs')
    assert.ok(above.stalledForMs >= threshold, '(viii)/A3：stalled=true 时 stalledForMs 必须 >= 阈值，实际=' + above.stalledForMs)
    // 时序自检：求值时刻只可能晚于播种时刻，用 301s 行反推漂移，保证 299s 边界可判
    const drift = above.stalledForMs - 301_000
    assert.ok(drift >= 0 && drift < 1_000, '夹具时序：播种到求值漂移必须 0<=drift<1000ms，实际=' + drift + 'ms（否则 299000ms 边界不可判）')

    // 播种年龄恰好 = 阈值：求值时只可能更大 => 必须 stalled（>= 语义）
    const equal = byLabel.get('boundary-equal')
    assert.ok(equal, '缺少 boundary-equal 夹具线')
    assert.equal(equal.health, 'stalled', '(viii)/A3：样本年龄恰好 = 阈值 => stalled（>= 闭区间）')
    assert.equal(equal.stalled, true, '(viii)/A3：恰好 = 阈值 => stalled=true')
    assert.ok(equal.stalledForMs >= threshold, '(viii)/A3：恰好 = 阈值时 stalledForMs 必须 >= 阈值，实际=' + equal.stalledForMs)

    // 存储层求值时刻必晚于播种时刻，钉不住“恰好相等”这一形态；闭区间精确形态用冻结 now 的纯函数补一刀。
    const frozen = 5_000_000
    const derive = (ageMs) => deriveLineHealth(
      { pending: 1, lifecycle: 'active', lease: null, lastActivityAt: frozen - ageMs },
      { now: frozen, instanceId: SELF, live: false, stalledThresholdMs: threshold },
    )
    const atThreshold = derive(threshold)
    assert.equal(atThreshold.stalledForMs, threshold, '(viii)/A3：冻结 now 下 stalledForMs 恰好 = 阈值')
    assert.equal(atThreshold.stalled, true, '(viii)/A3：stalledForMs === 阈值必须 stalled（>= 闭区间，不是 >）')
    assert.equal(atThreshold.health, 'stalled', '(viii)/A3：stalledForMs === 阈值 => health=stalled')
    const oneBelow = derive(threshold - 1)
    assert.equal(oneBelow.stalled, false, '(viii)/A3：阈值 - 1ms 必须 stalled=false（证明边界不是 > 的严格不等式）')
    assert.equal(oneBelow.health, 'ok', '(viii)/A3：阈值 - 1ms => ok')
  } finally {
    await harness.close()
  }
})

test('Lead 补正 (ix) A5：!leaseLive && pending=0 => idle，且不看 live（live=true 也必须 idle）', async () => {
  const harness = await boot()
  try {
    const result = await harness.tools.invoke('line_list', {}, { agent: harness.agentFor('sess-manager') })
    const byLabel = new Map(result.lines.map(line => [line.label, line]))

    for (const [label, live] of [['idle-live', true], ['idle-dead', false]]) {
      const line = byLabel.get(label)
      assert.ok(line, '缺少 ' + label + ' 夹具线')
      assert.equal(line.live, live, label + '：夹具的 Session 是否在进程内（期望 live=' + live + '）')
      assert.equal(line.lease, null, label + '：夹具必须无 lease 行')
      assert.equal(line.leaseLive, false, label + '：无租约 => leaseLive=false')
      assert.equal(line.pending, 0, label + '：夹具必须 pending=0')
      assert.equal(line.health, 'idle', '(ix)/A5：!leaseLive && pending=0 => idle（' + label + '，live=' + live + '）')
      assert.equal(line.stalled, false, '(ix)/A5：idle 不得 stalled=true（' + label + '）')
      assertNoMs(line, label, '(ix)/A5 行 6')
    }
    // 两条同判：证明行 6 只读谓词-2，不读谓词-1（R-6 定点）
    assert.equal(byLabel.get('idle-live').health, byLabel.get('idle-dead').health,
      '(ix)/A5：live=true 与 live=false 两条都必须 idle —— 判定不读谓词-1')
  } finally {
    await harness.close()
  }
})

if (reverseMode === '') {
  for (const key of ['1', '2', '3', '4', '5', '6']) {
    test('W5 反向 ' + REVERSE_MUTATIONS[key].name + ' 后判据必须红', () => {
      const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
      const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
        cwd: root,
        encoding: 'utf8',
        timeout: 180_000,
        env: { ...baseEnv, DSH_HEALTH_REVERSE: key },
      })
      const output = String(result.stdout ?? '') + String(result.stderr ?? '')
      assert.notEqual(result.status, 0, REVERSE_MUTATIONS[key].name + ' 竟然全绿 —— 判据对它不敏感，作废重写\n' + output)
      assert.match(output, /# fail [1-9]/, REVERSE_MUTATIONS[key].name + ' 应至少有一条断言失败\n' + output)
    })
  }
}
