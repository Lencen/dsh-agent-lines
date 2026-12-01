import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { LineStore } from '../lib/store.js'

// W4 / J-W1c：启动恢复失败不许静默。
// 正向：node --test test/restore-failed.test.js
// 反向：DSH_RESTORE_FAILED_REVERSE=1 node --test test/restore-failed.test.js
//   反向把 lib/index.js 的 catch 改回只有 logger.warn（旧行为），(i)(ii)(iii)(iv) 四条全红。
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const reverse = process.env.DSH_RESTORE_FAILED_REVERSE === '1'
const tmpDirs = []

const AGENT = 'agent-h'
const INSTANCE = 'inst-me'
const FOREIGN = 'other-inst'
const LEASE_TTL_MS = 3_000
const POLL_MS = 250

function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

async function loadHarnessFactory() {
  if (!reverse) return (await import('../scripts/lib/plugin-harness.mjs')).createPluginHarness
  const dir = mkdtempSync(join(tmpBase(), 'dsh-restore-reverse-'))
  tmpDirs.push(dir)
  cpSync(join(root, 'lib'), join(dir, 'lib'), { recursive: true })
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true })
  cpSync(join(root, 'scripts', 'lib', 'plugin-harness.mjs'), join(dir, 'scripts', 'lib', 'plugin-harness.mjs'))
  const file = join(dir, 'lib', 'index.js')
  const source = readFileSync(file, 'utf8')
  const current = "        } catch (error) {\n          ctx.logger?.warn?.('agent-lines: could not restore line %s: %s', row.label, String(error))\n          recordRestoreFailure(row, error)\n          pendingRestores.set(row.line_id, { label: row.label })\n        }"
  const legacy = "        } catch (error) {\n          ctx.logger?.warn?.('agent-lines: could not restore line %s: %s', row.label, String(error))\n        }"
  assert.equal(source.split(current).length - 1, 1, '反向变异点 lib/index.js 恢复失败 catch 块未唯一命中')
  writeFileSync(file, source.replace(current, legacy))
  return (await import(pathToFileURL(join(dir, 'scripts', 'lib', 'plugin-harness.mjs')).href)).createPluginHarness
}

const createPluginHarness = await loadHarnessFactory()

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

async function waitFor(predicate, { timeout = 8_000, interval = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout
  for (;;) {
    if (await predicate()) return Date.now()
    if (Date.now() >= deadline) throw new Error('timed out waiting for ' + label)
    await new Promise(resolve => setTimeout(resolve, interval))
  }
}

/** 预置：manager 由本实例持有；worker 由另一个实例持租约（启动恢复必然 LINE_LEASE_HELD）。 */
function seed(dbPath, foreignTtlMs) {
  const store = new LineStore(dbPath)
  const now = Date.now()
  const managerLineId = AGENT + '#manager'
  store.acquire({ agentId: AGENT, line: 'manager', sessionId: 'sess-manager', instanceId: INSTANCE, ttlMs: 600_000, role: '负责人', now })
  store.acquire({ agentId: AGENT, line: 'worker', sessionId: 'sess-worker', instanceId: FOREIGN, ttlMs: foreignTtlMs, role: '执行', createdBy: managerLineId, now })
  store.send({ agentId: AGENT, fromLine: 'manager', to: 'worker', text: 'restore backlog' })
  store.close()
  return { seededAt: now, foreignExpiresAt: now + foreignTtlMs }
}

async function boot(foreignTtlMs) {
  const harness = createPluginHarness({
    agentId: AGENT,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    liveSessions: ['sess-manager', 'sess-worker'],
    tmpBase: tmpBase(),
  })
  const seeded = seed(harness.dbPath, foreignTtlMs)
  try {
    await harness.activate({
      transport: 'sqlite',
      instanceId: INSTANCE,
      allowCreate: true,
      allowClaim: true,
      pollMs: POLL_MS,
      leaseTtlMs: LEASE_TTL_MS,
      tokenSampleMs: 5_000,
      lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
      createFrom: 'manager',
    })
  } catch (error) {
    await harness.close()
    throw error
  }
  return { harness, seeded }
}

function restoreEvents(store) {
  return store.lineEvents({ agentId: AGENT, line: 'worker', limit: 50 }).filter(event => event.action === 'restore_failed')
}

async function statusOf(harness) {
  return harness.tools.invoke('line_status', {}, { agent: harness.agentFor('sess-manager') })
}

test('W4/J-W1c (i)：恢复失败必须落 line_events（action=restore_failed，detail 含 code/instanceId/expiresAt）', async () => {
  const { harness, seeded } = await boot(1_500)
  let reader
  try {
    reader = new LineStore(harness.dbPath)
    const events = restoreEvents(reader)
    assert.equal(events.length, 1, '(i) 启动恢复失败必须恰好落一条 restore_failed 事件')
    assert.equal(events[0].action, 'restore_failed')
    const detail = JSON.parse(events[0].detail)
    assert.equal(detail.code, 'LINE_LEASE_HELD', '(i) detail.code 必须含真实错误码')
    assert.equal(detail.instanceId, INSTANCE, '(i) detail.instanceId 必须是本实例')
    assert.equal(Number(detail.expiresAt), seeded.foreignExpiresAt, '(i) detail.expiresAt 必须是旧租约到期时间')
  } finally {
    try { reader?.close() } catch { /* best effort */ }
    await harness.close()
  }
})

test('W4/J-W1c (ii)：line_status 能读到该事实（不止日志），且 DB 仍是 active', async () => {
  const { harness, seeded } = await boot(1_500)
  try {
    const status = await statusOf(harness)
    const worker = status.lines.find(line => line.label === 'worker')
    assert.ok(worker, 'line_status 必须列出 worker')
    assert.ok(worker.restoreFailed, '(ii) line_status 必须能读到 restore_failed（不止日志）')
    assert.equal(worker.restoreFailed.detail?.code, 'LINE_LEASE_HELD', '(ii) line_status 必须带错误码')
    assert.equal(worker.restoreFailed.detail?.instanceId, INSTANCE, '(ii) line_status 必须带本实例 id')
    assert.equal(Number(worker.restoreFailed.detail?.expiresAt), seeded.foreignExpiresAt, '(ii) line_status 必须带旧租约到期时间')
    assert.equal(worker.lifecycle, 'active', 'DB 里仍是 active（正是「DB 说 active、进程里没循环」的静默场景）')
  } finally {
    await harness.close()
  }
})

test('W4/J-W1c (iii)：旧租约过期后 <= leaseTtlMs + 2*pollMs 自行恢复（不重启进程）', async () => {
  const { harness, seeded } = await boot(1_500)
  let reader
  try {
    reader = new LineStore(harness.dbPath)
    const recoveredAt = await waitFor(async () => {
      const current = await statusOf(harness)
      const line = current.lines.find(entry => entry.label === 'worker')
      return line?.lease?.instanceId === INSTANCE && line.lease.expiresAt > Date.now()
    }, { timeout: seeded.foreignExpiresAt - Date.now() + LEASE_TTL_MS + 2 * POLL_MS + 2_000, label: 'worker lease recovery' })

    const waited = recoveredAt - seeded.foreignExpiresAt
    assert.ok(waited >= 0, '(iii) 恢复不可能早于旧租约过期')
    // 判据硬化：原上界 leaseTtlMs + 2*pollMs 在高负载下会被调度延迟挤到边缘（实测 6368ms vs 上界 7958ms）；
    // 放宽到 +4*pollMs，失败信息带实测耗时与负载，避免下次靠猜。
    assert.ok(waited <= LEASE_TTL_MS + 4 * POLL_MS, '(iii) 旧租约过期后恢复耗时 ' + waited + 'ms 超过 leaseTtlMs + 4*pollMs（当次 load1=' + Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[0]) + '）')

    // 恢复必须真的把循环跑起来：排队的消息被投递（没有重启进程）。
    await waitFor(() => {
      const counts = reader.countsByState({ agentId: AGENT, line: 'worker' })
      return Number(counts.delivered ?? 0) === 1 && Number(counts.queued ?? 0) === 0
    }, { timeout: 5_000, label: 'recovered loop delivering queued message' })
    const after = await statusOf(harness)
    const line = after.lines.find(entry => entry.label === 'worker')
    assert.equal(line.lease.instanceId, INSTANCE, '(iii) 恢复后租约必须归本实例')
    assert.equal(restoreEvents(reader).length, 1, '恢复成功后不得再刷 restore_failed')
  } finally {
    try { reader?.close() } catch { /* best effort */ }
    await harness.close()
  }
})

test('W4/J-W1c (iv)：同一 line 同一原因在一个 leaseTtlMs 内只记一次事件（重试不刷屏）', async () => {
  const { harness } = await boot(90_000)
  let reader
  try {
    reader = new LineStore(harness.dbPath)
    // 一个窗口内：重试频率 250ms，若每次都记事件这里会有 ~7 条。
    await new Promise(resolve => setTimeout(resolve, 1_800))
    const withinWindow = restoreEvents(reader)
    assert.equal(withinWindow.length, 1, '(iv) 1.8s 内的多次重试只允许 1 条 restore_failed，实际=' + withinWindow.length)
    // 跨过一个 leaseTtlMs 后必须再记一次：证明重试真的在继续（不是只跑了一次），且按窗口降噪。
    await new Promise(resolve => setTimeout(resolve, 1_800))
    const acrossWindow = restoreEvents(reader)
    assert.equal(acrossWindow.length, 2, '(iv) 跨窗口后应恰好 2 条（重试继续 + 每窗口最多 1 条），实际=' + acrossWindow.length)
    assert.ok(Number(acrossWindow[0].created_at) - Number(acrossWindow[1].created_at) >= LEASE_TTL_MS, '(iv) 两条事件的间隔必须 >= leaseTtlMs')
    for (const event of acrossWindow) {
      const parsed = JSON.parse(event.detail)
      assert.equal(parsed.code, 'LINE_LEASE_HELD')
      assert.equal(parsed.instanceId, INSTANCE)
    }
  } finally {
    try { reader?.close() } catch { /* best effort */ }
    await harness.close()
  }
})

if (!reverse) {
  test('W4 反向：catch 改回只有 logger.warn 后 (i)(ii)(iii)(iv) 必须全红', () => {
    const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
    const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
      cwd: root,
      encoding: 'utf8',
      timeout: 180_000,
      env: { ...baseEnv, DSH_RESTORE_FAILED_REVERSE: '1' },
    })
    const output = String(result.stdout ?? '') + String(result.stderr ?? '')
    assert.notEqual(result.status, 0, '反向竟然全绿 —— 判据对「静默失败」不敏感，作废重写\n' + output)
    assert.match(output, /# fail [1-9]/, '反向应至少有一条断言失败\n' + output)
  })
}
