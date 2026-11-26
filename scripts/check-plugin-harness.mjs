#!/usr/bin/env node
/**
 * check-plugin-harness.mjs — 0.14.4 第 0 件的最小可复跑判据。
 *
 * 正向（默认）：
 *   node scripts/check-plugin-harness.mjs
 *   期望：agents.get(worker) === undefined 时，line_list 返回该线 live=false 且不抛异常
 *   末行：PLUGIN_HARNESS: PASS (N checks)
 *
 * 反向：
 *   node scripts/check-plugin-harness.mjs --reverse-agents
 *   把夹具的 agents.get 改成恒返回假对象 -> 同一断言必须转红
 *   末行：PLUGIN_HARNESS: FAIL ...（退出码 1）
 */

import { createPluginHarness } from './lib/plugin-harness.mjs'

const args = new Set(process.argv.slice(2))
if (args.has('--help') || args.has('-h')) {
  console.log('用法: node scripts/check-plugin-harness.mjs [--reverse-agents]')
  process.exit(0)
}
const reverse = args.has('--reverse-agents')
const mode = reverse ? 'reverse-agents' : 'positive'
const checks = []

function check(name, fn) {
  try {
    const result = fn()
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
  await harness.activate()

  check('transport is memory (no real ~/.dsh sqlite)', () => harness.config?.transport === 'memory' ? true : { ok: false, detail: 'transport=' + String(harness.config?.transport) })
  check('dbPath lives under harness tmp dir', () => harness.config?.dbPath?.startsWith(harness.tmpDir) ? true : { ok: false, detail: 'dbPath=' + String(harness.config?.dbPath) + ' tmpDir=' + harness.tmpDir })
  check('line_list registered', () => harness.tools.has('line_list'))
  check('line_list exposes name/description/inputSchema/handler', () => {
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
  check('line_list invoke does not throw', () => invokeError === null ? true : { ok: false, detail: String(invokeError?.stack ?? invokeError) })
  check('line_list returns {current, lines[]}', () => Array.isArray(result?.lines) ? true : { ok: false, detail: 'lines is not an array' })

  const byLabel = new Map((result?.lines ?? []).map((line) => [line.label, line]))
  const manager = byLabel.get('manager')
  const worker = byLabel.get('worker')

  check('worker line is listed', () => worker !== undefined ? true : { ok: false, detail: 'missing worker line' })
  check('manager (live caller) live=true', () => manager?.live === true ? true : { ok: false, detail: 'manager.live=' + String(manager?.live) })
  check('worker (session not in process) live=false', () => worker?.live === false ? true : { ok: false, detail: 'worker.live=' + String(worker?.live) + ' (expected false)' })
  check('worker session was actually queried through agents.get', () => harness.agentsGetCalls.includes('sess-worker') ? true : { ok: false, detail: 'sess-worker was never passed to agents.get' })
  check('sessionProjections.snapshot(<session>, [sessionListMetadata]) was used', () => {
    const hit = harness.snapshotCalls.some((call) => call.sessionId === 'sess-manager' && call.keys.includes('sessionListMetadata'))
    return hit ? true : { ok: false, detail: JSON.stringify(harness.snapshotCalls) }
  })
  check('no warn/error log during activation + line_list', () => {
    const bad = harness.logEntries.filter((entry) => entry.level === 'warn' || entry.level === 'error')
    return bad.length === 0 ? true : { ok: false, detail: bad.map((entry) => entry.level + ': ' + entry.text).join(' | ') }
  })

  output = 'checked tool=' + (harness.tools.get('line_list') ? 'line_list' : 'none')
    + ' worker.live=' + String(worker?.live)
    + ' manager.live=' + String(manager?.live)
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
