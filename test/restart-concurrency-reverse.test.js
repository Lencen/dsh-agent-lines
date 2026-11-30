import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

// ============================================================================
// P3-B-c1 反向四件（元判据）：证明 C3 那几条判据**真的咬在锁与孤儿登记上**。
//   手法：整树复制到外置盘副本 -> 断言变异锚点唯一 -> 改副本 -> 副本里 spawn node --test。
//   纪律：副本必须落外置盘 /media/xiaoqi/数据/tmp-work（禁 /tmp 整树）；
//         每条打印 [meta] skip=<用例> ｜ copy=<副本>/lib/index.js ｜ anchor-hit=<n>；
//         父进程断言 rc!==0 且输出含 '# fail [1-9]'（否则「红了」可能只是子进程崩了）。
// ============================================================================

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const EXT_BASE = process.env.DSH_REVERSE_BASE || '/media/xiaoqi/数据/tmp-work'
const LOCAL_TMP = process.env.DSH_TEST_TMP_LOCAL || '/home/xiaoqi/.cache/dsh-test-tmp'
const target = join(ROOT, 'test', 'restart-concurrency.test.js')

function copyTree() {
  mkdirSync(EXT_BASE, { recursive: true })
  const dir = mkdtempSync(join(EXT_BASE, 'agent-lines-c3-reverse-'))
  cpSync(join(ROOT, 'lib'), join(dir, 'lib'), { recursive: true })
  cpSync(join(ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true })
  mkdirSync(join(dir, 'test'), { recursive: true })
  cpSync(target, join(dir, 'test', 'restart-concurrency.test.js'))
  return dir
}

function runMutation(mutation) {
  const dir = copyTree()
  const file = join(dir, 'lib', 'index.js')
  const source = readFileSync(file, 'utf8')
  const hits = source.split(mutation.from).length - 1
  assert.equal(hits, 1, '变异锚点必须唯一：' + mutation.name + ' anchor-hit=' + hits)
  writeFileSync(file, source.replace(mutation.from, () => mutation.to))
  const child = spawnSync(process.execPath, ['--test', 'test/restart-concurrency.test.js'], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...(() => {
        // 子进程不能再带 NODE_TEST_CONTEXT：node:test 会判「递归调用」而静默跳过全部用例（rc=0 假绿）。
        const env = { ...process.env }
        delete env.NODE_TEST_CONTEXT
        env.DSH_PLUGIN_HARNESS_TMP = LOCAL_TMP
        env.NODE_PATH = '/home/xiaoqi/DSH使用/node_modules'
        return env
      })(),
    },
  })
  const output = String(child.stdout || '') + String(child.stderr || '')
  const meta = '[meta] skip=无 ｜ copy=' + file + ' ｜ anchor-hit=1'
  console.log(meta)
  assert.notEqual(child.status, 0, mutation.name + '：副本跑了却全绿 => 判据没咬在改动上' + '\n' + meta)
  assert.match(output, /# fail [1-9]/, mutation.name + '：rc!=0 但输出没有 "# fail N"（可能是子进程崩了，不是判据红）')
  assert.match(output, new RegExp('not ok [0-9]+ - ' + mutation.expect), mutation.name + '：失败的不是预期的 ' + mutation.expect + '\n' + output.slice(-2000))
  rmSync(dir, { recursive: true, force: true })
  return { meta, output }
}

test('R-c1 删掉 restart 预约（restarting.add）-> C3-a 必红（并发会各建一个会话）', () => {
  runMutation({
    name: 'R-c1',
    from: '    restarting.add(label)\n',
    to: '    // 反向 R-c1：预约被人为删除 —— 并发两路都会走到 create\n',
    expect: 'C3-a',
  })
})

test('R-c2 删掉孤儿登记 -> C3-b 必红（已建会话无人记账）', () => {
  runMutation({
    name: 'R-c2',
    from: '      if (createdSessionId !== null) await stampRestartOrphan({ label, sessionId: createdSessionId, actor, reason, error })',
    to: '      // 反向 R-c2：孤儿登记被人为删除 —— 已建会话静默留下',
    expect: 'C3-b',
  })
})

test('R-c3 把预约挪到 create 之后 -> C3-a 必红（窗口重新打开）', () => {
  runMutation({
    name: 'R-c3',
    from: [
      '    restarting.add(label)',
      '    let createdSessionId = null',
      '    try {',
      "      const created = await ctx.sessionController.create(text === '' ? { agentPreset: config.childPreset } : { cwd: text, agentPreset: config.childPreset })",
      '      createdSessionId = String(created.sessionId)',
    ].join('\n'),
    to: [
      '    let createdSessionId = null',
      '    try {',
      "      const created = await ctx.sessionController.create(text === '' ? { agentPreset: config.childPreset } : { cwd: text, agentPreset: config.childPreset })",
      '      createdSessionId = String(created.sessionId)',
      '      restarting.add(label)',
      '      // 反向 R-c3：预约被人为挪到 create 之后 —— 孤儿窗口重新打开',
    ].join('\n'),
    expect: 'C3-a',
  })
})

test('R-c4 删掉 finally 里的释放 -> C3-c 必红（该线永久 LINE_REBIND_BUSY）', () => {
  runMutation({
    name: 'R-c4',
    from: [
      '    } finally {',
      '      restarting.delete(label)',
      '    }',
    ].join('\n'),
    to: [
      '    } finally {',
      '      // 反向 R-c4：finally 释放被人为删除 —— 失败一次就锁死',
      '    }',
    ].join('\n'),
    expect: 'C3-c',
  })
})
