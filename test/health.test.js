import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { LineStore } from '../lib/store.js'

// W5 / J-W3 / J-W3b / J-W4a / J-W1a：谓词-2 与 line_list 派生字段（工具层，零迁移）。
// 正向：node --test test/health.test.js
// 反向（三种旧行为都必须转红）：
//   DSH_HEALTH_REVERSE=1 node --test test/health.test.js   # stalled 改回 !live
//   DSH_HEALTH_REVERSE=2 node --test test/health.test.js   # leaseLive 改回 store 的 lease.live（只判过期）
//   DSH_HEALTH_REVERSE=3 node --test test/health.test.js   # stalledForMs 用 last_seen 当基准
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const reverseMode = process.env.DSH_HEALTH_REVERSE || ''
const tmpDirs = []

const AGENT = 'agent-w'
const SELF = 'inst-self'
const HEALTH_VALUES = ['ok', 'idle', 'stalled', 'hibernating']

function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

const REVERSE_MUTATIONS = {
  1: {
    name: 'stalled 改回 !live',
    from: '          const stalled = !leaseLive && pending > 0 && !hibernating',
    to: '          const stalled = !live && pending > 0 && !hibernating',
  },
  2: {
    name: 'leaseLive 改回 store 的 lease.live（只判 expires_at）',
    from: '          const leaseLive = leaseLiveOf(line, now, config.instanceId)',
    to: '          const leaseLive = line.lease !== null && line.lease !== undefined && line.lease.live === true',
  },
  3: {
    name: 'stalledForMs 用 last_seen 当基准',
    from: '          if (!hibernating) {\n            const hasLease = line.lease !== null && line.lease !== undefined\n            const hasActivity = line.lastActivityAt !== null && line.lastActivityAt !== undefined\n            const base = Math.max(hasLease ? Number(line.lease.expiresAt) : 0, hasActivity ? Number(line.lastActivityAt) : 0)\n            view.stalledForMs = (hasLease || hasActivity) ? Math.max(0, now - base) : null\n          }',
    to: '          if (!hibernating) {\n            view.stalledForMs = Math.max(0, now - Number(line.last_seen ?? 0))\n          }',
  },
}

async function loadHarnessFactory() {
  if (reverseMode === '') return (await import('../scripts/lib/plugin-harness.mjs')).createPluginHarness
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
  return (await import(pathToFileURL(join(dir, 'scripts', 'lib', 'plugin-harness.mjs')).href)).createPluginHarness
}

const createPluginHarness = await loadHarnessFactory()

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

/** 夹具：覆盖三种「无有效租约」+ 有效租约 + hibernating + 纯 idle（无租约无活动）。 */
function seed(dbPath) {
  const store = new LineStore(dbPath)
  const now = Date.now()
  const pending = (label, text) => store.send({ agentId: AGENT, fromLine: 'manager', to: label, text })

  // 本实例的 manager（激活时会被插件自己 acquire，这里只保证行存在）
  store.acquire({ agentId: AGENT, line: 'manager', sessionId: 'sess-manager', instanceId: SELF, ttlMs: 600_000, now })
  // (a) 无 lease 行：acquire 后 release，行保留、租约删除
  store.acquire({ agentId: AGENT, line: 'no-lease', sessionId: 'sess-nolease', instanceId: 'seed', ttlMs: 60_000, now })
  store.release({ agentId: AGENT, line: 'no-lease', instanceId: 'seed', now })
  pending('no-lease', 'q-no-lease')
  // (b) expires_at <= now
  store.acquire({ agentId: AGENT, line: 'expired', sessionId: 'sess-expired', instanceId: SELF, ttlMs: 30_000, now: now - 40_000 })
  pending('expired', 'q-expired')
  // (c) lease 行存在且未过期，但 instance_id 是别的实例
  store.acquire({ agentId: AGENT, line: 'foreign', sessionId: 'sess-liveworker', instanceId: 'other-inst', ttlMs: 60_000, now })
  pending('foreign', 'q-foreign')
  // 有效租约：本实例、未过期
  store.acquire({ agentId: AGENT, line: 'alive', sessionId: 'sess-manager', instanceId: SELF, ttlMs: 60_000, now })
  pending('alive', 'q-alive')
  // hibernating：主动休眠不算 stalled，且不得输出 stalledForMs
  store.acquire({ agentId: AGENT, line: 'dormant', sessionId: 'sess-dormant', instanceId: SELF, ttlMs: 60_000, now })
  pending('dormant', 'q-dormant')
  store.setLifecycle({ agentId: AGENT, line: 'dormant', lifecycle: 'hibernating', now })
  // idle：无租约、无消息、Session 不在进程中
  store.acquire({ agentId: AGENT, line: 'ghost', sessionId: 'sess-ghost', instanceId: 'seed', ttlMs: 60_000, now })
  store.release({ agentId: AGENT, line: 'ghost', instanceId: 'seed', now })
  store.close()
}

async function boot() {
  const harness = createPluginHarness({
    agentId: AGENT,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    liveSessions: ['sess-manager', 'sess-liveworker'],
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
      leaseTtlMs: 30_000,
      lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
      createFrom: 'manager',
    })
  } catch (error) {
    await harness.close()
    throw error
  }
  return harness
}

test('W5/J-W3/J-W3b/J-W4a：(i)~（v）line_list 派生字段与谓词-2', async () => {
  const harness = await boot()
  try {
    const result = await harness.tools.invoke('line_list', {}, { agent: harness.agentFor('sess-manager') })
    const byLabel = new Map(result.lines.map(line => [line.label, line]))
    const expectedLabels = ['manager', 'no-lease', 'expired', 'foreign', 'alive', 'dormant', 'ghost']
    for (const label of expectedLabels) assert.ok(byLabel.has(label), 'line_list 缺少夹具线 ' + label)

    const foreign = byLabel.get('foreign')
    // (i) 先钉谓词-2 本身：lease 行未过期但 instance_id 是别的实例 => leaseLive 必须为 false。
    // 反向②（改回 store 的 lease.live，只判 expires_at）在这里转红。
    assert.equal(foreign.lease.live, true, 'store 的 lease.live 只看 expires_at，此处应为 true（陷阱）')
    assert.equal(foreign.leaseLive, false, '(i) foreign：instance_id 是别的实例 => leaseLive 必须为 false（不能用 store 的 lease.live）')

    // (ii) 同夹具下 live（谓词-1）=true，而 stalled 仍为 true —— 证明用的是谓词-2。
    // 反向①（stalled 改回 !live）在这里转红。
    assert.equal(foreign.live, true, '(ii) foreign 线的 Session 必须在进程里（live=true）')
    assert.equal(foreign.stalled, true, '(ii) live=true 且 stalled=true 是合法组合；用 !live 判停摆会漏')

    // (i) 三种「无有效租约」+ pending>0 => stalled=true 且 health='stalled'
    for (const label of ['no-lease', 'expired', 'foreign']) {
      const line = byLabel.get(label)
      assert.ok(line.pending > 0, label + ' 夹具必须 pending>0')
      assert.equal(line.leaseLive, false, '(i) ' + label + ' 无有效租约 => leaseLive=false')
      assert.equal(line.stalled, true, '(i) ' + label + ' 无有效租约 + pending>0 必须 stalled=true')
      assert.equal(line.health, 'stalled', '(i) ' + label + ' health 必须是 stalled')
    }

    // (iii) 有效租约（本实例、未过期）+ pending>0 => stalled=false 且 health ∈ {ok, idle}
    const alive = byLabel.get('alive')
    assert.ok(alive.pending > 0, 'alive 夹具必须 pending>0')
    assert.equal(alive.leaseLive, true, '(iii) 本实例有效租约 => leaseLive=true')
    assert.equal(alive.stalled, false, '(iii) 有效租约 + pending>0 不得判停摆')
    assert.ok(['ok', 'idle'].includes(alive.health), '(iii) health 必须 ∈ {ok, idle}，实际=' + alive.health)

    // (iv) health 四值闭集互斥；hibernating 时 stalled=false 且不得输出 stalledForMs（A10）
    const values = new Set(result.lines.map(line => line.health))
    for (const value of values) assert.ok(HEALTH_VALUES.includes(value), '(iv) health 出现闭集外的值: ' + value)
    assert.deepEqual([...values].sort(), [...HEALTH_VALUES].sort(), '(iv) 夹具必须覆盖四值闭集')
    const dormant = byLabel.get('dormant')
    assert.equal(dormant.health, 'hibernating', '(iv) hibernating 线 health 必须是 hibernating')
    assert.equal(dormant.stalled, false, '(iv) A10：hibernating 不得 stalled=true')
    assert.equal(Object.hasOwn(dormant, 'stalledForMs'), false, '(iv) A10：hibernating 不得输出 stalledForMs 字段（缺失，不是 0）')

    // (v) stalledForMs = now - max(lease.expiresAt, lastActivityAt)，两者都无则 null，且不得为负
    const nowAfter = Date.now()
    for (const label of expectedLabels) {
      if (label === 'dormant') continue
      const line = byLabel.get(label)
      const hasLease = line.lease !== null && line.lease !== undefined
      const hasActivity = line.lastActivityAt !== null && line.lastActivityAt !== undefined
      if (!hasLease && !hasActivity) {
        assert.equal(line.stalledForMs, null, '(v) ' + label + ' 既无租约也无活动 => stalledForMs 必须为 null')
        continue
      }
      const expected = Math.max(0, nowAfter - Math.max(hasLease ? Number(line.lease.expiresAt) : 0, hasActivity ? Number(line.lastActivityAt) : 0))
      assert.equal(Number.isFinite(line.stalledForMs), true, '(v) ' + label + ' stalledForMs 必须是有限数')
      assert.ok(line.stalledForMs >= 0, '(v) ' + label + ' stalledForMs 不得为负，实际=' + line.stalledForMs)
      assert.ok(Math.abs(line.stalledForMs - expected) <= 1_500, '(v) ' + label + ' stalledForMs=' + line.stalledForMs + ' 期望≈' + expected)
    }
    // 反向③的定点：expired 的 last_seen 是 40s 前，若用 last_seen 当基准会得到 ~40000ms 而不是 ~0。
    const expired = byLabel.get('expired')
    assert.ok(expired.stalledForMs <= 1_500, '(v) expired 有 lastActivityAt≈now，stalledForMs 必须≈0；用 last_seen 会变成 ~40000')
    assert.equal(byLabel.get('ghost').stalledForMs, null, '(v) ghost 无租约无活动 => null（last_seen 有值也不得使用）')
  } finally {
    await harness.close()
  }
})

if (reverseMode === '') {
  for (const key of ['1', '2', '3']) {
    test('W5 反向' + key + '：' + REVERSE_MUTATIONS[key].name + ' 后判据必须红', () => {
      const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
      const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
        cwd: root,
        encoding: 'utf8',
        timeout: 180_000,
        env: { ...baseEnv, DSH_HEALTH_REVERSE: key },
      })
      const output = String(result.stdout ?? '') + String(result.stderr ?? '')
      assert.notEqual(result.status, 0, '反向' + key + ' 竟然全绿 —— 判据对「' + REVERSE_MUTATIONS[key].name + '」不敏感，作废重写\n' + output)
      assert.match(output, /# fail [1-9]/, '反向' + key + ' 应至少有一条断言失败\n' + output)
    })
  }
}
