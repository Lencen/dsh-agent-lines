/**
 * w18（0.15.3 第 3 项）：chrome 锁路径 env 覆写（DSH_EMPTY_STATE_CHROME_LOCK）——同源 + 两反向。
 *
 * 正向：node --test test/w18-chrome-lock-env.test.js
 *   G-LOCK-a 门禁脚本与判据文件读同一个 env 名、同一默认表达式（tmpdir()/dsh-empty-state-chrome.lock）；
 *   G-LOCK-b env 设置后有效：以自定义锁路径跑 F15/F16 仍绿（不撞默认全局锁）。
 * 反向：DSH_LOCK_ENV_REVERSE=1|2 node --test test/w18-chrome-lock-env.test.js
 *   1 = 删掉门禁里的 env 分支（只留默认路径）⇒ G-LOCK-a 必红；
 *   2 = 把默认路径改成写死的 /tmp/dsh-empty-state-chrome.lock（与 tmpdir() 同源假设脱钩）⇒ G-LOCK-a 必红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const reverseMode = process.env.DSH_LOCK_ENV_REVERSE || ''
const GATE = join(ROOT, 'scripts', 'check-empty-state.mjs')
const TEST_FILE = join(ROOT, 'test', 'empty-state-readiness.test.js')

function effectiveSource() {
  let gate = readFileSync(GATE, 'utf8')
  let tst = readFileSync(TEST_FILE, 'utf8')
  if (reverseMode === '1') gate = gate.replace(/process\.env\.DSH_EMPTY_STATE_CHROME_LOCK/g, 'process.env.__REMOVED__')
  if (reverseMode === '2') gate = gate.replace(": join(tmpdir(), 'dsh-empty-state-chrome.lock')", ": '/tmp/dsh-empty-state-chrome.lock'")
  return { gate, tst }
}

test('G-LOCK-a 锁路径同源：门禁与判据都读 DSH_EMPTY_STATE_CHROME_LOCK，默认仍是 tmpdir()/dsh-empty-state-chrome.lock', () => {
  const { gate, tst } = effectiveSource()
  assert.match(gate, /process\.env\.DSH_EMPTY_STATE_CHROME_LOCK/, 'G-LOCK-a：门禁必须读 env（反向 1 删掉即红）')
  assert.match(gate, /join\(tmpdir\(\), 'dsh-empty-state-chrome\.lock'\)/, 'G-LOCK-a：默认必须仍是 tmpdir()+文件名（反向 2 改写死即红）')
  assert.match(tst, /process\.env\.DSH_EMPTY_STATE_CHROME_LOCK/, 'G-LOCK-a：判据文件必须读同一 env（同源）')
  assert.match(tst, /join\(tmpdir\(\), 'dsh-empty-state-chrome\.lock'\)/, 'G-LOCK-a：判据文件默认必须与门禁同一表达式（同源）')
  assert.doesNotMatch(gate, /'\/tmp\/dsh-empty-state-chrome\.lock'/, 'G-LOCK-a：不得写死 /tmp 路径（跨机/沙箱下 tmpdir() 不同）')
})

test('G-LOCK-b env 生效：自定义锁路径下跑 F15/F16 仍绿（不撞默认全局锁）', { timeout: 600_000 }, () => {
  const custom = join(ROOT, '.tmp-w18-lock-' + process.pid + '.lock')
  const r = spawnSync(process.execPath, ['--test', '--test-name-pattern=F15 |F16 ', 'test/empty-state-readiness.test.js'], {
    cwd: ROOT, encoding: 'utf8', timeout: 500_000,
    env: { ...process.env, DSH_EMPTY_STATE_CHROME_LOCK: custom },
  })
  const out = String(r.stdout || '') + String(r.stderr || '')
  const failed = out.split('\n').filter((l) => l.startsWith('not ok'))
  assert.equal(r.status, 0, 'G-LOCK-b：自定义锁路径下 F15/F16 必须全绿；失败=' + JSON.stringify(failed.slice(0, 3)) + '；尾=' + out.slice(-300))
})
