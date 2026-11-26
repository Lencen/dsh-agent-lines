import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// J-W5（0.14.5 D49）：token 样本去重签名必须含 turns/steps。
// 背景：旧签名只比 5 个 token 计数；turns 在涨、token 计数未变的时段不写样本 ->
//       该线的"活跃样本"缺失 -> health 判定报 unavailable（会把活线误判）。
// 正向：node --test test/health-token-sample.test.js
// 反向：DSH_TOKEN_SAMPLE_REVERSE=1 node --test test/health-token-sample.test.js
//       把签名里的 turns 去掉，J-W5 必须转红（正向跑法会自动做这条自测）。
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const reverseMode = process.env.DSH_TOKEN_SAMPLE_REVERSE || ''
const tmpDirs = []

function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

// 反向只改 lib/store.js 里唯一的一处锚点，再拿副本跑同一批判据（与 test/health.test.js 的
// DSH_HEALTH_REVERSE 同风格：正向跑法会递归拉起反向子进程并断言它必须红）。
const REVERSE_MUTATIONS = {
  1: {
    name: 'J-W5 反向：签名里去掉 turns（turns 变化不再产生样本）',
    from: "      d.turns === undefined || d.turns === null ? null : Number(d.turns),\n",
    to: "      // J-W5 reverse：turns 不进签名\n",
  },
}

async function loadStore() {
  if (reverseMode === '') return import('../lib/store.js')
  const mutation = REVERSE_MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_TOKEN_SAMPLE_REVERSE=' + reverseMode)
  const dir = mkdtempSync(join(tmpBase(), 'dsh-token-sample-reverse-'))
  tmpDirs.push(dir)
  cpSync(join(root, 'lib'), join(dir, 'lib'), { recursive: true })
  const file = join(dir, 'lib', 'store.js')
  const source = readFileSync(file, 'utf8')
  assert.equal(source.split(mutation.from).length - 1, 1, '反向变异点（' + mutation.name + '）未唯一命中')
  writeFileSync(file, source.replace(mutation.from, mutation.to))
  return import(pathToFileURL(file).href)
}

const { LineStore } = await loadStore()

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

function newStore(label) {
  const dir = mkdtempSync(join(tmpBase(), 'dsh-token-sample-' + label + '-'))
  tmpDirs.push(dir)
  return new LineStore(join(dir, 'lines.db'))
}

test('J-W5 turns 变化但 token 计数不变时，两次调用必须各写一条样本', () => {
  const store = newStore('changed')
  try {
    const base = {
      agentId: 'agent-jw5', line: 'frontend',
      decodeTokens: 100, inputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 0, totalTokens: 130,
      steps: 6,
    }
    // 5 个 token 计数完全相同，只有 turns 不同（2 -> 3）。
    assert.notEqual(store.recordTokenSampleIfChanged({ ...base, turns: 2, now: 1000 }), null,
      'J-W5：首个样本必须写入')
    const second = store.recordTokenSampleIfChanged({ ...base, turns: 3, now: 2000 })
    assert.notEqual(second, null,
      'J-W5：turns 2 -> 3（token 计数不变）必须再写一条样本，否则活跃时段样本缺失 -> 误报 unavailable')
    const samples = store.tokenSamples({ agentId: 'agent-jw5', line: 'frontend' })
    assert.equal(samples.length, 2, 'J-W5：两个不同 turns 必须各落一条样本（共 2 条）')
    assert.equal(JSON.parse(samples[0].detail).turns, 2, 'J-W5：第 1 条样本应记录 turns=2')
    assert.equal(JSON.parse(samples[1].detail).turns, 3, 'J-W5：第 2 条样本应记录 turns=3')

    // 反向哨兵：同 turns/steps/token 再调一次仍然不写（"无变化则不写"的语义不能被放松）。
    assert.equal(store.recordTokenSampleIfChanged({ ...base, turns: 3, now: 3000 }), null,
      'J-W5：全部字段无变化时必须仍返回 null（不写重复样本）')
    assert.equal(store.tokenSamples({ agentId: 'agent-jw5', line: 'frontend' }).length, 2,
      'J-W5：无变化调用之后样本数仍应是 2')
  } finally { store.close() }
})

if (reverseMode === '') {
  for (const key of Object.keys(REVERSE_MUTATIONS)) {
    test('J-W5 反向 ' + REVERSE_MUTATIONS[key].name + ' 后判据必须红', () => {
      const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
      const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
        cwd: root,
        encoding: 'utf8',
        timeout: 120_000,
        env: { ...baseEnv, DSH_TOKEN_SAMPLE_REVERSE: key },
      })
      const output = String(result.stdout ?? '') + String(result.stderr ?? '')
      assert.notEqual(result.status, 0, REVERSE_MUTATIONS[key].name + ' 竟然全绿 —— 判据对它不敏感，作废重写\n' + output)
      assert.match(output, /# fail [1-9]/, REVERSE_MUTATIONS[key].name + ' 应至少有一条断言失败\n' + output)
    })
  }
}
