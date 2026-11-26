#!/usr/bin/env node
// check-mechanism-coverage.mjs — 机制台账覆盖率门禁（管理岗工具）
// 目的：把"所有机制都有效"变成可穷举、可转红的检查，而不是靠人记。
// 用法：
//   node check-mechanism-coverage.mjs --ledger <台账.json> --repo <仓库> --report
//   node check-mechanism-coverage.mjs --ledger <台账.json> --repo <仓库> --check     # 有红 -> exit 1
//   node check-mechanism-coverage.mjs --ledger <台账.json> --repo <仓库> --baseline <基线.tsv>
//       当前红集合 ⊆ 基线 -> PASS/BASELINE + exit 0；出现基线外新红 -> 逐条 NEW RED + exit 1
//   node check-mechanism-coverage.mjs --ledger <台账.json> --repo <仓库> --baseline-write <基线.tsv>
//       重新生成基线（人工用；CI 不调用）
//   node check-mechanism-coverage.mjs --selftest                                    # 空台账必须红
// 退出码：
//   0 通过（无红，或红集合被基线覆盖） 1 有红/出现基线外新红
//   3 参数用法错误（未知参数、缺参数值、参数冲突）—— 与数据问题区分
//   4 数据问题（台账/基线文件缺失、JSON 坏、基线格式坏、基线含台账外 id）
// 判定（每条机制必须同时满足，缺一即红）：
//   R1 契约非空            contract
//   R2 判据可定位          criteria[] 每项：以 test/ docs/ scripts/ 开头则文件必须存在；否则必须在仓库文本中出现
//   R3 观测量存在          observability[] 每项标识符必须出现在 lib/ 或 web/ 源码里（否则"坏了你不知道"）
//   R4 反向已实测          reverse[] 每项 {case, evidence}，evidence 文件必须存在且含"实测"
//   R5 边界与退路非空      boundaries 非空 + fallback 非空
//   R6 文档落点            docs[] 每项文件必须存在
// 另：lib/tools.js 里的每个工具都必须在台账登记（tool:<name>），否则记为未登记红。
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { guardArgs } from './lib/args-guard.mjs'

const EXIT_PASS = 0
const EXIT_RED = 1
const EXIT_USAGE = 3 // 参数用法错误（未知参数等）——不得与数据问题 rc=4 混淆
const EXIT_DATA = 4 // 台账/基线等数据问题（fail-closed）

// 参数 fail-closed 守卫（docs C17）：必须在读取任何被检文件之前完成解析。
// 取值占位符**故意**不用 <path>/<file>/<dir>：--baseline/--baseline-write/--repo 的取值不做
// guard 的"路径必须存在"校验，因为
//   1) 缺基线 / 基线格式坏 / 基线含台账外 id 按语义是"数据问题"rc=4（SPEC D40），
//      而 guard 的存在性拒绝是"参数错误"rc=3，会把两类失败混成一种（验收器要能区分）；
//   2) --baseline-write 的输出文件本来就不存在（要新建）。
guardArgs({
  script: 'check-mechanism-coverage.mjs',
  known: [
    '--ledger <ledger-json>',
    '--repo <repo-dir>',
    '--baseline <tsv>',
    '--baseline-write <tsv>',
    '--json',
    '--report',
    '--check',
    '--selftest',
  ],
  description: '机制台账覆盖率门禁（R1–R6）；--baseline 走棘轮：当前红集合必须 ⊆ 基线，只许减不许增',
  examples: [
    'node scripts/check-mechanism-coverage.mjs --ledger criteria/mechanism-ledger.json --repo . --check',
    'node scripts/check-mechanism-coverage.mjs --ledger criteria/mechanism-ledger.json --repo . --baseline criteria/mechanism-baseline.tsv',
    'node scripts/check-mechanism-coverage.mjs --ledger criteria/mechanism-ledger.json --repo . --baseline criteria/mechanism-baseline.tsv --json',
    'node scripts/check-mechanism-coverage.mjs --ledger criteria/mechanism-ledger.json --repo . --baseline-write criteria/mechanism-baseline.tsv',
  ],
  argHelp: {
    '--ledger': '机制台账 JSON（必填）',
    '--repo': '被检仓库根（默认 .）',
    '--baseline': '已知红基线 TSV；当前红 ⊆ 基线 -> rc=0，出现基线外新红 -> rc=1',
    '--baseline-write': '重新生成基线 TSV（人工用；CI 不调用）',
    '--json': '只输出机器可读 JSON（verdict/red/baseline）',
    '--report': '打印报告，始终 rc=0',
    '--check': '打印报告，有红 rc=1（不带 --baseline 时的现状语义）',
    '--selftest': '负向自测：空台账必须判红',
  },
})

const args = process.argv.slice(2)
let ledger = ''
let repoArg = '.'
let mode = ''
let baselinePath = ''
let baselineWritePath = ''
let jsonMode = false
const usageError = (msg) => { console.error(msg); process.exit(EXIT_USAGE) }
for (let i = 0; i < args.length; i += 1) {
  const a = args[i]
  if (a === '--ledger') { if (args[i + 1] === undefined) usageError('参数错误：--ledger 缺少文件路径'); ledger = args[++i]; continue }
  if (a === '--repo') { if (args[i + 1] === undefined) usageError('参数错误：--repo 缺少目录路径'); repoArg = args[++i]; continue }
  if (a === '--baseline') { if (args[i + 1] === undefined) usageError('参数错误：--baseline 缺少基线文件路径'); baselinePath = args[++i]; continue }
  if (a === '--baseline-write') { if (args[i + 1] === undefined) usageError('参数错误：--baseline-write 缺少输出文件路径'); baselineWritePath = args[++i]; continue }
  if (a === '--json') { jsonMode = true; continue }
  if (a === '--report' || a === '--check') { mode = a.slice(2); continue }
  if (a === '--selftest') { mode = 'selftest'; continue }
  if (a === '--help' || a === '-h') { console.log('见文件头注释'); process.exit(EXIT_PASS) }
  usageError('未知参数: ' + a)
}
if (baselinePath && baselineWritePath) usageError('参数错误：--baseline 与 --baseline-write 不能同时使用')
// 仓库根统一转绝对路径：否则 --repo . 时文件路径不带前导 /，R3 的 lib/web 判定会整体失配
const repo = resolve(repoArg)

const walk = (dir, out = []) => {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git') continue
    const q = join(dir, e.name)
    if (e.isDirectory()) walk(q, out)
    else out.push(q)
  }
  return out
}
const repoFiles = () => walk(repo)
const at = (root, p) => (p && isAbsolute(p) ? p : join(root, p))
const existsAt = (root, p) => !!p && existsSync(at(root, p))
const TEXT_EXT = /\.(mjs|js|cjs|json|md|html|yml|yaml|txt)$/

function judge(led, repoRoot) {
  const files = repoFiles()
  const texts = files.filter(f => TEXT_EXT.test(f)).map(f => [f, readFileSync(f, 'utf8')])
  const libText = texts.filter(([f]) => /\/(lib|web)\//.test(f)).map(([, c]) => c).join('\n')
  const allText = texts.map(([, c]) => c).join('\n')
  const toolsSrc = existsSync(join(repoRoot, 'lib/tools.js')) ? readFileSync(join(repoRoot, 'lib/tools.js'), 'utf8') : ''
  const toolNames = [...new Set([...toolsSrc.matchAll(/name:\s*'(line_[a-z0-9_]+)'/g)].map(m => m[1]))]
  const rows = []
  const reds = []
  const mechanisms = led.mechanisms || []
  const registered = new Set(mechanisms.map(m => m.id))
  for (const m of mechanisms) {
    const red = []
    if (!m.contract || !String(m.contract).trim()) red.push('R1 契约空')
    const crit = Array.isArray(m.criteria) ? m.criteria : []
    if (crit.length === 0) red.push('R2 无判据')
    for (const c of crit) {
      if (/^(test|docs|scripts)\//.test(c) || c.startsWith('/')) { if (!existsAt(repoRoot, c)) red.push('R2 判据文件不存在:' + c) }
      else if (!allText.includes(c)) red.push('R2 判据ID在仓库中找不到:' + c)
    }
    const obs = Array.isArray(m.observability) ? m.observability : []
    if (obs.length === 0) red.push('R3 无观测量')
    for (const o of obs) if (!libText.includes(o)) red.push('R3 观测量不在源码中:' + o)
    const rev = Array.isArray(m.reverse) ? m.reverse : []
    if (rev.length === 0) red.push('R4 无反向用例')
    for (const r of rev) {
      if (!r.evidence || !existsAt(repoRoot, r.evidence)) red.push('R4 反向证据缺失:' + (r.case || '?'))
      else if (!readFileSync(at(repoRoot, r.evidence), 'utf8').includes('实测')) red.push('R4 反向证据无"实测":' + r.case)
    }
    if (!Array.isArray(m.boundaries) || m.boundaries.length === 0) red.push('R5 无边界')
    if (!m.fallback) red.push('R5 无退路')
    const docs = Array.isArray(m.docs) ? m.docs : []
    if (docs.length === 0) red.push('R6 无文档落点')
    for (const d of docs) if (!existsAt(repoRoot, d)) red.push('R6 文档不存在:' + d)
    rows.push({ id: m.id, name: m.name, red })
    if (red.length) reds.push({ id: m.id, red })
  }
  const unregistered = toolNames.filter(t => !registered.has('tool:' + t))
  return { rows, reds, toolNames, unregistered }
}

function printReport(res) {
  console.log('机制台账覆盖率报告')
  console.log('----------------------------------------------------------------')
  for (const r of res.rows) {
    const st = r.red.length === 0 ? 'PASS' : 'RED '
    console.log((st + '  ' + (r.id || '?')).padEnd(34) + (r.name || '') + (r.red.length ? '  <- ' + r.red.join('; ') : ''))
  }
  console.log('----------------------------------------------------------------')
  console.log('已登记机制: ' + res.rows.length + ' ｜ 红: ' + res.reds.length)
  console.log('工具总数: ' + res.toolNames.length + ' ｜ 未登记工具: ' + res.unregistered.length + (res.unregistered.length ? ' -> ' + res.unregistered.join(', ') : ''))
  const totalRed = res.reds.length + (res.unregistered.length ? 1 : 0)
  console.log(totalRed === 0 ? 'MECHANISM_COVERAGE: PASS' : 'MECHANISM_COVERAGE: RED (' + totalRed + ' 项)')
  return totalRed
}

// 缺失码归一：从红原因文本里抽出 R1..R6，去重升序；一个都抽不到时记 '?'
const codesOf = (missing) => {
  const codes = [...new Set((missing.join(' ').match(/R[1-6]/g) || []))].sort()
  return codes.length ? codes : ['?']
}
// 待棘轮的"当前红集合"（未登记工具也算红，否则它会被基线静默放过）
function currentRedList(res) {
  const list = res.reds.map(r => ({ id: r.id, name: r.name, missing: r.red, codes: codesOf(r.red) }))
  for (const t of res.unregistered) list.push({ id: 'tool:' + t, name: t, missing: ['R0 未在台账登记'], codes: ['R0'] })
  return list
}

// 基线解析：id<TAB>missingCodes，允许 # 注释与空行；格式坏即数据问题（fail-closed）
function parseBaseline(text) {
  const rows = []
  const problems = []
  const seen = new Set()
  const raw = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  for (let i = 0; i < raw.length; i += 1) {
    const line = raw[i]
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const parts = line.split('\t')
    const id = (parts[0] || '').trim()
    if (parts.length < 2) { problems.push('第 ' + (i + 1) + ' 行缺少制表符分隔的缺失码: ' + line.trim()); continue }
    if (!id) { problems.push('第 ' + (i + 1) + ' 行 id 为空'); continue }
    if (seen.has(id)) { problems.push('第 ' + (i + 1) + ' 行 id 重复: ' + id); continue }
    seen.add(id)
    const codeText = parts.slice(1).join(' ').trim()
    const codes = [...new Set((codeText.match(/R[1-6]/g) || []))].sort()
    rows.push({ id, codes: codes.length ? codes : ['?'], codesText: codeText || '?' })
  }
  return { rows, problems }
}

function renderBaseline(redList, ledgerPath) {
  const head = [
    '# mechanism baseline（已知红基线，棘轮用：只许减不许增）',
    '# ledger=' + ledgerPath,
    '# generated-at=' + new Date().toISOString(),
    '# generator=scripts/check-mechanism-coverage.mjs --baseline-write',
    '# format=id<TAB>missingCodes',
  ]
  const body = redList.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(r => r.id + '\t' + r.codes.join(';'))
  return head.concat(body).join('\n') + '\n'
}

function readJson(file, what) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch (e) { console.error('数据问题：' + what + ' 无法解析为 JSON: ' + e.message); process.exit(EXIT_DATA) }
}

if (mode === 'selftest') {
  // 负向自测：空台账必须判红（证明门禁不是恒绿）
  const tmp = { mechanisms: [] }
  const res = judge(tmp, repo)
  const red = printReport(res)
  const ok = red > 0
  console.log(ok ? 'SELFTEST: PASS（空台账被咬住）' : 'SELFTEST: FAIL（空台账竟然绿了）')
  process.exit(ok ? EXIT_PASS : EXIT_RED)
}

if (!ledger || !existsSync(ledger)) { console.error('参数错误：--ledger 必须是存在的文件'); process.exit(EXIT_DATA) }
if (!existsSync(repo)) { console.error('参数错误：--repo 必须是存在的目录'); process.exit(EXIT_DATA) }
const led = readJson(ledger, '台账')
const res = judge(led, repo)
const redList = currentRedList(res)

// 基线模式：先做数据校验（缺失/格式/台账外 id 一律 rc=4），再做子集判定
function loadBaselineOrDie(file) {
  if (!existsSync(file)) { console.error('数据问题：基线文件不存在: ' + file); process.exit(EXIT_DATA) }
  const parsed = parseBaseline(readFileSync(file, 'utf8'))
  if (parsed.problems.length) {
    console.error('数据问题：基线文件格式错误: ' + file)
    for (const p of parsed.problems) console.error('  ' + p)
    process.exit(EXIT_DATA)
  }
  const ledgerIds = new Set((led.mechanisms || []).map(m => m.id))
  const foreign = parsed.rows.filter(r => !ledgerIds.has(r.id)).map(r => r.id)
  if (foreign.length) {
    console.error('数据问题：基线含台账里不存在的 id: ' + foreign.join(', '))
    process.exit(EXIT_DATA)
  }
  return parsed
}

if (baselineWritePath) {
  const out = renderBaseline(redList, ledger)
  const dir = dirname(resolve(baselineWritePath))
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(baselineWritePath, out)
  const rows = out.split('\n').filter(l => l && !l.startsWith('#')).length
  if (jsonMode) {
    console.log(JSON.stringify({ verdict: redList.length ? 'RED' : 'PASS', write: { path: baselineWritePath, rows }, red: redList }, null, 2))
  } else {
    console.log('BASELINE_WRITTEN ' + baselineWritePath + ' rows=' + rows)
    console.log('MECHANISM_COVERAGE: ' + (redList.length ? 'RED (' + redList.length + ' 项)' : 'PASS'))
  }
  process.exit(EXIT_PASS)
}

if (baselinePath) {
  const base = loadBaselineOrDie(baselinePath)
  const baseIds = new Set(base.rows.map(r => r.id))
  const newReds = redList.filter(r => !baseIds.has(r.id))
  const fixed = base.rows.filter(r => !redList.some(x => x.id === r.id)).map(r => r.id)
  const verdict = newReds.length ? 'RED' : redList.length ? 'BASELINE' : 'PASS'
  if (jsonMode) {
    console.log(JSON.stringify({
      verdict,
      red: redList,
      baseline: { path: baselinePath, rows: base.rows.length, fixed, newRed: newReds.map(r => r.id) },
      counts: { red: redList.length, baseline: base.rows.length, newRed: newReds.length, fixed: fixed.length },
    }, null, 2))
  } else {
    printReport(res)
    for (const r of newReds) console.log('NEW RED: ' + r.id + ' (' + r.codes.join(';') + ')')
    if (fixed.length) console.log('FIXED（可从基线摘掉）: ' + fixed.join(', '))
    console.log('BASELINE red=' + redList.length + ' baseline=' + base.rows.length)
    console.log('MECHANISM_BASELINE: ' + verdict + (verdict === 'RED' ? '（' + newReds.length + ' 条基线外新红）' : '（红集合 ⊆ 基线）'))
  }
  process.exit(verdict === 'RED' ? EXIT_RED : EXIT_PASS)
}

// 无基线模式：保持现状（--check 有红 rc=1，--report 恒 0）；--json 时只吐 JSON，便于机器解析
if (jsonMode) {
  console.log(JSON.stringify({
    verdict: redList.length ? 'RED' : 'PASS',
    red: redList,
    baseline: null,
    counts: { red: redList.length, baseline: 0, newRed: 0, fixed: 0 },
  }, null, 2))
  process.exit(redList.length ? EXIT_RED : EXIT_PASS)
}
const red = printReport(res)
if (mode === 'check') process.exit(red === 0 ? EXIT_PASS : EXIT_RED)
process.exit(EXIT_PASS)
