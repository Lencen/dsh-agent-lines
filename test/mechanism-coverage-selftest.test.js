import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

// 0.14.5 V3 判据：机制检查器自身必须能被证明「会咬人」。
// --selftest 在 mkdtemp 副本上造 N1–N5 五种已知缺陷，逐项断言对应判定；
// 本用例把它接进 npm test：必须 5/5、rc=0，且全程不动仓库里的台账/基线。
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const script = join(root, 'scripts', 'check-mechanism-coverage.mjs')
const ledgerPath = join(root, 'criteria', 'mechanism-ledger.json')
const baselinePath = join(root, 'criteria', 'mechanism-baseline.tsv')

test('--selftest 变异自检 5/5 且不改仓库台账/基线', () => {
  const ledgerBefore = readFileSync(ledgerPath, 'utf8')
  const baselineBefore = readFileSync(baselinePath, 'utf8')

  const result = spawnSync(process.execPath, [script, '--selftest'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180_000,
  })
  const out = String(result.stdout || '') + String(result.stderr || '')

  // 必须整体通过，且 5 条缺陷各自被咬住（不是只跑一条就报 5/5）
  assert.equal(result.status, 0, out)
  for (const label of ['N1', 'N2', 'N3', 'N4', 'N5']) {
    assert.match(out, new RegExp('^\\[' + label + '\\] PASS', 'm'), out)
  }
  assert.match(out, /^SELFTEST: PASS \(5\/5\)$/m, out)

  // 自检只读仓库：台账与基线逐字节不变（防止「为了自检而改仓库」的假绿）
  assert.equal(readFileSync(ledgerPath, 'utf8'), ledgerBefore, '--selftest 改动了 criteria/mechanism-ledger.json')
  assert.equal(readFileSync(baselinePath, 'utf8'), baselineBefore, '--selftest 改动了 criteria/mechanism-baseline.tsv')
})
