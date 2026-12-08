/**
 * P6 追加（B2 2026-12-07）：Board 2.0 示例态「不渲染伪造百分比」的反向判据。
 *
 * 正向：node --test test/board-p6-synthetic.test.js
 *   ① 主仓 smoke 全绿（45 checks：V1-V42 + P6a/b/c）且 V41 在列；
 *   ② synthetic 分支行带 SYNTHETIC_NO_PCT 标记、不含 pct、不含 value=、显式「未采集」。
 * 反向：DSH_BOARD_P6_REVERSE=1|2 node --test test/board-p6-synthetic.test.js
 *   1 = 把 synthetic 分支改回「value=pct + pct%」（修复前的缺陷形态）⇒ 只有 V41 红，其余仍绿；
 *   2 = 在 synthetic 分支补 value=pct（保留「未采集」文本）⇒ 同样只有 V41 红（证明判据咬的是 value 而非文案）。
 *
 * 副本落外置盘（S10 挂载守卫 fail-closed，同 w12-doc.test.js 口径）：整树副本只许落 /media/xiaoqi/数据。
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readFileSync as rf, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const CORE = 'web/vendor/board2-core.js'
const reverseMode = process.env.DSH_BOARD_P6_REVERSE || ''
const tmpDirs = []

const REQUIRED_MOUNT = '/media/xiaoqi/数据'
function assertExternalDiskMounted(base) {
  // 反向副本只许落外置盘：未挂载时 mkdirSync 会静默落到系统盘（平台硬规则：未挂载即失败、禁止回落）
  if (!String(base).startsWith(REQUIRED_MOUNT)) {
    console.error('FATAL 副本基址不是外置盘: ' + base + '（要求前缀 ' + REQUIRED_MOUNT + '）')
    process.exit(1)
  }
  const points = rf('/proc/mounts', 'utf8').split('\n').map((line) => line.split(' ')[1]).filter((mp) => typeof mp === 'string' && mp.length > 0 && mp !== '/')
  if (!points.includes(REQUIRED_MOUNT)) {
    console.error('FATAL 外置盘未挂载: ' + REQUIRED_MOUNT + '（/proc/mounts 中无该挂载点）')
    console.error('       拒绝把整树副本写到系统盘，fail-closed 退出')
    process.exit(1)
  }
}

function localTmp(prefix) {
  const base = process.env.DSH_TEST_TMP_EXT || '/media/xiaoqi/数据/tmp-work'
  assertExternalDiskMounted(base)
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, prefix))
  tmpDirs.push(dir)
  return dir
}

function copyTree(dir) {
  cpSync(ROOT, dir, {
    recursive: true,
    dereference: true,
    filter: (src) => !/[/\\](node_modules|\.git)([/\\]|$)/.test(src),
  })
}

function smoke(tree) {
  const r = spawnSync('node', ['scripts/board2-views-smoke.mjs'], { cwd: tree, encoding: 'utf8', timeout: 120_000 })
  const out = String(r.stdout || '')
  const failed = out.split('\n').filter((ln) => ln.startsWith('FAIL ')).map((ln) => ln.slice(5).split('  ')[0])
  const passed = out.split('\n').filter((ln) => ln.startsWith('PASS ')).map((ln) => ln.slice(5).split('  ')[0])
  return { status: r.status, out, failed, passed }
}

/** synthetic 分支（SYNTHETIC_NO_PCT 行）改回缺陷形态。 */
const REVERSE_MUTATIONS = {
  1: {
    name: 'R-P6S-1 synthetic 分支改回 value=pct + 「pct%」（修复前缺陷形态）',
    expect: 'V41 必红且仅 V41 红（其余 43 条仍绿）',
    apply(core) {
      const lines = core.split('\n')
      const idx = lines.findIndex((ln) => ln.indexOf('SYNTHETIC_NO_PCT') >= 0)
      assert.notEqual(idx, -1, '反向锚 SYNTHETIC_NO_PCT 必须存在')
      lines[idx] = '      ? \'<span class="bd-wf-progress"><progress class="bd-wf-progress-bar" value="\' + pct + \'" max="100" aria-label="工作流进度 \' + pct + \'%"></progress><b class="num">\' + pct + \'%</b></span>\'  // SYNTHETIC_NO_PCT'
      return lines.join('\n')
    },
  },
  2: {
    name: 'R-P6S-2 synthetic 分支补 value=pct（保留「未采集」文案）',
    expect: 'V41 必红且仅 V41 红（判据咬 value= 而非文案）',
    apply(core) {
      const lines = core.split('\n')
      const idx = lines.findIndex((ln) => ln.indexOf('SYNTHETIC_NO_PCT') >= 0)
      assert.notEqual(idx, -1, '反向锚 SYNTHETIC_NO_PCT 必须存在')
      lines[idx] = lines[idx].replace('<progress class="bd-wf-progress-bar" max="100"', '<progress class="bd-wf-progress-bar" value="0" max="100"')
      return lines.join('\n')
    },
  },
}

after(() => { for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true }) })

test('P6S 正向：主仓 smoke 45 checks 全绿且 V41 在列', { timeout: 240_000 }, () => {
  const r = smoke(ROOT)
  assert.equal(r.status, 0, 'smoke 必须 rc=0；尾巴=' + r.out.slice(-400))
  assert.equal(r.failed.length, 0, 'FAIL 行必须为空；实际=' + JSON.stringify(r.failed))
  assert.ok(r.passed.some((n) => n.startsWith('V41')), 'V41 必须在 PASS 行里（判据在列且绿）；实际 PASS=' + r.passed.length)
  assert.match(r.out, /BOARD2_VIEWS_SMOKE: PASS \(45 checks\)/, '总检查数 45（V1-V42 + P6a/b/c；L6 加 V42 后同步）')
})

test('P6S 正向：synthetic 分支行无 pct/value=、显式未采集，真实分支仍输出 pct%', () => {
  const lines = readFileSync(join(ROOT, CORE), 'utf8').split('\n')
  const syn = lines.filter((ln) => ln.indexOf('SYNTHETIC_NO_PCT') >= 0)
  assert.equal(syn.length, 1, 'SYNTHETIC_NO_PCT 标记必须恰好一行')
  assert.doesNotMatch(syn[0], /pct/, 'synthetic 分支不得出现 pct')
  assert.doesNotMatch(syn[0], /value=/, 'synthetic 分支不得带 value=（不定态进度条）')
  assert.match(syn[0], /未采集/, 'synthetic 分支必须显式「未采集」')
  const real = lines.filter((ln) => /pct \+ '%<\/b>/.test(ln) && ln.indexOf('SYNTHETIC_NO_PCT') < 0)
  assert.ok(real.length >= 1, '真实分支必须仍渲染 pct%（否则等于把进度删了）')
})

test('P6S 反向：synthetic 分支改回 pct% ⇒ 只有 V41 红', { timeout: 240_000 }, (t) => {
  if (reverseMode === '') return t.skip('未设置 DSH_BOARD_P6_REVERSE（正向跑不带反向）')
  const m = REVERSE_MUTATIONS[reverseMode]
  assert.ok(m, '未知反向模式: ' + reverseMode)
  const dir = localTmp('p6s-rev-')
  copyTree(dir)
  const p = join(dir, CORE)
  const mutated = m.apply(readFileSync(p, 'utf8'))
  writeFileSync(p, mutated)
  const r = smoke(dir)
  assert.equal(r.status, 1, m.name + '：smoke 必须 rc=1；实际=' + r.status + '；尾=' + r.out.slice(-300))
  assert.equal(r.failed.length, 1, m.name + '：必须恰好 1 条红（判据精确到单条）；实际=' + JSON.stringify(r.failed))
  assert.match(r.failed[0], /^V41 /, m.name + '：红的必须是 V41；实际=' + r.failed[0])
})