import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createPluginHarness } from '../scripts/lib/plugin-harness.mjs'
import { LineStore } from '../lib/store.js'

// W1 判据：工具级 harness 是 0.14.4 全部工具级判据的唯一运行处。
// 正向随 npm test 回归；反向是手工演练：node scripts/check-plugin-harness.mjs --reverse-agents
// （反向故意不放在本文件里 —— 否则反向会跟着 npm test 一起跑，验收命令就不再是纯正向。）
// 自检必须「能红能绿」——恒绿的自检等于没有自检（施工单 §2 W1 反向用例）。
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const checkScript = join(root, 'scripts', 'check-plugin-harness.mjs')

function runCheck(extraArgs = []) {
  return spawnSync(process.execPath, [checkScript, ...extraArgs], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120_000,
  })
}

async function withHarness(options = {}, activateOptions = {}) {
  const harness = createPluginHarness(options)
  await harness.activate(activateOptions)
  return harness
}

/** 只留 lines 行、不留租约：不注入时 acquire 本来会成功，失败只可能来自注入。 */
function seedRestoreLines(dbPath, agentId, labels) {
  const store = new LineStore(dbPath)
  const now = Date.now()
  try {
    for (const label of labels) {
      store.acquire({
        agentId,
        line: label,
        sessionId: 'sess-' + label,
        instanceId: 'seed-holder',
        ttlMs: 60_000,
        createdBy: agentId + '#manager',
        now,
      })
      store.release({ agentId, line: label, instanceId: 'seed-holder', now })
    }
  } finally {
    store.close()
  }
}

/** 启动一个 sqlite 夹具，DB 里预置 worker/helper 两条「动态线」行，返回恢复结果。 */
async function bootRestoreProbe({ agentId, instanceId, labels, failAcquireFor }) {
  const harness = createPluginHarness({
    agentId,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    liveSessions: ['sess-manager'],
    ...(failAcquireFor === undefined ? {} : { failAcquireFor }),
  })
  let reader
  try {
    seedRestoreLines(harness.dbPath, agentId, labels)
    await harness.activate({
      transport: 'sqlite',
      instanceId,
      allowCreate: true,
      allowClaim: false,
      pollMs: 60_000,
      tokenSampleMs: 600_000,
      lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
      createFrom: 'manager',
    })
    reader = new LineStore(harness.dbPath)
    const restoreEvents = (label) => reader.lineEvents({ agentId, line: label, limit: 50 })
      .filter((event) => event.action === 'restore_failed')
    const status = await harness.tools.invoke('line_status', {}, { agent: harness.agentFor('sess-manager') })
    return {
      events: Object.fromEntries(labels.map((label) => [label, restoreEvents(label)])),
      status,
      injections: [...harness.restoreAcquireFailures],
      remaining: harness.acquireInjectionRemaining,
    }
  } finally {
    try { reader?.close() } catch { /* best effort */ }
    await harness.close()
  }
}

test('harness 能离线激活插件并注册 line_list', async () => {
  const harness = await withHarness({})
  try {
    assert.equal(harness.config?.transport, 'memory', '必须用 memory transport，不得碰真实库')
    assert.ok(harness.config?.dbPath?.startsWith(harness.tmpDir), 'dbPath 必须在夹具临时目录内')
    assert.ok(harness.tools.has('line_list'), 'line_list 未被注册')
    const tool = harness.tools.get('line_list')
    assert.equal(typeof tool.handler, 'function')
    assert.equal(tool.inputSchema?.type, 'object')
  } finally {
    await harness.close()
  }
})

test('agents.get 可控：live 由夹具决定，改坏后必须翻转', async () => {
  const live = await withHarness({ liveSessions: ['sess-manager'], agentsGet: 'live' })
  try {
    const result = await live.tools.invoke('line_list', {}, { agent: live.agentFor('sess-manager') })
    const worker = result.lines.find((line) => line.label === 'worker')
    assert.ok(worker, '夹具线 worker 缺失')
    assert.equal(worker.live, false, 'worker 应被判为会话不在本进程')
    assert.ok(live.agentsGetCalls.includes('sess-worker'), 'live 判定必须真的走 agents.get')
  } finally {
    await live.close()
  }

  const always = await withHarness({ liveSessions: ['sess-manager'], agentsGet: 'always' })
  try {
    const result = await always.tools.invoke('line_list', {}, { agent: always.agentFor('sess-manager') })
    const worker = result.lines.find((line) => line.label === 'worker')
    assert.equal(worker.live, true, '改成恒返回对象后 worker 必须变 live=true（证明夹具不是恒真）')
  } finally {
    await always.close()
  }
})

test('自检脚本正向必须绿（PASS 且 rc=0，check 数 >= 14）', () => {
  const result = runCheck()
  assert.equal(result.status, 0, '正向自检应为 rc=0，实际=' + result.status + '\n' + result.stdout + result.stderr)
  const match = /PLUGIN_HARNESS: PASS \((\d+) checks\)/.exec(String(result.stdout))
  assert.ok(match, '正向末行必须是 PLUGIN_HARNESS: PASS (N checks)\n' + result.stdout)
  assert.ok(Number(match[1]) >= 14, '正向 check 数应 >= 14，实际=' + match[1])
})

test('注入面①：内存传输能观测到一次投递，且断言对未投递消息会红', async () => {
  const harness = await withHarness({}, { pollMs: 100 })
  try {
    assert.equal(harness.deliveryObservationAvailable, true, '投递观测不可用')
    const sent = await harness.tools.invoke(
      'line_send',
      { to: 'worker', text: 'selftest delivery probe' },
      { agent: harness.agentFor('sess-manager') },
    )
    const receipt = await harness.assertDeliveredExactlyOnce(sent.id, { timeoutMs: 5_000, settleMs: 300 })
    assert.equal(receipt.deliveries, 1, '同一条消息必须恰好交付一次')
    assert.equal(harness.deliveryCount(sent.id), 1)
    const record = harness.deliveries.find((entry) => entry.messageId === sent.id)
    assert.ok(record, 'deliveries 里没有该消息的记录：' + JSON.stringify(harness.deliveries))
    assert.equal(record.sessionId, 'sess-worker', '投递目标必须是 worker 线的 Session')
    assert.equal(record.attempt, 1, '首次投递的 attempt 应为 1')

    // 不是恒绿：不存在的消息必须 0 次且断言抛错。
    assert.equal(harness.deliveryCount('msg-never-sent'), 0)
    await assert.rejects(
      harness.assertDeliveredExactlyOnce('msg-never-sent', { timeoutMs: 150, settleMs: 0 }),
      /waiting for delivery of msg-never-sent/,
    )
  } finally {
    await harness.close()
  }
})

test('注入面②：failAcquireFor 让启动恢复 acquire 失败可控，且只影响恢复路径', async () => {
  const injected = await bootRestoreProbe({
    agentId: 'harness-probe',
    instanceId: 'probe-inst',
    labels: ['worker', 'helper'],
    failAcquireFor: { line: 'worker', code: 'LINE_LEASE_LOST', times: 1 },
  })
  assert.equal(injected.events.worker.length, 1, '注入线的启动恢复必须恰好落一条 restore_failed')
  const detail = JSON.parse(injected.events.worker[0].detail)
  assert.equal(detail.code, 'LINE_LEASE_LOST', 'restore_failed.detail.code 必须是注入的 code')
  assert.equal(detail.instanceId, 'probe-inst')
  assert.equal(injected.events.helper.length, 0, '未被注入的恢复线不得出现 restore_failed')
  assert.equal(injected.injections.length, 1, 'times:1 只允许注入一次')
  assert.equal(injected.remaining, 0, 'times:1 用尽后 remaining 应为 0')
  const injectedHelper = injected.status.lines.find((line) => line.label === 'helper')
  assert.equal(injectedHelper?.lease?.instanceId, 'probe-inst', '未注入的线必须正常拿到租约（恢复成功）')
  const injectedWorker = injected.status.lines.find((line) => line.label === 'worker')
  assert.equal(injectedWorker?.restoreFailed?.detail?.code, 'LINE_LEASE_LOST', 'line_status 必须能读到注入的失败码')

  // 默认关闭：同样的库、同样的线，不配置 failAcquireFor 时不得凭空失败。
  const control = await bootRestoreProbe({
    agentId: 'harness-control',
    instanceId: 'control-inst',
    labels: ['worker', 'helper'],
  })
  assert.equal(control.injections.length, 0, '默认关闭时不得有任何注入')
  assert.equal(control.events.worker.length, 0, '默认关闭时 worker 不得出现 restore_failed')
  assert.equal(control.events.helper.length, 0, '默认关闭时 helper 不得出现 restore_failed')
  for (const label of ['worker', 'helper']) {
    const line = control.status.lines.find((entry) => entry.label === label)
    assert.equal(line?.lease?.instanceId, 'control-inst', label + ' 必须在默认配置下正常恢复')
  }
})
