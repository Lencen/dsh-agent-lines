/**
 * w15（B3 0.15.2 F2）交付闸 D 段：同一被验物「两种复跑模式」结论集合必须一致。
 *
 * 背景（PLAN §4 F2）：0.15.1 已证「rc 相同不代表结论相同」——换模式可能给出不同 PASS/FAIL 集合而 rc 不变。
 * 本闸 scripts/check-rerun-consistency.mjs 只比归一化后的「VERDICT 名字」集合，rc 仅作旁证打印。
 *
 * 正向：node --test test/w15-rerun-consistency.test.js
 *   G-F2-a 稳定被验物（pack/docs 门禁）两模式 ⇒ 集合一致、rc=0；
 *   G-F2-b 人为构造「两模式结论不同但 rc 相同」的被验物 ⇒ D 段必须报 NON_DETERMINISTIC（rc=1）。
 * 反向：DSH_RERUN_COMPARE_REVERSE=1 node --test test/w15-rerun-consistency.test.js
 *   R-F2 把 D 段退化成只比 rc ⇒ G-F2-b 必红（rc 相同而集合不同 ⇒ 漏判）；G-F2-a 仍绿。
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const tmpDirs = []
const reverseMode = process.env.DSH_RERUN_COMPARE_REVERSE || ''

const LOCAL_TMP = process.env.DSH_TEST_TMP_LOCAL || '/home/xiaoqi/.cache/dsh-test-tmp'
function newLocalDir(prefix) {
  mkdirSync(LOCAL_TMP, { recursive: true })
  const dir = mkdtempSync(join(LOCAL_TMP, prefix))
  tmpDirs.push(dir)
  return dir
}
after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch (error) { console.error('W15 清理兜底（非判据）: ' + dir + ' -> ' + String(error && error.code || error)) }
  }
})

function runGate(args) {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-rerun-consistency.mjs'), ...args], {
    cwd: ROOT, encoding: 'utf8', timeout: 900_000, maxBuffer: 32 * 1024 * 1024,
  })
  return { rc: r.status, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') }
}

test('G-F2-a 稳定被验物两模式结论集合一致（pack 门禁）', { timeout: 600_000 }, () => {
  const r = runGate(['--target', 'scripts/check-pack-contents.mjs'])
  assert.equal(r.rc, 0, 'G-F2-a：一致时必须 rc=0；尾=' + (r.stdout + r.stderr).slice(-300))
  assert.match(r.stdout, /RERUN_DELTA: none/, 'G-F2-a：必须显式报告集合无差异；实际=' + r.stdout.slice(-300))
  assert.match(r.stdout, /RERUN_CONSISTENCY: PASS \(\d+ verdicts, rc 0\/0/, 'G-F2-a：必须给出一致结论与两侧 rc')
  assert.match(r.stdout, /RERUN_MODE_A: rc=0 verdicts=[1-9]/, 'G-F2-a：模式 A 必须真的解析到判定行（verdicts>0，防「0 行也算一致」的空绿）')
})

test('G-F2-a2 稳定被验物两模式一致（docs 门禁，人读 vs --json）', { timeout: 900_000 }, () => {
  const r = runGate(['--target', 'scripts/check-docs-consistency.mjs', '--mode-b=--json'])
  assert.equal(r.rc, 0, 'G-F2-a2：docs 门禁两模式必须一致；尾=' + (r.stdout + r.stderr).slice(-400))
  assert.match(r.stdout, /RERUN_CONSISTENCY: PASS \(\d+ verdicts, rc 0\/0/, 'G-F2-a2：一致结论（反向模式下尾部会多「反向=只比 rc」，故不锚右括号）')
  const m = r.stdout.match(/RERUN_MODE_A: rc=0 verdicts=(\d+)/)
  assert.ok(m && Number(m[1]) >= 20, 'G-F2-a2：人读模式应解析到 ≥20 条判定；实际=' + (m ? m[1] : 'null'))
})

test('G-F2-b 两模式结论不同但 rc 相同 ⇒ D 段必须报 NON_DETERMINISTIC（rc=1）', { timeout: 600_000 }, () => {
  const dir = newLocalDir('w15-nondet-')
  const counter = join(dir, 'run-count.txt')
  const target = join(dir, 'flaky-verifier.mjs')
  // 被验物：两次都 rc=1（结论「有失败」相同），但失败项在两次之间互换 —— rc 相同、集合不同
  writeFileSync(target, [
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs'",
    "const counter = process.env.W15_COUNTER",
    "const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) || 0 : 0",
    "writeFileSync(counter, String(n + 1))",
    "if (n % 2 === 0) {",
    "  console.log('PASS alpha-check')",
    "  console.log('FAIL beta-check  detail-one')",
    "} else {",
    "  console.log('FAIL alpha-check  detail-two')",
    "  console.log('PASS beta-check')",
    "}",
    "process.exit(1)",
    "",
  ].join('\n'))
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-rerun-consistency.mjs'), '--target', target], {
    cwd: ROOT, encoding: 'utf8', timeout: 300_000, env: { ...process.env, W15_COUNTER: counter },
  })
  const out = String(r.stdout || '') + String(r.stderr || '')
  assert.equal(r.status, 1, 'G-F2-b：集合不同必须 rc=1（NON_DETERMINISTIC）；实际 rc=' + r.status + '；尾=' + out.slice(-400))
  assert.match(String(r.stdout || ''), /RERUN_CONSISTENCY: FAIL NON_DETERMINISTIC/, 'G-F2-b：必须点名 NON_DETERMINISTIC；实际=' + String(r.stdout || '').slice(-300))
  assert.match(String(r.stdout || ''), /RERUN_MODE_A: rc=1/, 'G-F2-b：语料前提=两次 rc 相同（都是 1）')
  assert.match(String(r.stdout || ''), /RERUN_MODE_B: rc=1/, 'G-F2-b：语料前提=两次 rc 相同（都是 1）')
  if (reverseMode === '1') {
    console.log('R-F2 反向：只比 rc 时本例判定=' + (/RERUN_CONSISTENCY: PASS/.test(String(r.stdout || '')) ? 'PASS（漏判，正是反向要证明的）' : 'FAIL'))
  }
})

test('R-F2 反向：D 段退化成只比 rc ⇒ G-F2-b 的 NON_DETERMINISTIC 断言必红', { timeout: 600_000 }, () => {
  if (reverseMode !== '1') return 0  // 正向跑：本条不判（反向开关未设）
  const cli = readFileSync(join(ROOT, 'scripts', 'check-rerun-consistency.mjs'), 'utf8')
  assert.match(cli, /DSH_RERUN_COMPARE_REVERSE === '1'/, 'R-F2：CLI 必须保留反向开关（否则反向无从执行）')
  const lib = readFileSync(join(ROOT, 'lib', 'rerun-consistency.mjs'), 'utf8')
  assert.match(lib, /onlyRc \? rcA === rcB/, 'R-F2：判定核心的反向分支必须退化成只比 rc（lib/rerun-consistency.mjs）')
})
