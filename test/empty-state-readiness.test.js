import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

// ============================================================================
// C2（P3-C / 维7 等待谓词、维6 取样入口）判据：
//   F1 数据端点慢但仍在预算内 -> 必须绿（且证明「真的等过」，不是本来就快）
//   F3 无注入 -> 与现状等价：counts 三条并列断言（judged 对基线件 / PASS 行 = judged+preinstall+selftest / 无 FAIL）
// 关键：注入只延迟**数据端点**（/api/live 等），静态资源照常 —— 全局延迟会让整页一起变慢，测不到就绪等待。
// 反向 R-l3-1（把 waitForExpr 退回「单次 sleep + 读一次」）在 test/empty-state-wait-reverse.test.js。
// ============================================================================

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const SCRIPT = join(ROOT, 'scripts', 'check-empty-state.mjs')
const BASELINE = JSON.parse(readFileSync(join(HERE, 'fixtures', 'empty-state-check-baseline.json'), 'utf8'))

function runCheck(args, env = {}) {
  const child = spawnSync(process.execPath, [SCRIPT, '--repo', ROOT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 300_000,
    env: (() => {
      const childEnv = { ...process.env }
      delete childEnv.NODE_TEST_CONTEXT
      childEnv.DSH_PLUGIN_HARNESS_TMP = process.env.DSH_TEST_TMP_LOCAL || '/home/xiaoqi/.cache/dsh-test-tmp'
      return Object.assign(childEnv, env)
    })(),
  })
  const output = String(child.stdout || '') + String(child.stderr || '')
  return { status: child.status, output }
}

function parseCounts(output) {
  const m = /EMPTY_STATE_COUNTS: judged=(\d+) preinstall=(\d+) skipped=(\d+) selftest=(\d+)/.exec(output)
  assert.ok(m, '输出里必须有 EMPTY_STATE_COUNTS 分项行（判据要能并列断言，不能靠前缀人肉区分）\n' + output.slice(-1500))
  return { judged: Number(m[1]), preinstall: Number(m[2]), skipped: Number(m[3]), selftest: Number(m[4]) }
}

const passLineCount = (output) => output.split('\n').filter((line) => line.startsWith('PASS ')).length
const failLineCount = (output) => output.split('\n').filter((line) => line.startsWith('FAIL ')).length

test('F1 数据端点慢（2s）但仍在预算内 -> 必须绿，且证明真的等过（polls>=1）', { timeout: 300_000 }, () => {
  const { status, output } = runCheck(['--inject=slow-data', '--delay-ms=2000'])
  assert.equal(status, 0, '慢但在预算内必须绿（慢 != 错）\n' + output.slice(-2000))
  assert.match(output, /INFO inject=slow-data delay-ms=2000/, '必须打印注入参数（否则不知道这轮跑的是什么夹具）')
  const counts = parseCounts(output)
  assert.equal(counts.judged, BASELINE.judged, '注入慢数据不得让判据条数变化（少判=假绿）')
  assert.equal(failLineCount(output), 0, '绿轮不得出现任何 FAIL 行')
  const wait = /EMPTY_STATE_READY_WAIT: calls=(\d+) polls=(\d+) maxWaitMs=(\d+)/.exec(output)
  assert.ok(wait, '输出里必须有 EMPTY_STATE_READY_WAIT')
  assert.ok(Number(wait[2]) >= 1, 'polls>=1 才证明这次真的等过；polls=0 说明注入没生效或等待被别处吸收（waited=0 只代表没有超时项）')
  assert.match(output, /EMPTY_STATE_READINESS: waited=0/, '预算内不得出现时序未就绪')
  assert.match(output, /EMPTY_STATE_READINESS_CAUSE=none/, '绿轮的归因必须是 none')
})

test('F3 无注入 -> 与现状等价（counts 三条并列断言，基线来自基线件）', { timeout: 300_000 }, () => {
  const { status, output } = runCheck([])
  assert.equal(status, 0, '无注入基线必须绿\n' + output.slice(-2000))
  const counts = parseCounts(output)
  // ① judged === 基线件值（基线件独立可审阅、改要留痕；判据里不写字面量）
  assert.equal(counts.judged, BASELINE.judged, 'judged 与基线件不一致：要么判据被增删（应同步基线件并留痕），要么少判了')
  // ② PASS 行 === judged + preinstall + selftest（三项各自从输出取）
  assert.equal(passLineCount(output), counts.judged + counts.preinstall + counts.selftest,
    'PASS 行数必须等于 judged+preinstall+selftest；否则「删判据 + 加自测」会互相抵消蒙过去')
  // ③ 无任何 FAIL 行
  assert.equal(failLineCount(output), 0, '绿轮不得出现任何 FAIL 行')
  assert.match(output, /EMPTY_STATE_READINESS: waited=0/)
  assert.match(output, /EMPTY_STATE_READINESS_CAUSE=none/)
})
