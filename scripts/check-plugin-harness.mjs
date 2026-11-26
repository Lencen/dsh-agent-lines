#!/usr/bin/env node
/**
 * check-plugin-harness.mjs — 0.14.4 第 0 件的最小可复跑判据。
 *
 * 三种形态，用途不同：
 *
 *   正向（验收命令，随 npm test）：
 *     node scripts/check-plugin-harness.mjs
 *     期望：agents.get(worker) === undefined 时，line_list 返回该线 live=false 且不抛异常；
 *           另含两个注入面的正向 check（投递一次且只一次 / 启动恢复失败可控）。
 *     末行：PLUGIN_HARNESS: PASS (N checks)，退出码 0
 *
 *   反向（手工演练，不进 npm test）：
 *     node scripts/check-plugin-harness.mjs --reverse-agents
 *     把夹具的 agents.get 改成恒返回假对象 -> 同一断言必须转红
 *     末行：PLUGIN_HARNESS: FAIL ...（退出码 1）
 *     反向故意不进 npm test：npm test 只跑正向（本命令 + test/ 下的 in-process 断言），
 *     反向作为「判据不会恒绿」的手工演练证据保留。
 *
 *   in-process 断言：
 *     node --test test/harness-selftest.test.js
 *     同一条正向判据在 node:test 下的断言形态（含注入面的正向断言）。
 *
 * 参数 fail-closed（C17）：未知参数 -> exit 3 且不打印 PASS/FAIL；--help 只打印用法、不跑任何检查。
 */

import { createPluginHarness } from './lib/plugin-harness.mjs'
import { LineStore } from '../lib/store.js'
import { guardArgs } from './lib/args-guard.mjs'

const argv = guardArgs({
  script: 'check-plugin-harness.mjs',
  known: ['--reverse-agents'],
  description: '0.14.4 第 0 件 plugin-harness 夹具最小可复跑判据（正向随 npm test；--reverse-agents 为手工演练）',
  examples: [
    'node scripts/check-plugin-harness.mjs',
    'node scripts/check-plugin-harness.mjs --reverse-agents',
  ],
  argHelp: {
    '--reverse-agents': '反向演练：agents.get 恒返回假对象，判据必须转红（不进 npm test）',
  },
})
const reverse = argv.includes('--reverse-agents')
const mode = reverse ? 'reverse-agents' : 'positive'
const checks = []

async function check(name, fn) {
  try {
    const result = await fn()
    if (result === true) {
      checks.push({ name, ok: true, detail: '' })
    } else if (result && typeof result === 'object' && result.ok === true) {
      checks.push({ name, ok: true, detail: result.detail ?? '' })
    } else {
      const detail = result && typeof result === 'object' ? String(result.detail ?? '') : String(result)
      checks.push({ name, ok: false, detail })
    }
  } catch (error) {
    checks.push({ name, ok: false, detail: 'threw: ' + (error?.stack ?? String(error)) })
  }
}

const PROBE_AGENT = 'harness'
const PROBE_INSTANCE = 'harness-inst'

/**
 * 注入面 ② 的正向探针：sqlite 库 + 两条「只在 DB 里、不在 config.lines 里」的恢复线。
 * 两条线都只留 lines 行、不留租约 —— 不注入时 acquire 本来会成功，失败只可能来自注入，
 * 所以「worker 有一条 restore_failed 且 code=LINE_LEASE_LOST」不是恒红量。
 */
async function restoreInjectionProbe() {
  const probe = createPluginHarness({
    agentId: PROBE_AGENT,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    liveSessions: ['sess-manager'],
    failAcquireFor: { line: 'worker', code: 'LINE_LEASE_LOST', times: 1 },
    tmpBase: process.env.DSH_PLUGIN_HARNESS_TMP,
  })
  let reader
  try {
    const seed = new LineStore(probe.dbPath)
    const now = Date.now()
    try {
      for (const label of ['worker', 'helper']) {
        seed.acquire({
          agentId: PROBE_AGENT,
          line: label,
          sessionId: 'sess-' + label,
          instanceId: 'seed-holder',
          ttlMs: 60_000,
          createdBy: PROBE_AGENT + '#manager',
          now,
        })
        seed.release({ agentId: PROBE_AGENT, line: label, instanceId: 'seed-holder', now })
      }
    } finally {
      seed.close()
    }
    await probe.activate({
      transport: 'sqlite',
      instanceId: PROBE_INSTANCE,
      allowCreate: true,
      allowClaim: false,
      pollMs: 60_000,
      tokenSampleMs: 600_000,
      lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
      createFrom: 'manager',
    })
    reader = new LineStore(probe.dbPath)
    const restoreEvents = (label) => reader.lineEvents({ agentId: PROBE_AGENT, line: label, limit: 50 })
      .filter((event) => event.action === 'restore_failed')
    const status = await probe.tools.invoke('line_status', {}, { agent: probe.agentFor('sess-manager') })
    return {
      workerRestoreEvents: restoreEvents('worker'),
      helperRestoreEvents: restoreEvents('helper'),
      status,
      injections: [...probe.restoreAcquireFailures],
      remaining: probe.acquireInjectionRemaining,
    }
  } finally {
    try { reader?.close() } catch { /* best effort */ }
    await probe.close()
  }
}

let harness
let output = ''
let activationError = null
let invokeError = null

try {
  harness = createPluginHarness({
    lines: [
      { label: 'manager', sessionId: 'sess-manager', role: '负责人' },
      { label: 'worker', sessionId: 'sess-worker', role: '执行' },
    ],
    liveSessions: ['sess-manager'],
    // 反向：agents.get 恒返回假对象，worker 也会被当成 live。
    agentsGet: reverse ? 'always' : 'live',
    tmpBase: process.env.DSH_PLUGIN_HARNESS_TMP,
  })
  // 投递观测要看得到投递循环：轮询间隔调到下限 100ms（不改插件语义，只改夹具时序）。
  await harness.activate({ pollMs: 100 })

  await check('transport is memory (no real ~/.dsh sqlite)', () => harness.config?.transport === 'memory' ? true : { ok: false, detail: 'transport=' + String(harness.config?.transport) })
  await check('dbPath lives under harness tmp dir', () => harness.config?.dbPath?.startsWith(harness.tmpDir) ? true : { ok: false, detail: 'dbPath=' + String(harness.config?.dbPath) + ' tmpDir=' + harness.tmpDir })
  await check('line_list registered', () => harness.tools.has('line_list'))
  await check('line_list exposes name/description/inputSchema/handler', () => {
    const tool = harness.tools.get('line_list')
    return tool !== undefined
      && tool.name === 'line_list'
      && typeof tool.description === 'string' && tool.description.length > 0
      && tool.inputSchema?.type === 'object'
      && typeof tool.handler === 'function'
  })

  let result
  try {
    result = await harness.tools.invoke('line_list', {}, { agent: harness.agentFor('sess-manager') })
  } catch (error) {
    invokeError = error
  }
  await check('line_list invoke does not throw', () => invokeError === null ? true : { ok: false, detail: String(invokeError?.stack ?? invokeError) })
  await check('line_list returns {current, lines[]}', () => Array.isArray(result?.lines) ? true : { ok: false, detail: 'lines is not an array' })

  const byLabel = new Map((result?.lines ?? []).map((line) => [line.label, line]))
  const manager = byLabel.get('manager')
  const worker = byLabel.get('worker')

  await check('worker line is listed', () => worker !== undefined ? true : { ok: false, detail: 'missing worker line' })
  await check('manager (live caller) live=true', () => manager?.live === true ? true : { ok: false, detail: 'manager.live=' + String(manager?.live) })
  await check('worker (session not in process) live=false', () => worker?.live === false ? true : { ok: false, detail: 'worker.live=' + String(worker?.live) + ' (expected false)' })
  await check('worker session was actually queried through agents.get', () => harness.agentsGetCalls.includes('sess-worker') ? true : { ok: false, detail: 'sess-worker was never passed to agents.get' })
  await check('sessionProjections.snapshot(<session>, [sessionListMetadata]) was used', () => {
    const hit = harness.snapshotCalls.some((call) => call.sessionId === 'sess-manager' && call.keys.includes('sessionListMetadata'))
    return hit ? true : { ok: false, detail: JSON.stringify(harness.snapshotCalls) }
  })
  await check('no warn/error log during activation + line_list', () => {
    const bad = harness.logEntries.filter((entry) => entry.level === 'warn' || entry.level === 'error')
    return bad.length === 0 ? true : { ok: false, detail: bad.map((entry) => entry.level + ': ' + entry.text).join(' | ') }
  })

  // ---- 注入面 ①：投递一次且只一次 ----
  const sent = await harness.tools.invoke('line_send', { to: 'worker', text: 'harness delivery probe' }, { agent: harness.agentFor('sess-manager') })
  let deliveryReceipt = null
  let deliveryError = null
  try {
    deliveryReceipt = await harness.assertDeliveredExactlyOnce(sent.id, { timeoutMs: 5_000, settleMs: 300 })
  } catch (error) {
    deliveryError = error
  }
  await check('line_send message delivered to the target Session exactly once (observed via sessionController.prompt)', () => {
    if (deliveryError !== null) return { ok: false, detail: String(deliveryError?.message ?? deliveryError) }
    const record = harness.deliveries.find((entry) => entry.messageId === sent.id)
    if (record === undefined) return { ok: false, detail: 'no delivery record for ' + sent.id + ' (' + JSON.stringify(harness.deliveries) + ')' }
    if (record.sessionId !== 'sess-worker') return { ok: false, detail: 'delivered to ' + String(record.sessionId) + ' (expected sess-worker)' }
    if (deliveryReceipt?.deliveries !== 1) return { ok: false, detail: JSON.stringify(deliveryReceipt) }
    return true
  })
  await check('deliveryCount(unknown)=0 and assertDeliveredExactlyOnce throws for an undelivered id (assertion is not always-green)', async () => {
    const ghost = 'msg-never-sent-by-harness'
    if (harness.deliveryCount(ghost) !== 0) return { ok: false, detail: 'deliveryCount(unknown)=' + harness.deliveryCount(ghost) }
    try {
      await harness.assertDeliveredExactlyOnce(ghost, { timeoutMs: 150, settleMs: 0 })
      return { ok: false, detail: 'assertDeliveredExactlyOnce did not throw for an undelivered id' }
    } catch {
      return true
    }
  })

  // ---- 注入面 ②：启动恢复 acquire 失败可控 ----
  let restoreProbe = null
  let restoreProbeError = null
  try {
    restoreProbe = await restoreInjectionProbe()
  } catch (error) {
    restoreProbeError = error
  }
  await check('failAcquireFor makes the startup restore acquire fail with the injected code (restore_failed recorded)', () => {
    if (restoreProbeError !== null) return { ok: false, detail: String(restoreProbeError?.stack ?? restoreProbeError) }
    if (restoreProbe.workerRestoreEvents.length !== 1) {
      return { ok: false, detail: 'worker restore_failed events=' + restoreProbe.workerRestoreEvents.length }
    }
    const detail = JSON.parse(restoreProbe.workerRestoreEvents[0].detail)
    if (detail.code !== 'LINE_LEASE_LOST') return { ok: false, detail: 'detail.code=' + String(detail.code) }
    if (detail.instanceId !== PROBE_INSTANCE) return { ok: false, detail: 'detail.instanceId=' + String(detail.instanceId) }
    if (restoreProbe.injections.length !== 1) return { ok: false, detail: 'injections=' + JSON.stringify(restoreProbe.injections) }
    if (restoreProbe.remaining !== 0) return { ok: false, detail: 'times:1 用尽后 remaining 应为 0，实际=' + String(restoreProbe.remaining) }
    return true
  })
  await check('failAcquireFor only touches the restore path (helper restored, manager lease untouched, single injection)', () => {
    if (restoreProbeError !== null) return { ok: false, detail: String(restoreProbeError?.stack ?? restoreProbeError) }
    if (restoreProbe.helperRestoreEvents.length !== 0) {
      return { ok: false, detail: 'helper got ' + restoreProbe.helperRestoreEvents.length + ' restore_failed event(s)' }
    }
    const lineOf = (label) => restoreProbe.status.lines.find((line) => line.label === label)
    const helper = lineOf('helper')
    const managerLine = lineOf('manager')
    const workerLine = lineOf('worker')
    if (helper?.lease?.instanceId !== PROBE_INSTANCE) return { ok: false, detail: 'helper.lease=' + JSON.stringify(helper?.lease) }
    if (managerLine?.lease?.instanceId !== PROBE_INSTANCE) return { ok: false, detail: 'manager.lease=' + JSON.stringify(managerLine?.lease) }
    if (workerLine?.restoreFailed?.detail?.code !== 'LINE_LEASE_LOST') return { ok: false, detail: 'worker.restoreFailed=' + JSON.stringify(workerLine?.restoreFailed) }
    return true
  })

  output = 'checked tool=' + (harness.tools.get('line_list') ? 'line_list' : 'none')
    + ' worker.live=' + String(worker?.live)
    + ' manager.live=' + String(manager?.live)
    + ' delivered=' + String(deliveryReceipt?.deliveries ?? 'none')
    + ' restoreInjected=' + String(restoreProbe?.injections?.length ?? 'n/a')
} catch (error) {
  activationError = error
} finally {
  if (harness !== undefined) {
    try { await harness.close() } catch (error) { console.error('harness close failed:', error) }
  }
}

const failed = checks.filter((entry) => !entry.ok)
for (const entry of checks) {
  console.log((entry.ok ? 'ok   ' : 'FAIL ') + entry.name + (entry.detail === '' ? '' : ' — ' + entry.detail))
}
if (output !== '') console.log(output)
if (activationError !== null) {
  console.log('activation threw: ' + String(activationError?.stack ?? activationError))
}

if (reverse) {
  // 反向命令必须转红并以非 0 退出；若反向竟然全绿，说明夹具造不出「会话不在」。
  if (activationError !== null) {
    console.log('PLUGIN_HARNESS: FAIL (' + mode + ', activation threw: ' + String(activationError?.message ?? activationError) + ')')
  } else if (failed.length === 0) {
    console.log('PLUGIN_HARNESS: FAIL (' + mode + ', 0 failed / ' + checks.length + ' checks — fixture did not turn red)')
  } else {
    console.log('PLUGIN_HARNESS: FAIL (' + mode + ', ' + failed.length + ' failed / ' + checks.length + ' checks): ' + failed.map((entry) => entry.name + (entry.detail === '' ? '' : ' [' + entry.detail + ']')).join('; '))
  }
  process.exitCode = 1
} else {
  if (activationError !== null) {
    console.log('PLUGIN_HARNESS: FAIL (' + mode + ', activation threw: ' + String(activationError?.message ?? activationError) + ')')
    process.exitCode = 1
  } else if (failed.length > 0) {
    console.log('PLUGIN_HARNESS: FAIL (' + mode + ', ' + failed.length + ' failed / ' + checks.length + ' checks): ' + failed.map((entry) => entry.name).join('; '))
    process.exitCode = 1
  } else {
    console.log('PLUGIN_HARNESS: PASS (' + checks.length + ' checks)')
  }
}
