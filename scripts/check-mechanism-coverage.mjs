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
//   node check-mechanism-coverage.mjs --selftest
//       变异自检 N1–N5：在 mkdtemp 副本上分别造「删 R 证据 / 基线含台账外 id / 基线缺失 /
//       只写'设计上支持'空话 / 仓外相对 ledger 写头」五种缺陷，断言检查器逐项咬住；SELFTEST: PASS (5/5) -> exit 0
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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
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
    'node scripts/check-mechanism-coverage.mjs --selftest',
  ],
  argHelp: {
    '--ledger': '机制台账 JSON（必填）',
    '--repo': '被检仓库根（默认 .）',
    '--baseline': '已知红基线 TSV；当前红 ⊆ 基线 -> rc=0，出现基线外新红 -> rc=1',
    '--baseline-write': '重新生成基线 TSV（人工用；CI 不调用）',
    '--json': '只输出机器可读 JSON（verdict/red/baseline）',
    '--report': '打印报告，始终 rc=0',
    '--check': '打印报告，有红 rc=1（不带 --baseline 时的现状语义）',
    '--selftest': '变异自检 N1–N5：mkdtemp 副本造缺陷，逐项断言检查器咬住（5/5 才 PASS）',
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

// ---------- 成对断言：随包 criteria/ 与门禁脚本同批（D582 代决 ③） ----------
// 依赖关系：criteria/ 随包（package.json files 含 "criteria"）时，包内必须同时具备
//   (a) 判据数据 4 件：empty-state-blocks.json / empty-state-reasons.json / mechanism-baseline.tsv / mechanism-ledger.json
//   (b) 门禁脚本 10 件：scripts/check-*.mjs（2026-12-07 +check-rerun-consistency.mjs F2 交付闸 D 段）
// 缺一即「包内判据无执行者」或「执行者无判据」⇒ BLOCKED(fail-closed)，不是 RED：
//   本检查器只在**仓库态**下可判（包内没有 .git / test），故 rc=4 + 机器可读行 CHECK_NEEDS_REPO。
//   依据 D429：rc=4 不计入 red 计数（四态分列），因此这里在 judge() 之前返回。
{
  const criteriaDir = join(repo, 'criteria')
  const scriptsDir = join(repo, 'scripts')
  const listIf = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name) : [])
  const criteriaFiles = listIf(criteriaDir)
  const checkScripts = listIf(scriptsDir).filter(n => /^check-.*\.mjs$/.test(n))
  const EXPECT_CRITERIA = 7 // P1（B1）：+criteria/expected-skips.json；0.15.3：+criteria/readme-dup-allow.json（C22 README 去重白名单）
  const EXPECT_SCRIPTS = 10
  if (criteriaFiles.length !== EXPECT_CRITERIA || checkScripts.length !== EXPECT_SCRIPTS) {
    console.error('BLOCKED CHECK_NEEDS_REPO reason=CRITERIA_SCRIPTS_MISMATCH criteria_files=' + criteriaFiles.length + '/' + EXPECT_CRITERIA + ' check_scripts=' + checkScripts.length + '/' + EXPECT_SCRIPTS)
    process.exit(EXIT_DATA)
  }
  // --json 模式下 stdout 必须是**纯 JSON**（N4 自检要 JSON.parse）；其余模式走 stdout，
  // 且必须在任何判定输出**之前**打印，否则自检里的「末行」会被这一行顶掉（N1 断言的就是末行）。
  const pairLine = 'CRITERIA_SCRIPTS_PAIR: PASS criteria_files=' + criteriaFiles.length + ' check_scripts=' + checkScripts.length
  if (jsonMode) console.error(pairLine)
  else console.log(pairLine)
}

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
// ---------- R7 头部六断言（D553 / B3）----------
// 关键：这些断言必须**先于**「# 跳过」执行。跳过是「不认识的 # 行一律忽略」，
// 而头部恰恰是**唯一**能证明「这份基线是谁生成的、覆盖几行」的地方 —— 先跳过等于把证据扔了再判。
const R7_FIRST_LINE = '# mechanism baseline（已知红基线，棘轮用：只许减不许增）'
const R7_KEY_ORDER = ['ledger-md5', 'ledger', 'generated-at', 'rows', 'generator', 'format']
const R7_REQUIRED = ['ledger-md5', 'generated-at', 'rows', 'generator', 'format'] // ledger= 可整行省略（仓外）
function checkBaselineHeader(raw) {
  const problems = []
  const header = []
  let sawBody = false
  for (let i = 0; i < raw.length; i += 1) {
    const line = raw[i]
    if (!line.trim()) continue
    if (line.startsWith('#')) {
      if (sawBody) problems.push('R7: 头部行出现在体行之后（第 ' + (i + 1) + ' 行）: ' + line.slice(0, 60))
      else header.push({ no: i + 1, line })
      continue
    }
    sawBody = true
  }
  // ① 首行逐字
  if (header.length === 0) problems.push('R7: 基线缺少头部（首行应为固定标题）')
  else if (header[0].line !== R7_FIRST_LINE) problems.push('R7: 首行不是固定标题（第 ' + header[0].no + ' 行）: ' + header[0].line.slice(0, 60))
  // 解析 key=value（除首行外）
  const kv = []
  for (const h of header.slice(1)) {
    const m = /^# ([A-Za-z0-9-]+)=(.*)$/.exec(h.line)
    if (!m) { problems.push('R7: 头部行不是 key=value 形态（第 ' + h.no + ' 行）: ' + h.line.slice(0, 60)); continue }
    kv.push({ key: m[1], value: m[2], no: h.no })
  }
  const keys = kv.map(x => x.key)
  // ② 键唯一
  const dup = keys.filter((k, i) => keys.indexOf(k) !== i)
  if (dup.length) problems.push('R7: 头部键重复: ' + [...new Set(dup)].join(','))
  // ③ 键集合 == 期望（多一个/少一个都算错；ledger= 可缺）
  const missing = R7_REQUIRED.filter(k => !keys.includes(k))
  const ghost = keys.filter(k => !R7_KEY_ORDER.includes(k))
  if (missing.length) problems.push('R7: 头部缺键: ' + missing.join(','))
  if (ghost.length) problems.push('R7: 头部有未知键: ' + [...new Set(ghost)].join(','))
  // ④ 键序固定（必须是 R7_KEY_ORDER 的子序列，且顺序一致）
  const seq = keys.filter((k, i) => keys.indexOf(k) === i)
  const want = R7_KEY_ORDER.filter(k => seq.includes(k))
  if (seq.join(',') !== want.join(',')) problems.push('R7: 头部键序不符（实测 ' + seq.join(',') + ' ｜ 期望 ' + want.join(',') + '）')
  // ⑤ rows= 必须等于实际体行数
  const bodyCount = raw.filter(l => l.trim() && !l.startsWith('#')).length
  const rowsEntry = kv.find(x => x.key === 'rows')
  if (rowsEntry) {
    if (!/^\d+$/.test(rowsEntry.value)) problems.push('R7: rows= 非数字: ' + rowsEntry.value)
    else if (Number(rowsEntry.value) !== bodyCount) problems.push('R7: rows= 与实际体行数不符（声明 ' + rowsEntry.value + ' ｜ 实际 ' + bodyCount + '）')
  }
  // ⑥ 值形态：generated-at 固定 <YYYY-MM-DDTHH:mm:ss>+08:00；ledger-md5 32 位小写 hex
  const ga = kv.find(x => x.key === 'generated-at')
  if (ga && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(ga.value)) problems.push('R7: generated-at 形态不符: ' + ga.value)
  const lm = kv.find(x => x.key === 'ledger-md5')
  if (lm && !/^[0-9a-f]{32}$/.test(lm.value)) problems.push('R7: ledger-md5 不是 32 位小写 hex: ' + lm.value)
  return problems
}

function parseBaseline(text) {
  const rows = []
  const problems = []
  const seen = new Set()
  const raw = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  // R7 头部六断言在「# 跳过」**之前**（B3）：先验头部，再解析体行。
  for (const p of checkBaselineHeader(raw)) problems.push(p)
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
  // generated-at 必须是**固定形态** <YYYY-MM-DDTHH:mm:ss>+08:00（D391 / D517）：
  //   禁 toLocaleString（随 TZ 变）、禁 toISOString 直拼（尾部 Z 且有毫秒）；用 epoch+8h 切片再拼 +08:00。
  const generatedAt = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 19) + '+08:00'
  // ledger-md5 = 台账**原始字节**的 md5（对象是 --ledger，不是基线自身，也不是渲染产物）
  const ledgerMd5 = createHash('md5').update(readFileSync(ledgerPath)).digest('hex')
  // 头部不得写绝对路径（R7① / D471b）：仓内相对路径才可入仓；仓外则整行省略。
  // 必须先 resolve 再比前缀（D545）：只判 !isAbsolute 就截尾巴，会把仓外路径截成假相对路径（如 `edger.json`）。
  const ledgerAbs = resolve(ledgerPath)
  const selfRootAbs = resolve(SELF_ROOT)
  const ledgerRel = ledgerAbs.startsWith(selfRootAbs + '/') ? ledgerAbs.slice(selfRootAbs.length + 1) : ''
  const bodyRows = redList.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(r => r.id + '\t' + r.codes.join(';'))
  const head = [
    '# mechanism baseline（已知红基线，棘轮用：只许减不许增）',
    '# ledger-md5=' + ledgerMd5,
    ...(ledgerRel ? ['# ledger=' + ledgerRel] : []),
    '# generated-at=' + generatedAt,
    '# rows=' + bodyRows.length,
    '# generator=scripts/check-mechanism-coverage.mjs --baseline-write',
    '# format=id<TAB>missingCodes',
  ]
  return head.concat(bodyRows).join('\n') + '\n'
}

function readJson(file, what) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch (e) { console.error('数据问题：' + what + ' 无法解析为 JSON: ' + e.message); process.exit(EXIT_DATA) }
}

// ---------- --selftest：变异自检（N1–N4）----------
// 判据必须能证明自己会咬人：在 mkdtemp 副本上造 4 种已知缺陷，断言检查器分别报出对应判定。
// 全程不写仓库文件：台账/基线先复制到临时目录，--repo 指向本仓库（只读）。
const SELF_FILE = fileURLToPath(import.meta.url)
const SELF_ROOT = resolve(dirname(SELF_FILE), '..')
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function runChecker(argv) {
  const r = spawnSync(process.execPath, [SELF_FILE, ...argv], { cwd: SELF_ROOT, encoding: 'utf8', timeout: 180_000 })
  return {
    status: r.status,
    stdout: String(r.stdout || ''),
    out: String(r.stdout || '') + String(r.stderr || ''),
    error: r.error,
  }
}
function lastLine(text) {
  const lines = String(text).trim().split(/\r?\n/).filter(Boolean)
  const s = lines.length ? lines[lines.length - 1] : ''
  return s.length > 160 ? s.slice(0, 160) + '…' : s
}
// 只取基线里真正参与判定的 id（跳过注释/空行），用于判断某机制当前是否"绿"
function baselineIds(text) {
  const ids = new Set()
  for (const line of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue
    const id = line.split('\t')[0].trim()
    if (id) ids.add(id)
  }
  return ids
}

function runSelftest() {
  const results = []
  const check = (label, ok, detail = '') => {
    results.push({ label, ok })
    console.log('[' + label + '] ' + (ok ? 'PASS' : 'FAIL') + (detail ? '  ' + detail : ''))
  }
  const finish = () => {
    const pass = results.filter((r) => r.ok).length
    const ok = pass === results.length && results.length === 5
    console.log('SELFTEST: ' + (ok ? 'PASS' : 'FAIL') + ' (' + pass + '/' + results.length + ')')
    return ok ? EXIT_PASS : EXIT_RED
  }
  let tmpRoot = ''
  try {
    tmpRoot = mkdtempSync(join(tmpdir(), 'mechanism-selftest-'))
    const ledgerSrc = join(SELF_ROOT, 'criteria', 'mechanism-ledger.json')
    const baselineSrc = join(SELF_ROOT, 'criteria', 'mechanism-baseline.tsv')
    const missing = [ledgerSrc, baselineSrc].filter((p) => !existsSync(p))
    if (missing.length) {
      check('N0', false, '缺少自检素材，无法构造变异: ' + missing.join(', '))
      return finish()
    }
    const ledgerText = readFileSync(ledgerSrc, 'utf8')
    const baselineText = readFileSync(baselineSrc, 'utf8')
    let ledger
    try { ledger = JSON.parse(ledgerText) } catch (e) {
      check('N0', false, '台账不是合法 JSON: ' + e.message)
      return finish()
    }
    const mechanisms = Array.isArray(ledger.mechanisms) ? ledger.mechanisms : []
    const baseIds = baselineIds(baselineText)
    // 每种缺陷只在自己的子目录里做副本，互不污染
    const stage = (name) => {
      const dir = join(tmpRoot, name)
      mkdirSync(dir, { recursive: true })
      const led = join(dir, 'ledger.json')
      const base = join(dir, 'baseline.tsv')
      writeFileSync(led, ledgerText)
      writeFileSync(base, baselineText)
      return { dir, led, base }
    }

    // N1 台账里删掉一个机制的 R 证据字段 -> 该机制由绿转红（缺失码出现 R4），--baseline 报 NEW RED、rc=1
    {
      const s = stage('n1')
      const target = mechanisms.find((m) => m && m.id && !baseIds.has(m.id)
        && Array.isArray(m.reverse) && m.reverse.length > 0)
      if (!target) {
        check('N1', false, '台账里没有「当前绿（不在基线）且有 R 证据」的机制，无法构造删证据场景')
      } else {
        // 控制组：未变异副本必须绿 —— 否则后面的红不能归因于变异
        const before = runChecker(['--ledger', s.led, '--repo', SELF_ROOT, '--baseline', s.base])
        const greenRe = new RegExp('^PASS\\s+' + escapeRe(target.id) + '(\\s|$)', 'm')
        const wasGreen = before.status === 0 && greenRe.test(before.out)
        const mutated = JSON.parse(ledgerText)
        const victim = mutated.mechanisms.find((m) => m.id === target.id)
        delete victim.reverse
        writeFileSync(s.led, JSON.stringify(mutated, null, 2) + '\n')
        const after = runChecker(['--ledger', s.led, '--repo', SELF_ROOT, '--baseline', s.base])
        const newRed = after.out.includes('NEW RED: ' + target.id + ' (R4)')
        const ok = wasGreen && after.status === 1 && newRed && /MECHANISM_BASELINE: RED/.test(after.out)
        check('N1', ok, '目标=' + target.id + ' 控制组rc=' + before.status + (wasGreen ? '(绿)' : '(非绿)')
          + ' 删R证据后rc=' + after.status + (newRed ? ' 报NEW RED(R4)' : ' 未报NEW RED(R4)') + ' 末行=' + lastLine(after.out))
      }
    }

    // N2 基线里塞一个台账中不存在的 id -> rc=4（数据错误），不得当成 PASS
    {
      const s = stage('n2')
      const foreignId = 'm-selftest-unknown-' + process.pid
      // 夹具必须「除待测缺陷外其余全合法」：B3 起基线头有 R7 断言（rows= 必须等于体行数），
      // 只追加一行而不改 rows= 会让 R7 先红 ⇒ 测到的就不是「台账外 id」这一支了（D586 教训：假证据）。
      const bodyCount = baselineText.split('\n').filter(l => l.trim() && !l.startsWith('#')).length
      const withHeader = baselineText.replace(/^# rows=\d+$/m, '# rows=' + (bodyCount + 1)).replace(/\s*$/, '')
      writeFileSync(s.base, withHeader + '\n' + foreignId + '\tR4\n')
      const r = runChecker(['--ledger', s.led, '--repo', SELF_ROOT, '--baseline', s.base])
      const ok = r.status === 4
        && /未知 id|unknown/i.test(r.out)
        && !/MECHANISM_BASELINE: PASS/.test(r.out)
        && !/MECHANISM_COVERAGE: PASS/.test(r.out)
      check('N2', ok, '注入台账外 id=' + foreignId + ' rc=' + r.status + ' 末行=' + lastLine(r.out))
    }

    // N3 基线文件缺失 -> rc=4（fail-closed），不得静默降级为「无基线运行」或 rc=0
    {
      const s = stage('n3')
      const absent = join(s.dir, 'absent-baseline.tsv')
      const r = runChecker(['--ledger', s.led, '--repo', SELF_ROOT, '--baseline', absent])
      const ok = r.status === 4
        && /基线文件不存在/.test(r.out)
        && !/(MECHANISM_BASELINE|MECHANISM_COVERAGE): PASS/.test(r.out)
      check('N3', ok, '基线路径不存在 rc=' + r.status + ' 末行=' + lastLine(r.out))
    }

    // N4 某机制只写「设计上支持」式空话（无可定位判据）-> 该机制必须红（R2 类缺失）
    {
      const s = stage('n4')
      const target = mechanisms.find((m) => m && m.id && !baseIds.has(m.id)) || mechanisms[0]
      if (!target) {
        check('N4', false, '台账为空，无法构造空话判据')
      } else {
        const mutated = JSON.parse(ledgerText)
        const victim = mutated.mechanisms.find((m) => m.id === target.id)
        // 判据写成不可定位的散文（带机制 id 保证仓库文本里不会恰好出现）
        victim.criteria = ['设计上支持（' + target.id + ' 无需判据，无可定位判据）']
        writeFileSync(s.led, JSON.stringify(mutated, null, 2) + '\n')
        const r = runChecker(['--ledger', s.led, '--repo', SELF_ROOT, '--check', '--json'])
        let parsed = null
        try { parsed = JSON.parse(r.stdout) } catch { parsed = null }
        const row = parsed && Array.isArray(parsed.red) ? parsed.red.find((x) => x && x.id === target.id) : null
        const ok = r.status === 1 && !!row
          && Array.isArray(row.codes) && row.codes.includes('R2')
          && Array.isArray(row.missing) && row.missing.some((x) => /R2/.test(String(x)))
        check('N4', ok, '目标=' + target.id + ' 判据改为空话 rc=' + r.status
          + (row ? ' 缺失码=' + row.codes.join(';') : ' 未进红名单'))
      }
    }

    // N5 --ledger 给「相对路径且解析到仓外」时，基线头必须**整行省略** # ledger=（D545：禁写假相对路径）
    {
      const s = stage('n5')
      const outsideLed = join(tmpdir(), 'mechanism-outside-ledger-' + process.pid + '.json')
      writeFileSync(outsideLed, ledgerText)
      const relOutside = relative(SELF_ROOT, outsideLed)
      const outBase = join(s.dir, 'written-baseline.tsv')
      const r = runChecker(['--ledger', relOutside, '--repo', SELF_ROOT, '--baseline-write', outBase])
      const written = existsSync(outBase) ? readFileSync(outBase, 'utf8') : ''
      const ledgerLines = written.split(/\r?\n/).filter((x) => x.startsWith('# ledger='))
      const fake = /^# ledger=(?!criteria\/)/m.test(written)
      const ok = r.status === 0 && written.length > 0 && ledgerLines.length === 0 && !fake && /# ledger-md5=/.test(written)
      check('N5', ok, '仓外相对 ledger=' + relOutside + ' rc=' + r.status
        + ' 头内 # ledger= 行数=' + ledgerLines.length + (fake ? ' 出现假相对路径' : ''))
      try { rmSync(outsideLed, { force: true }) } catch { /* best effort */ }
    }

    return finish()
  } catch (e) {
    check('SELFTEST', false, '自检构造异常: ' + (e && e.message ? e.message : String(e)))
    return finish()
  } finally {
    if (tmpRoot) { try { rmSync(tmpRoot, { recursive: true, force: true }) } catch { /* best effort */ } }
  }
}

if (mode === 'selftest') {
  process.exit(runSelftest())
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
    // 文案里显式写「未知 id / unknown id」：验收器与自检 N2 都靠它区分「数据错误」与「参数错误」
    console.error('数据问题：基线含台账中不存在的 id（未知 id / unknown id）: ' + foreign.join(', '))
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
      counts: {
        red: redList.length,
        baseline: base.rows.length,
        newRed: newReds.length,
        fixed: fixed.length,
        delta: redList.length - base.rows.length,
      },
      redIds: redList.map(r => r.id),
      newRedIds: newReds.map(r => r.id),
      fixedIds: fixed.slice(),
    }, null, 2))
  } else {
    printReport(res)
    for (const r of newReds) console.log('NEW RED: ' + r.id + ' (' + r.codes.join(';') + ')')
    if (fixed.length) console.log('FIXED（可从基线摘掉）: ' + fixed.join(', '))
    console.log('BASELINE red=' + redList.length + ' baseline=' + base.rows.length)
    // 双向闭合四数（D458/D535）：delta 只能看总量差，必须同时给 new_red / fixed 两个分量
    const delta = redList.length - base.rows.length
    console.log('BASELINE current_red=' + redList.length
      + ' baseline_rows=' + base.rows.length
      + ' new_red=' + newReds.length
      + ' fixed=' + fixed.length
      + ' delta=' + (delta >= 0 ? '+' + delta : String(delta)))
    // 逐 id 对账（D458③）：只报数字可以靠两个假数字拼出来，必须逐 id
    for (const r of redList) console.log('RED-ID: ' + r.id + ' (' + r.codes.join(';') + ')')
    for (const r of newReds) console.log('NEW-RED-ID: ' + r.id + ' (' + r.codes.join(';') + ')')
    for (const id of fixed) console.log('FIXED-ID: ' + id)
    console.log('MECHANISM_BASELINE: ' + verdict + (verdict === 'RED' ? '（' + newReds.length + ' 条基线外新红）' : '（红集合 ⊆ 基线）'))
    // RATCHET 判定行必须**恰 1 行**且落在最后 3 行内（D466）：中途一行 'RATCHET: PASS' 不得蒙混
    console.log('RATCHET: ' + (newReds.length ? 'FAIL' : 'PASS') + ' delta=' + (delta >= 0 ? '+' + delta : String(delta)))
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
