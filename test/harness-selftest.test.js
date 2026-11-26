import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createPluginHarness } from '../scripts/lib/plugin-harness.mjs'

// W1 判据：工具级 harness 是 0.14.4 全部工具级判据的唯一运行处。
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

async function withHarness(options) {
  const harness = createPluginHarness(options)
  await harness.activate()
  return harness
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

test('自检脚本正向必须绿（PASS 且 rc=0）', () => {
  const result = runCheck()
  assert.equal(result.status, 0, '正向自检应为 rc=0，实际=' + result.status + '\n' + result.stdout + result.stderr)
  assert.match(result.stdout, /PLUGIN_HARNESS: PASS \(12 checks\)/)
})

test('自检脚本反向必须红（改坏 agents.get 后 rc!=0），证明判据不是恒绿', () => {
  const result = runCheck(['--reverse-agents'])
  assert.notEqual(result.status, 0, '反向自检竟然 rc=0 —— 判据对「会话不在」不敏感，作废重写')
  assert.match(result.stdout, /PLUGIN_HARNESS: FAIL \(reverse-agents/)
})

