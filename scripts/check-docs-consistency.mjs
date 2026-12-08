#!/usr/bin/env node
/**
 * check-docs-consistency.cjs — 0.8.0 文档一致性门禁（fail-closed）
 *
 * 目的：防止"这边改了、那边没改"。所有检查项任一失败 -> exit 1。
 * 用法：
 *   node scripts/check-docs-consistency.cjs          # 人读输出
 *   node scripts/check-docs-consistency.cjs --json   # 机器读
 * 接入：package.json 的 npm test 末尾调用本脚本。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { dirname, resolve, basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
// B2（2026-12-07 ②）：发布声明判定拆成纯函数（判定表可单测、门禁只取数+接线，避免「只有真发布才验得了」）
import { decideNpmTruth } from './lib/npm-truth.mjs'
import { probeRegistry, decideRegistryTruth } from '../lib/registry-probe.mjs'  // 2026-12-08：C14d 改直连（npm CLI 单次 78s，8s 预算必超时）
import { guardArgs } from './lib/args-guard.mjs'
import { checkC19 } from './lib/docs-time-fields.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// 参数 fail-closed 守卫必须早于任何读文件/检查（0.14.2 C7.1/C7.2）
guardArgs({
  script: 'check-docs-consistency.mjs',
  known: ['--json', '--npm-truth <mode>'],
  description: '文档一致性门禁：中英配对、版本序列、错误码表、README/CHANGELOG/站点声明与代码一致（fail-closed）',
  argHelp: {
    '--json': '以 JSON 输出全部检查项与失败明细',
    '--npm-truth <mode>': 'npm 真值模式：auto（默认，可达则查/不可达则 UNVERIFIED）| on（必查）| off（显式关）',
  },
  examples: [
    'node scripts/check-docs-consistency.mjs',
    'node scripts/check-docs-consistency.mjs --json',
  ],
})
// P2（B1 2026-12-06）：声明与现实对账（npm 真值）——文档敢说「已发布 vX」就去 registry 问一次。
// --npm-truth=auto|on|off（默认 auto）；on=必查；off=显式关（SKIP-EXPECTED 知情跳过）。
// 预算 5s 级（spawnSync npm view 8s 上限、判据口径 5s 预算），不可达 ⇒ UNVERIFIED（走 P1 四态，不许 PASS 不许误红）。
const npmTruthArg = (() => {
  const hit = process.argv.find((a) => a.startsWith('--npm-truth'))
  if (!hit) return 'auto'
  const v = hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : 'auto'
  if (!['auto', 'on', 'off'].includes(v)) {
    console.error('未知参数取值: ' + hit + '（--npm-truth 允许 auto|on|off）')
    console.error('使用 --help 查看用法')
    process.exit(3)
  }
  return v
})()
let npmTruthResult = 'na'
const failures = []
const checks = []
function ok(name, detail = '') { checks.push({ name, pass: true, detail }) }
function fail(name, detail) { checks.push({ name, pass: false, detail }); failures.push(name + ': ' + detail) }
function read(p) { return readFileSync(resolve(ROOT, p), 'utf8') }

// P1（B1 2026-12-06）：缺数据不许装绿——SKIP 点必须写「缺哪个对象」；预期跳过（白名单登记）计 INFO（rc 仍 0），
// 未登记 ⇒ UNVERIFIED（rc=2，不进 PASS 计数）。白名单与 P6 词表同源（words.unverified/emptySet）。
// ⑫（Lead 2026-12-07 15:14 ③）：--json 必须纯净——人读文本走 stderr，stdout 只留 JSON。jsonOutput 必须早于任何打印。
const jsonOutput = process.argv.includes('--json')
const C14D_NAME = 'C14d npm truth (registry 对账已发布声明)'
const C14B_NAME = 'C14b release claims match tag'
const PENDING_MISSING = '待发布版本'  // expected-skips.json 登记用的 missing 词（C14d/C14b 两处待发布豁免共用）
const expectedSkipsPath = 'criteria/expected-skips.json'
let expectedSkips = null
try { expectedSkips = JSON.parse(read(expectedSkipsPath)) } catch { expectedSkips = null }
const isExpectedSkip = (checkName, missingObject) =>
  expectedSkips !== null && Array.isArray(expectedSkips.skips)
  && expectedSkips.skips.some(s => s && s.check === checkName && s.missing === missingObject)

// ---------- 文件清单 ----------
const PAIRS = [
  ['docs/TEAM-WORKSPACE.md', 'docs/TEAM-WORKSPACE.en.md'],
  ['README.md', 'README.en.md'],
  ['CHANGELOG.md', 'CHANGELOG.en.md'],
  ['docs/PHILOSOPHY.md', 'docs/PHILOSOPHY.en.md'],
  ['docs/关于AI组织的思考与探索.md', 'docs/en/THOUGHTS-ON-AI-ORGANIZATION.md'],
  ['docs/从流程到岗位.md', 'docs/en/FROM-WORKFLOW-TO-POSITION.md'],
  ['docs/KNOWN_ISSUES.md', 'docs/KNOWN_ISSUES.en.md'],
  ['docs/DELEGATION-POLICY.md', 'docs/DELEGATION-POLICY.en.md'],
  ['docs/ARCHITECTURE.md', 'docs/ARCHITECTURE.en.md'],
  ['docs/PROTOCOL.md', 'docs/PROTOCOL.en.md'],
  ['docs/SECURITY.md', 'docs/SECURITY.en.md'],
  ['docs/DEPLOY.md', 'docs/DEPLOY.en.md'],
  ['docs/AGENT-TEAMS.md', 'docs/en/AGENT-TEAMS.md'],
]

// ---------- C1 相对链接 ----------
{
  const files = ['README.md', 'README.en.md', 'CHANGELOG.md', 'CHANGELOG.en.md',
    ...readdirSync(resolve(ROOT, 'docs')).filter(f => f.endsWith('.md')).map(f => 'docs/' + f),
    'docs/en/AGENT-TEAMS.md']
  let total = 0
  const missing = []
  for (const f of files) {
    const text = read(f)
    for (const m of text.matchAll(/\]\(([^)]+)\)/g)) {
      const target = m[1]
      if (/^(https?:|mailto:|#)/.test(target)) continue
      total++
      const clean = target.split('#')[0]
      if (!clean) continue
      if (!existsSync(resolve(ROOT, dirname(f), clean))) missing.push(f + ' -> ' + target)
    }
  }
  if (missing.length === 0) ok('C1 relative links (' + total + ')')
  else fail('C1 relative links', missing.join('; '))
}

// ---------- C2 中英配对存在 ----------
{
  const missing = []
  for (const [zh, en] of PAIRS) {
    if (!existsSync(resolve(ROOT, zh))) missing.push(zh)
    if (!existsSync(resolve(ROOT, en))) missing.push(en)
  }
  if (missing.length === 0) ok('C2 zh/en pairs (' + PAIRS.length + ')')
  else fail('C2 zh/en pairs', 'missing: ' + missing.join(', '))
}

// ---------- C3 中英小节数一致 ----------
{
  const bad = []
  for (const [zh, en] of PAIRS) {
    if (!existsSync(resolve(ROOT, zh)) || !existsSync(resolve(ROOT, en))) continue
    const nz = (read(zh).match(/^## /gm) || []).length
    const ne = (read(en).match(/^## /gm) || []).length
    if (nz !== ne) bad.push(zh + '=' + nz + ' vs ' + en + '=' + ne)
  }
  if (bad.length === 0) ok('C3 zh/en h2 parity')
  else fail('C3 zh/en h2 parity', bad.join('; '))
}

// ---------- C4 CHANGELOG 中英版本序列一致 ----------
{
  const versions = (p) => [...read(p).matchAll(/^## (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gm)].map(m => m[1])
  const vz = versions('CHANGELOG.md')
  const ve = versions('CHANGELOG.en.md')
  if (vz.length === 0) fail('C4 changelog versions', 'CHANGELOG.md has no version headings')
  else if (vz.join(',') !== ve.join(',')) fail('C4 changelog versions', 'zh=' + vz.join(',') + ' en=' + ve.join(','))
  else ok('C4 changelog versions (' + vz.length + ')')
}

// ---------- C5 package.json 版本 vs CHANGELOG 首条 ----------
{
  const pkg = JSON.parse(read('package.json'))
  const first = (read('CHANGELOG.md').match(/^## (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)([^\n]*)/m) || [])
  const head = read('CHANGELOG.md').split('\n').find(l => /^## \d+\.\d+\.\d+/.test(l)) || ''
  const unreleased = /未发布|unreleased/i.test(head)
  if (first[1] === undefined) fail('C5 package vs changelog', 'no changelog version heading')
  else if (first[1] === pkg.version || (unreleased && first[1] !== pkg.version)) ok('C5 package vs changelog (' + pkg.version + ' / ' + first[1] + (unreleased ? ' unreleased' : '') + ')')
  else fail('C5 package vs changelog', 'package=' + pkg.version + ' changelog-first=' + first[1] + ' (not marked unreleased)')
}

// ---------- C6 README 版本小节是 CHANGELOG 版本集合的子集，且中英一致 ----------
{
  const sectionVersions = (p) => [...read(p).matchAll(/^### (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gm)].map(m => m[1])
  const rz = sectionVersions('README.md')
  const re = sectionVersions('README.en.md')
  const ch = [...read('CHANGELOG.md').matchAll(/^## (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gm)].map(m => m[1])
  const notInChangelog = rz.filter(v => !ch.includes(v))
  if (rz.join(',') !== re.join(',')) fail('C6 readme version sections', 'zh=' + rz.join(',') + ' en=' + re.join(','))
  else if (notInChangelog.length) fail('C6 readme version sections', 'not in CHANGELOG: ' + notInChangelog.join(','))
  else ok('C6 readme version sections (' + rz.length + ')')
}

// ---------- C6b README 覆盖最近发布版本（防版本小节过期） ----------
{
  const pkgVersion = JSON.parse(read('package.json')).version
  const sections = [...read('README.md').matchAll(/^### (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gm)].map(m => m[1])
  const isInternalBuild = (v) => /^\d+\.\d+\.\d+-\d+$/.test(v)
  const changelogVersions = [...read('CHANGELOG.md').matchAll(/^## (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/gm)].map(m => m[1]).filter(v => !isInternalBuild(v))
  const required = [...new Set([pkgVersion, ...changelogVersions.filter(v => v !== pkgVersion).slice(0, 3)])]
  const missing = required.filter(v => !sections.includes(v))
  if (missing.length) fail('C6b readme covers recent versions', 'missing: ' + missing.join(','))
  else ok('C6b readme covers recent versions (' + required.join(',') + ')')
}

// ---------- C22 README 行/段去重（0.15.3）：release 报的判据缺口——merge 造成 README 段重复而 27 checks 全绿 ----------
// 口径：只扫 README.md / README.en.md（不扩全仓，避免噪声）；「带标记的行」出现 >1 次 ⇒ 红，并报行号与原行。
// 带标记的行 = blockquote（> 开头）/ 段标题（# 开头）/ 含版本号 x.y.z / 含粗体 **…** 的行；代码块内不算（示例合法）。
// 白名单：合法重复逐条登记（目录行 / 示例 / badge），不许通配；删白名单项若该行真的重复则红。
{
  const c22Name = 'C22 README line/section dedup'
  const wlPath = 'criteria/readme-dup-allow.json'
  let allow = []
  try { const doc = JSON.parse(readFileSync(resolve(ROOT, wlPath), 'utf8')); allow = Array.isArray(doc.allow) ? doc.allow : [] } catch { allow = null }
  const bad = []
  if (allow === null) bad.push('白名单 ' + wlPath + ' 缺失或不可解析')
  else {
    for (const file of ['README.md', 'README.en.md']) {
      const lines = read(file).split(String.fromCharCode(10))
      const seen = new Map()
      let inFence = false
      lines.forEach((line, idx) => {
        const trimmed = line.trim()
        if (/^```/.test(trimmed)) { inFence = !inFence; return }
        if (inFence) return
        if (trimmed === '') return
        const marked = /^>/.test(trimmed) || /^#{1,6}\s/.test(trimmed) || /\d+\.\d+\.\d+/.test(trimmed) || /\*\*[^*]+\*\*/.test(trimmed)
        if (!marked) return
        const hit = seen.get(trimmed)
        if (hit === undefined) { seen.set(trimmed, [idx + 1]); return }
        hit.push(idx + 1)
      })
      for (const [text, hits] of seen) {
        if (hits.length < 2) continue
        const allowed = allow.some((a) => a && a.file === file && String(a.line || '') === text)
        if (!allowed) bad.push(file + ':' + hits.join(',') + ' 重复 ' + hits.length + ' 次: ' + text.slice(0, 70))
      }
    }
  }
  if (bad.length === 0) ok(c22Name + ' (README ×2；重复=0 或已白名单登记 ' + allow.length + ')')
  else fail(c22Name, bad.slice(0, 5).join(' ; ') + (bad.length > 5 ? ' …(+' + (bad.length - 5) + ')' : ''))
}

// ---------- C7 过期标记扫描（README/docs，排除 CHANGELOG） ----------
// B2（2026-12-07，Lead 15:14 ①）：待发布期的 README 必须声明「当前发布仍是上一个版本 + 新版本待发布」，
// 所以「待发布」不能全域禁——改为**限定用法**：只允许紧邻待发布版本号的行内使用（例如「0.15.2 待发布」），
// 且该版本必须确实是 CHANGELOG 里标注待发布的 package 版本；裸「待发布」作为状态标记仍红（防 0.14.2 那类陈旧声明）。
{
  const files = ['README.md', 'README.en.md',
    ...readdirSync(resolve(ROOT, 'docs')).filter(f => f.endsWith('.md')).map(f => 'docs/' + f)]
  const pkgVersion = JSON.parse(read('package.json')).version
  const headNote = (() => { try { const m = read('CHANGELOG.md').match(new RegExp('^## ' + String(pkgVersion).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' *[（(]([^)）]*)[)）]', 'm')); return m ? m[1] : '' } catch { return '' } })()
  const pendingKnown = /待发布|未发布|未单独发布/.test(headNote)
  const bad = []
  for (const f of files) {
    const text = read(f)
    for (const marker of ['HOLD', '待用户批准', '仍 HOLD']) {
      if (text.includes(marker)) bad.push(f + ' contains "' + marker + '"')
    }
    if (text.includes('待发布')) {
      const badLines = text.split('\\n').filter((ln) => ln.includes('待发布') && !(pendingKnown && ln.includes(pkgVersion)))
      if (badLines.length) bad.push(f + ' contains 非法「待发布」（只允许紧邻待发布版本 ' + pkgVersion + ' 的行内使用）: ' + String(badLines[0]).trim().slice(0, 60))
    }
  }
  if (bad.length === 0) ok('C7 no stale HOLD/pending markers（待发布用法限定到 ' + (pendingKnown ? pkgVersion : '无待发布期') + '）')
  else fail('C7 no stale markers', bad.join('; '))
}

// ---------- C8 不变量 I1–I7 中英各 7 行 ----------
{
  const count = (p) => (read(p).match(/^\| I[1-7] \|/gm) || []).length
  const nz = count('docs/PHILOSOPHY.md')
  const ne = count('docs/PHILOSOPHY.en.md')
  if (nz === 7 && ne === 7) ok('C8 invariants I1-I7 (7/7)')
  else fail('C8 invariants I1-I7', 'zh=' + nz + ' en=' + ne)
}

// ---------- C9 L1/L2/L3 术语映射中英各 3 行 ----------
{
  const has = (p, re) => re.test(read(p))
  const rezh = /\| L1 \/|L1 \/ 管理线/, reen = /L1 \/ manager line/
  if (has('docs/PHILOSOPHY.md', rezh) && has('docs/PHILOSOPHY.en.md', reen)) ok('C9 L1/L2/L3 glossary mapping')
  else fail('C9 L1/L2/L3 glossary mapping', 'missing L1/L2/L3 mapping rows in PHILOSOPHY (zh+en)')
}

// ---------- C10 关键字段已文档化 ----------
{
  const need = [
    ['README.md', 'subteamPolicy'],
    ['docs/AGENT-TEAMS.md', 'subteamPolicy'],
    ['docs/AGENT-TEAMS.md', 'parentTaskId'],
    ['docs/AGENT-TEAMS.md', 'parentTaskRef'],
    ['docs/AGENT-TEAMS.md', 'byTaskRef'],
    ['docs/AGENT-TEAMS.md', 'nullTaskRefCount'],
    ['docs/en/AGENT-TEAMS.md', 'parentTaskId'],
    ['docs/en/AGENT-TEAMS.md', 'parentTaskRef'],
    ['docs/en/AGENT-TEAMS.md', 'byTaskRef'],
    ['docs/en/AGENT-TEAMS.md', 'nullTaskRefCount'],
  ]
  const bad = need.filter(([f, k]) => !read(f).includes(k)).map(([f, k]) => f + ' missing ' + k)
  if (bad.length === 0) ok('C10 key fields documented')
  else fail('C10 key fields documented', bad.join('; '))
}

// ---------- C11 禁用措辞 / 站点版本链接 ----------
{
  const bad = []
  for (const f of ['README.md', 'README.en.md', 'docs/AGENT-TEAMS.md', 'docs/en/AGENT-TEAMS.md']) {
    if (/UIUX 0\.6 的 ?bento/i.test(read(f))) bad.push(f + ' still says "UIUX 0.6 bento"')
  }
  for (const f of ['docs/index.html', 'docs/en/index.html']) {
    if (existsSync(resolve(ROOT, f)) && /releases\/tag\/v\d+\.\d+\.\d+/.test(read(f))) bad.push(f + ' links a fixed release tag (use releases/latest)')
  }
  if (bad.length === 0) ok('C11 wording & site links')
  else fail('C11 wording & site links', bad.join('; '))
}

// ---------- C12 设计思想网页版（中/英）与 md/版本一致 ----------
{
  const pkg = JSON.parse(read('package.json'))
  const pages = ['docs/philosophy.html', 'docs/en/philosophy.html']
  const bad = []
  for (const p of pages) {
    if (!existsSync(resolve(ROOT, p))) { bad.push(p + ' missing'); continue }
    const html = read(p)
    for (const inv of ['I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7']) {
      if (!html.includes(inv)) bad.push(p + ' missing invariant ' + inv)
    }
    if (!/dsh-agent-lines\s+\d+\.\d+\.\d+/.test(html)) bad.push(p + ' missing version marker')
    else {
      const v = (html.match(/dsh-agent-lines\s+(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/) || [])[1]
      if (v !== pkg.version) bad.push(p + ' version ' + v + ' != package.json ' + pkg.version)
    }
    if (!/PHILOSOPHY\.md|PHILOSOPHY\.en\.md/.test(html)) bad.push(p + ' does not link the markdown source of truth')
    // 相对链接存在性
    for (const m of html.matchAll(/href="([^"]+)"/g)) {
      const href = m[1]
      if (/^(https?:|mailto:|#)/.test(href)) continue
      const target = href.split('#')[0]
      if (target === '' || target === './') continue
      if (!existsSync(resolve(ROOT, dirname(p), target))) bad.push(p + ' broken link ' + href)
    }
  }
  if (bad.length === 0) ok('C12 philosophy web pages (zh/en, invariants, version, links)')
  else fail('C12 philosophy web pages', bad.join('; '))
}

// ---------- C12b 设计思想白话版（小白友好） ----------
{
  const bad = []
  const pkgVersion = JSON.parse(read('package.json')).version
  for (const [rel, keyword] of [['docs/philosophy-plain.html', '白话'], ['docs/en/philosophy-plain.html', 'plain language']]) {
    if (!existsSync(resolve(ROOT, rel))) { bad.push(rel + ' missing'); continue }
    const html = read(rel)
    if (!html.includes(pkgVersion)) bad.push(rel + ' version != package.json')
    if (!html.includes(keyword)) bad.push(rel + ' missing keyword ' + keyword)
    if (!html.includes('philosophy.html')) bad.push(rel + ' must link the full philosophy page')
  }
  for (const rel of ['docs/index.html', 'docs/en/index.html']) {
    if (!read(rel).includes('philosophy-plain.html')) bad.push(rel + ' missing plain-version link')
  }
  const zhIndex = read('docs/index.html')
  const labels = (zhIndex.match(/>设计思想</g) || []).length
  if (labels !== 1) bad.push('docs/index.html must have exactly one 设计思想 nav entry (got ' + labels + ')')
  if (bad.length === 0) ok('C12b plain-language philosophy pages (zh/en, version, links, single entry)')
  else fail('C12b plain-language philosophy pages', bad.join('; '))
}

// ---------- C13 AGENTS.md 与代码一致（防 AI 契约漂移） ----------
{
  const bad = []
  if (!existsSync(resolve(ROOT, 'AGENTS.md'))) bad.push('AGENTS.md missing')
  else {
    const agents = read('AGENTS.md')
    const tools = read('lib/tools.js')
    const actualTools = [...new Set([...tools.matchAll(/name: '(line_[a-z_]+)'/g)].map(m => m[1]))].sort()
    // 1) 工具数量声明
    const claim = agents.match(/\((\d+) tools\)/)
    if (claim === null) bad.push('AGENTS.md missing "(N tools)" claim')
    else if (Number(claim[1]) !== actualTools.length) bad.push('AGENTS.md claims ' + claim[1] + ' tools but code has ' + actualTools.length)
    // 2) 声明的工具都存在，且每个工具都被提到
    // 豁免 DB 表/列等非工具标识（工具名与表名都可能以 line_ 开头）
    const NON_TOOL_IDS = new Set(['line_events', 'line_id', 'line_ids'])
    const mentioned = new Set([...agents.matchAll(/`(line_[a-z_]+)`/g)].map(m => m[1]).filter(id => !NON_TOOL_IDS.has(id)))
    for (const t of mentioned) if (!actualTools.includes(t)) bad.push('AGENTS.md mentions unknown tool ' + t)
    for (const t of actualTools) if (!mentioned.has(t)) bad.push('AGENTS.md omits tool ' + t)
    // 3) schema 版本与代码一致
    const sv = agents.match(/Schema version \| \*\*(\d+)\*\*/)
    // 0.14.5 V5：schema 版本改由 store.js 的 SCHEMA_VERSION 单一来源派生（迁移按它比较 user_version），
    // 兼容旧写法 PRAGMA user_version = N;（旧版本 store.js）。
    const storeSrc = read('lib/store.js')
    const codeSv = (storeSrc.match(/const SCHEMA_VERSION = (\d+)/) || storeSrc.match(/PRAGMA user_version = (\d+);/) || [])[1]
    if (sv === null) bad.push('AGENTS.md missing schema version')
    else if (sv[1] !== codeSv) bad.push('AGENTS.md schema ' + sv[1] + ' != store.js ' + codeSv)
    // 4) 引擎版本与 package.json 一致
    const pkg = JSON.parse(read('package.json'))
    for (const [label, ver] of [['node', pkg.engines?.node], ['dsh', pkg.engines?.dsh]]) {
      if (ver !== undefined && !agents.includes(ver)) bad.push('AGENTS.md missing ' + label + ' range ' + ver)
    }
    // 5) 配置键表与代码一致
    const section = (agents.split('## 2. Configuration keys')[1] || '').split('\n## ')[0]
    const keys = [...section.matchAll(/^\| `([a-zA-Z][a-zA-Z0-9]*)` \|/gm)].map(m => m[1])
    if (keys.length === 0) bad.push('AGENTS.md config table not parsed')
    const indexJs = read('lib/index.js')
    for (const k of keys) {
      const known = k === 'lines' || new RegExp('(^|[^a-zA-Z])' + k + '([^a-zA-Z]|$)').test(indexJs)
      if (!known) bad.push('AGENTS.md documents unknown config key ' + k)
    }
    for (const k of ['createFrom', 'allowCreate', 'allowClaim', 'maxLines', 'ackTimeoutMs', 'bootstrapOnCreate', 'dbPath', 'transport']) {
      if (!keys.includes(k)) bad.push('AGENTS.md config table omits ' + k)
    }
    // 6) AGENTS.md 内相对链接可解析
    for (const m of agents.matchAll(/\]\(([^)]+)\)/g)) {
      const href = m[1]
      if (/^(https?:|mailto:|#)/.test(href)) continue
      const target = href.split('#')[0]
      if (!target) continue
      if (!existsSync(resolve(ROOT, target))) bad.push('AGENTS.md broken link ' + href)
    }
  }
  if (bad.length === 0) ok('C13 AGENTS.md matches code (tools/schema/engines/config keys/links)')
  else fail('C13 AGENTS.md matches code', bad.join('; '))
}

// ---------- C14 发布声明内部一致（防"包 0.12.0、站点 0.11.6"） ----------
{
  const noteZh = read('docs/index.html').match(/最新版本：<b>v(\d+\.\d+\.\d+)<\/b>/)
  const noteEn = read('docs/en/index.html').match(/Latest version: <b>v(\d+\.\d+\.\d+)<\/b>/)
  const miz = JSON.parse(read('docs/market-index.json')).plugins?.[0] ?? {}
  const mie = JSON.parse(read('examples/market-index.json')).plugins?.[0] ?? {}
  // 版本声明（GitHub 发布口径）：站点中英 + package.json 必须同值。
  const pkgVersion = JSON.parse(read('package.json')).version
  const vals = {
    'package.json': pkgVersion,
    'docs/index.html': noteZh === null ? null : noteZh[1],
    'docs/en/index.html': noteEn === null ? null : noteEn[1],
  }
  const missing = Object.entries(vals).filter(([, v]) => v === null || v === undefined).map(([k]) => k)
  const values = [...new Set(Object.values(vals).filter(v => v !== null && v !== undefined))]
  if (missing.length) fail('C14 release claims present', 'missing: ' + missing.join(','))
  else if (values.length !== 1) fail('C14 release claims consistent', JSON.stringify(vals))
  else ok('C14 release claims consistent (' + values[0] + ')')

  // C14c market-index 是 **npm registry 索引**（字段 source.type=npm / publishTimestamp），不是 GitHub 发布声明。
  // 72h npm 窗口期里它必然落后于 site 版本：只要求两处自洽 + **不得超前于 package.json**（提前声称已上 npm 即造假）。
  const miVals = {
    'docs/market-index.json#dist-tags.latest': miz['dist-tags']?.latest ?? null,
    'docs/market-index.json#versions[0]': miz.versions?.[0]?.version ?? null,
    'examples/market-index.json#dist-tags.latest': mie['dist-tags']?.latest ?? null,
    'examples/market-index.json#versions[0]': mie.versions?.[0]?.version ?? null,
  }
  const miValues = [...new Set(Object.values(miVals).filter(v => v !== null && v !== undefined))]
  const miMissing = Object.entries(miVals).filter(([, v]) => v === null || v === undefined).map(([k]) => k)
  const cmp = (a, b) => { const pa = a.split('.').map(Number); const pb = b.split('.').map(Number); for (let i = 0; i < 3; i += 1) { if (pa[i] !== pb[i]) return pa[i] - pb[i] } return 0 }
  if (miMissing.length) fail('C14c market-index present', 'missing: ' + miMissing.join(','))
  else if (miValues.length !== 1) fail('C14c market-index self-consistent', JSON.stringify(miVals))
  else if (cmp(miValues[0], pkgVersion) > 0) fail('C14c market-index must not lead package.json', 'market-index=' + miValues[0] + ' > package.json=' + pkgVersion + '（npm 索引不得提前声称已发布）')
  else ok('C14c market-index self-consistent (' + miValues[0] + ' <= package.json ' + pkgVersion + ')')
}


// ③ RED_DOUBLE_VERDICT：SKIP 结论登记表——输出前与 checks 按名对账，同名既 SKIP 又 PASS ⇒ 直接红。
const skipNames = new Set()
const noteSkip = (name, detail) => { skipNames.add(name); (jsonOutput ? console.error : console.log)('SKIP ' + name + ' (' + detail + ')') }
// ---------- C14d npm 真值（P2/B1 2026-12-06；2026-12-08 直连修复）：声明已发布 ⇒ registry 问真值，问不到 = 未检不装绿 ----------
// 稳定性修复（Lead 2026-12-08 09:55 派单）：原先用 npm CLI（实测单次 78–79s，curl 同 URL 1.3s），8s 预算必然超时
// ⇒ 同一树同一命令时红时绿（发布闸不可复现）。改为直连 registry HTTP(S)（lib/registry-probe.mjs，8s + 1 次重试，共 ≤~17s）。
// 三态保持：可解析 ⇒ ok/mismatch（按版本真值）；超时/不可达/不可解析 ⇒ UNVERIFIED（rc=2，不装绿）；--json 的 npmTruth 字段语义不变。
{
  const c14dName = C14D_NAME
  const registryBase = process.env.DSH_NPM_REGISTRY || 'https://registry.npmjs.org'
  if (process.env.DSH_DEBUG_BASE === '1') console.error('DBG_CHILD_BASE=' + registryBase)
  const pkgName = JSON.parse(read('package.json')).name
  const pkgVersion = JSON.parse(read('package.json')).version  // P2：C14d 在 C14 块外，版本自取（块间局部不得跨用）
  // B2（0.15.2）：package 版本若在 CHANGELOG.md 标注为待发布/未发布态（C20 词表），不做 registry 对账——
  // 待发布版本在 registry 必然缺席，属预期而非「声明与事实不符」；release 线发布后状态词转已发布，本判据自动恢复对账。
  const headNote = (() => { try { const m = read('CHANGELOG.md').match(new RegExp('^## ' + String(pkgVersion).replace(/[.*+?^${}()|[\]\\]/g, '\$&') + ' *[（(]([^)）]*)[)）]', 'm')); return m ? m[1] : '' } catch { return '' } })()
  const pendingWord = /待发布|未发布|未单独发布/.test(headNote)
  const probe = npmTruthArg === 'off'
    ? null
    : await probeRegistry({ base: registryBase, pkgName, pkgVersion, timeoutMs: 12000, retries: 2 })  // 0.15.4：实测单次 2.18/4.05/10.00s，旧预算(8s×2)在已发布态抖动
  const probeNote = probe === null ? '' : ('registry ' + (probe.via || 'https') + ' elapsed=' + probe.elapsedMs + 'ms attempts=' + probe.attempts + (probe.error ? ' err=' + probe.error : ''))
  if (npmTruthArg === 'off') {
    npmTruthResult = 'off'
    checks.push({ name: c14dName, pass: true, detail: 'SKIP-EXPECTED (用户显式 --npm-truth=off; 知情跳过真值检查)' })
    noteSkip(c14dName, '用户显式关闭 npm 真值检查（--npm-truth=off）')
  } else if (pendingWord) {
    // ②（Lead 2026-12-07 15:14）：待发布豁免不是代码自说自话——必须登记 criteria/expected-skips.json；
    // 且发布后必须失效：只要 registry 能看到 latest === pkgVersion，待发布声明即过期，直接红（仍 skip 即红）。
    const expectedSkip = isExpectedSkip(c14dName, PENDING_MISSING)
    const latest = probe.reachable && probe.latest ? probe.latest : null  // 仅用于 detail 展示
    const verdict = decideRegistryTruth({ pkgVersion, pendingWord, headNote, probe })
    if (verdict.result === 'mismatch') {
      npmTruthResult = 'mismatch'
      fail(c14dName, verdict.reason)  // 发布后守门（②）：registry 已见该版本 ⇒ 待发布声明过期，豁免失效
    } else if (expectedSkip) {
      npmTruthResult = 'pending'
      checks.push({ name: c14dName, pass: true, detail: 'SKIP-EXPECTED (待发布版本 ' + pkgVersion + ' 不做 registry 对账——CHANGELOG 状态词: ' + headNote.trim() + '；已登记 ' + expectedSkipsPath + '；registry latest=' + (latest === null ? '未取到' : latest) + '；' + probeNote + ')' })
      noteSkip(c14dName, PENDING_MISSING)
    } else {
      npmTruthResult = 'na'
      checks.push({ name: c14dName, pass: true, detail: 'UNVERIFIED (缺对象:白名单登记; 待发布豁免未在 ' + expectedSkipsPath + ' 登记——按 P1 四态计未检)' })
      noteSkip(c14dName, '缺对象:白名单登记（待发布豁免未登记）')
    }
  } else {
    const verdict = decideRegistryTruth({ pkgVersion, pendingWord, headNote, probe })
    if (verdict.result === 'ok') {
      npmTruthResult = 'ok'
      ok(c14dName + ' (' + verdict.reason + '；' + probeNote + ')')
    } else if (verdict.result === 'mismatch') {
      npmTruthResult = 'mismatch'
      fail(c14dName, verdict.reason + '；' + probeNote)
    } else {
      npmTruthResult = 'na'
      checks.push({ name: c14dName, pass: true, detail: 'UNVERIFIED (' + verdict.reason + '；' + probeNote + ')' })
      noteSkip(c14dName, '缺对象:npm registry 可达性（直连 registry 未取得真值）')
    }
  }
}

// ---------- C20 CHANGELOG 中英状态词互锁（P3/B1 2026-12-06）：同一版本两侧必须同态，一侧改了没跟 = 红 ----------
// 口径（实测存量形态后定）：标题括号 = 日期 + 可选状态词 + 可选扩展注（0.14.3/0.11.6 有合法复合注）。
// 词表内词 = 该态；词表外 = unspecified（与真未声明同态面）；同态比对的红锚 = 异态，一侧改了另一侧没跟。
{
  const c20Name = 'C20 changelog zh/en state-word parity'
  // P3-B（B1 四修 a）：0.11.6 原史复合注「未单独发布」≡ en 原史 unreleased/folded——不改历史，只补映射（两侧同态）。
  // P3-B 修：'unreleased' 含子串 'released'，EN_WORDS 先匹配更具体的词（includes 无词边界）——两注释行置于词表三行之上，保持 from 锚形态稳定。
  const ZH_WORDS = ['已发布', '待发布', '待·发布', '未发布', '未单独发布']
  const EN_WORDS = ['unreleased', 'pending release', 'released']
  const zhMap = { '已发布': 'released', '待发布': 'pending release', '待·发布': 'pending release', '未发布': 'unreleased', '未单独发布': 'unreleased' }
  // P3-A（B1 四修 b）：状态位词 fail-closed——段含状态域 token（发布|release|tag|pending|soon）但既非词表词也非登记扩展注 ⇒ 红。
  // 两侧同改非法词（马上发布/very soon）不再以 unspecified=unspecified 同态装绿（Lead 09:42 复现形态）。
  const STATUS_DOMAIN = /发布|release|tag|pending|soon/i
  const KNOWN_NOTES = ['已打 tag', 'GitHub Release 为预发布', 'tagged', 'npm pending']  // 登记扩展注（真实语料 61+61 头枚举实测，仅此四段，见 evidence）
  const scanStatus = (raw, words) => {
    const rest = raw.replace(/^\d{4}-\d{2}-\d{2}\s*(?:[，,]\s*)?/, '').trim()
    const out = []
    for (const seg of rest.split(/[；;，,]/)) {
      const s = seg.trim()
      if (!s) continue
      if (STATUS_DOMAIN.test(s) && !words.some((w) => s.includes(w)) && !KNOWN_NOTES.includes(s)) out.push(s)
    }
    return out
  }
  const heads = (p) => [...read(p).matchAll(/^## (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)[ \t]*[（(]([^)）]*)[)）]/gm)]
  const findZh = (raw) => {
    const rest = raw.replace(/^\d{4}-\d{2}-\d{2}\s*(?:[，,]\s*)?/, '').trim()
    for (const w of ZH_WORDS) if (rest.includes(w)) return zhMap[w]
    return 'unspecified'
  }
  const findEn = (raw) => {
    const rest = raw.replace(/^\d{4}-\d{2}-\d{2}\s*(?:,\s*)?/, '').trim()
    for (const w of EN_WORDS) if (rest.includes(w)) return w
    return 'unspecified'
  }
  const hz = heads('CHANGELOG.md').map(m => [m[1], findZh(m[2]), m[2]])
  const he = heads('CHANGELOG.en.md').map(m => [m[1], findEn(m[2]), m[2]])
  const vz = hz.map(x => x[0]), ve = he.map(x => x[0])
  if (vz.join(',') !== ve.join(',')) fail(c20Name, '版本序列不一致 zh=' + vz.join(',') + ' en=' + ve.join(',') + '（须同序才可比态；序列本体由 C4 把守）')
  else {
    const bad = []
    for (let i = 0; i < hz.length; i += 1) {
      const [v, z] = hz[i]
      const [, e] = he[i]  // P3 修：e 取第二元素（原逗号声明取到整数组）
      if (z !== e) bad.push(v + ' 状态不同: zh=' + (z === 'unspecified' ? '(未声明)' : z) + ' en=' + (e === 'unspecified' ? '(undeclared)' : e) + '——一侧改了另一侧没跟')
      // P3-A fail-closed：词表外状态位词（两侧同改非法词也必红，不再同态装绿）
      const badZ = scanStatus(hz[i][2], ZH_WORDS)
      const badE = scanStatus(he[i][2], EN_WORDS)
      if (badZ.length) bad.push(v + ' 词表外状态位词(zh): ' + JSON.stringify(badZ) + '（fail-closed：状态位词必须用词表或登记扩展注）')
      if (badE.length) bad.push(v + ' 词表外状态位词(en): ' + JSON.stringify(badE) + '（fail-closed：状态位词必须用词表或登记扩展注）')
    }
    // G-P3-c：互指双向句（互指链接 + 状态词声明句，两侧必须都在——判据与文档互相锚定）
    const zhText = read('CHANGELOG.md'), enText = read('CHANGELOG.en.md')
    if (!zhText.includes('](CHANGELOG.en.md') || !zhText.includes('状态词')) bad.push('zh 侧缺互指链接或状态词声明句')
    if (!enText.includes('](CHANGELOG.md') || !enText.includes('state words')) bad.push('en 侧缺互指链接或状态词声明句')
    if (bad.length === 0) ok(c20Name + ' (' + vz.length + ' versions, all aligned)')
    else fail(c20Name, bad.join('; '))
  }
}

// ---------- C14b 发布声明 == 最高 git tag（防"未发布却说已发布"） ----------
{
  const released = (read('docs/index.html').match(/最新版本：<b>v(\d+\.\d+\.\d+)<\/b>/) || [])[1] ?? null
  let tags = []
  try {
    tags = execFileSync('git', ['tag', '--sort=-v:refname'], { cwd: ROOT, encoding: 'utf8', timeout: 5000 })
      .split('\n').map(t => t.trim()).filter(Boolean).map(t => t.replace(/^v/, ''))
  } catch { tags = [] }
  if (tags.length === 0) {
    // P1（B1）：无 git tag 是「缺对象」——SKIP 行写缺谁；登记态=SKIP-EXPECTED（INFO），未登记态=UNVERIFIED（rc=2）。
    const c14bName = 'C14b release claims match tag'
    const missingObject = 'git tag'
    const expectedSkip = isExpectedSkip(c14bName, missingObject)
    checks.push({ name: c14bName, pass: true, detail: (expectedSkip
      ? 'SKIP-EXPECTED (缺对象:' + missingObject + '; 白名单 criteria/expected-skips.json 登记)'
      : 'UNVERIFIED (缺对象:' + missingObject + '; 未登记白名单)') })
    noteSkip(c14bName, '缺对象:' + missingObject + (expectedSkip ? '（预期跳过·白名单登记）' : '（意外跳过⇒UNVERIFIED rc=2）'))
  } else if (released === null) {
    fail('C14b release claims match tag', 'no released version parsed from docs/index.html')
  } else if ((() => { try { const m = read('CHANGELOG.md').match(new RegExp('^## ' + String(released).replace(/[.*+?^${}()|[\\]/g, '\$&') + ' *[（(]([^)）]*)[)）]', 'm')); return m ? /待发布|未发布|未单独发布/.test(m[1]) : false } catch { return false } })()) {
    // B2（0.15.2）：released 版本在 CHANGELOG 标注待发布 ⇒ 不对账 tag——发布序列（commit→tag→复跑门禁→publish）的 tag 阶段未到，tag 滞后属预期；发布后状态词转已发布自动恢复。
    const expectedSkipB = isExpectedSkip(C14B_NAME, PENDING_MISSING)
    if (expectedSkipB) {
      checks.push({ name: C14B_NAME, pass: true, detail: 'SKIP-EXPECTED (待发布版本 ' + released + ' 不对账 tag——发布序列 tag 阶段未到；已登记；发布后恢复)' })
      noteSkip(C14B_NAME, PENDING_MISSING)
    } else {
      checks.push({ name: C14B_NAME, pass: true, detail: 'UNVERIFIED (缺对象:白名单登记; 待发布 tag 豁免未登记)' })
      noteSkip(C14B_NAME, '缺对象:白名单登记（待发布 tag 豁免未登记）')
    }
  } else if (released !== tags[0]) {
    fail('C14b release claims match tag', 'released=' + released + ' tag=' + tags[0] + '（按发布序列：commit→打 tag→复跑门禁→publish）')
  } else {
    ok('C14b release claims match tag (' + released + ')')
  }
}


// ---------- D1 错误码表覆盖（代码 ↔ 中英表三向一致） ----------
{
  const codeSrc = read('lib/tools.js') + read('lib/store.js') + read('lib/index.js') + read('lib/protocol.js') + read('lib/delivery.js') + read('lib/team-workspace.js') + read('lib/capabilities.js') + read('bin/dsh-agent-lines.js')
  // ⑰-D1 修正（manager 09:40）：(?<!DSH_) 排除环境变量名——DSH_LINE_TURN_STUCK_MS 的子串 LINE_TURN_STUCK_MS 是配置项不是错误码，
  // 不得要求进错误码表（否则逼人用填充污染表 = D845 族）；DSH_ 开头 = 配置口径。
  const codeSet = new Set([...codeSrc.matchAll(/(?<!DSH_)LINE_[A-Z0-9_]+/g)].map(m => m[0]).filter(c => c !== 'LINE_RE'))
  const tableSet = (p) => new Set(read(p).split('\n').filter(l => l.startsWith('|')).flatMap(l => [...l.matchAll(/LINE_[A-Z0-9_]+/g)].map(m => m[0])))
  const zh = tableSet('docs/PROTOCOL.md')
  const en = tableSet('docs/PROTOCOL.en.md')
  const missingZh = [...codeSet].filter(c => !zh.has(c)).sort()
  const ghostZh = [...zh].filter(c => !codeSet.has(c)).sort()
  const missingEn = [...codeSet].filter(c => !en.has(c)).sort()
  const ghostEn = [...en].filter(c => !codeSet.has(c)).sort()
  const zhEnDiff = [...new Set([...[...zh].filter(c => !en.has(c)).map(c => 'zh-only:' + c), ...[...en].filter(c => !zh.has(c)).map(c => 'en-only:' + c)])].sort()
  const bad = []
  if (missingZh.length) bad.push('missing in zh: ' + missingZh.join(','))
  if (ghostZh.length) bad.push('ghost in zh: ' + ghostZh.join(','))
  if (missingEn.length) bad.push('missing in en: ' + missingEn.join(','))
  if (ghostEn.length) bad.push('ghost in en: ' + ghostEn.join(','))
  if (zhEnDiff.length) bad.push('zh/en differ: ' + zhEnDiff.join(','))
  if (bad.length === 0) ok('D1 error-code table covers code (' + codeSet.size + ')')
  else fail('D1 error-code table covers code', bad.join('; '))
}

// ---------- C15 README 当前发布版本 == 声明态版本（防状态描述过期；B2 2026-12-07 待发布期口径） ----------
// 待发布期（package 版本在 CHANGELOG 标注待发布）：README「当前发布」必须仍写**上一个已发布版本**（未发布不得冒充已发布），
// 且必须点名待发布版本；发布后状态词转已发布，本条自动回到 == package.json 的严口径。
{
  const pkgVersion = JSON.parse(read('package.json')).version
  const esc = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const headNote = (() => { try { const m = read('CHANGELOG.md').match(new RegExp('^## ' + esc(pkgVersion) + ' *[（(]([^)）]*)[)）]', 'm')); return m ? m[1] : '' } catch { return '' } })()
  const pending = /待发布|未发布|未单独发布/.test(headNote)
  const prevReleased = (() => {
    const versions = [...read('CHANGELOG.md').matchAll(/^## (\d+\.\d+\.\d+)/gm)].map((m) => m[1])
    return versions.find((v) => v !== pkgVersion) ?? null
  })()
  const expectVersion = pending ? prevReleased : pkgVersion
  const targets = [
    // 2026-12-08（用户 19:55 业务化改写）：README 开头改「当前版本：x.y.z」口径——C15 同时认「当前发布 / 当前版本」与「Current release / Current」，
    // 【收窄条件（QA 20:34 建议②，写死在这里避免无限期兼容）】**0.17.0 起**（当前 README 两文件已是新措辞，但夹具与历史副本仍需跑旧措辞）
    // 删除对旧措辞（「当前发布：」/「Current release:」）的兼容分支，只保留 /当前版本[：:]/ 与 /Current[：:]/；收窄前须确认 w12 夹具已无旧措辞锚（当前：README 两文件旧措辞 0 命中）。
    // 在此之前保留兼容：0.15.x/0.16.x 的既有 README 与分支副本仍可能是旧措辞（判据要能跑历史树）。
    // 语义不变（仍是「声明态当前版本」），只是措辞更业务化；两态判定逻辑（pending 期望上一版 / 已发布期望本版）不动。
    ['README.md', /当前(?:发布|版本)[：:]\s*v?(\d+\.\d+\.\d+)/],
    ['README.en.md', /Current(?: release)?[：:]\s*v?(\d+\.\d+\.\d+)/],
  ]
  const bad = []
  if (pending && expectVersion === null) bad.push('待发布期找不到上一个已发布版本（CHANGELOG 扫描失败）')
  for (const [file, re] of targets) {
    const text = read(file)
    const m = text.match(re)
    if (!m) bad.push(file + ': 未找到「当前发布/Current release」版本行')
    else if (m[1] !== expectVersion) bad.push(file + ': ' + m[1] + '（expect ' + expectVersion + (pending ? '——' + pkgVersion + ' 待发布，当前发布仍是上一个已发布版本' : '') + '）')
    else if (pending && !text.includes(pkgVersion)) bad.push(file + ': 待发布期必须点名 ' + pkgVersion)
  }
  if (bad.length === 0) ok('C15 README current release matches declared state (' + expectVersion + (pending ? '；' + pkgVersion + ' 待发布' : '') + ')')
  else fail('C15 README current release matches declared state', bad.join('; '))
}

// ---------- C16 README 版本小节「未发布候选」不得用于已发布版本（防文档漂移） ----------
{
  const pkgVersion = JSON.parse(read('package.json')).version
  let tags = []
  try {
    tags = execFileSync('git', ['tag', '--sort=-v:refname'], { cwd: ROOT, encoding: 'utf8', timeout: 5000 })
      .split(String.fromCharCode(10))
      .map(t => t.trim()).filter(Boolean).map(t => t.replace(/^v/, ''))
  } catch { tags = [] }
  const released = new Set([pkgVersion, ...tags])
  const bad = []
  let scanned = 0
  let releasedHit = 0
  for (const file of ['README.md', 'README.en.md']) {
    const lines = read(file).split(String.fromCharCode(10))
    for (const line of lines) {
      const m = line.match(/^###\s+(\d+\.\d+\.\d+)(?:-[0-9A-Za-z.-]+)?/)
      if (!m) continue
      scanned += 1
      if (released.has(m[1])) releasedHit += 1
      if (!/未发布候选|unreleased candidate/i.test(line)) continue
      if (released.has(m[1])) bad.push(file + ': ' + m[1] + ' 已是发布版本（package/tag），不得标「未发布候选」')
    }
  }
  if (bad.length > 0) fail('C16 README unreleased-candidate only for unreleased versions', bad.join('; '))
  else if (scanned < 1) fail('C16 未扫到任何版本小节（README 结构可能已变），判据空扫', 'scanned=0')
  else if (releasedHit < 1) fail('C16 未扫到任何已发布版本小节，判据可能假绿', 'scanned=' + scanned + ' releasedHit=0')
  else ok('C16 README unreleased-candidate only for unreleased versions (scanned=' + scanned + ', releasedHit=' + releasedHit + ')')
}

// ---------- C17 门禁脚本参数 fail-closed（0.14.2 QA C7.1/C7.2/C7.6/C7.8：清单从 package.json 派生，N 脚本 x {--bogus-arg,--help} + 路径取值 fail-closed；不写死任何脚本名单） ----------
{
  // 探针会再起这些脚本的子进程；若某脚本的守卫将来被删（回归），子进程会跑完整检查并可能再次进入本段
  // -> 递归 fork（docs 探 docs 无限套）。故：本进程若本身是「探针调用」（argv 带探针参数），说明参数解析已经
  // 失效（否则守卫早就 exit 3/0 了），此时跳过 C17 —— 回归表现为父层 C17 红，而不是进程风暴。
  // 正常调用（无参数 / --json）不带探针参数，C17 必然执行，无法被环境变量或开关绕过。
  // 子进程额外带 DSH_GATE_ARGS_PROBE=1 仅作探针标记（便于排查），**不作为跳过条件** —— 否则等于给 C17 开后门。
  const PROBE_ENV = 'DSH_GATE_ARGS_PROBE'
  const probeArgv = process.argv.slice(2)
  const isProbeInvocation = probeArgv.some((a) => a === '--bogus-arg' || a === '--help' || a === '-h')
  if (!isProbeInvocation) {
    // 1) 脚本清单从 package.json 派生（不硬编码，QA C7.8①）：npm test / test:unit / test:board-e2e 三段按 && 拆分去重。
    //    链上新接一个门禁脚本就自动纳入本判据。**不引入 --package**（QA v0.8 / Lead 11:56:57：
    //    「外部喂一份改过的 package.json」本身是作弊面，门禁参数面最小化）；反向验改用 git worktree（C7.8③）。
    const pkgScripts = JSON.parse(read('package.json')).scripts ?? {}
    const CHAIN_KEYS = ['test', 'test:unit', 'test:board-e2e']
    const derived = []
    for (const key of CHAIN_KEYS) {
      const chain = pkgScripts[key]
      if (typeof chain !== 'string') continue
      for (const part of chain.split('&&')) {
        for (const m of part.matchAll(/node scripts\/([\w.-]+\.mjs)/g)) {
          if (!derived.includes(m[1])) derived.push(m[1])
        }
      }
    }
    // 防空扫（不写死名单，QA C7.8①）：三条派生链必须都存在且非空；派生数下限拦住「链被掏空」。
    const MIN_DERIVED = 4
    const problems = []
    for (const key of CHAIN_KEYS) {
      const chain = pkgScripts[key]
      if (typeof chain !== 'string' || chain.trim() === '') problems.push('package.json scripts.' + key + ' 缺失或为空（派生链被掏空，判据空扫）')
    }
    if (derived.length === 0) problems.push('派生脚本数=0（package.json 的 scripts 链未解析到任何 node scripts/*.mjs，判据空扫）')
    else if (derived.length < MIN_DERIVED) problems.push('派生脚本数=' + derived.length + ' < 下限 ' + MIN_DERIVED + '（链结构可能被改，判据接近空扫）')
    const jsonMode = probeArgv.includes('--json')
    if (!jsonMode) console.log('C17 派生门禁脚本数: ' + derived.length + ' -> ' + derived.join(', '))

    const scriptPath = (script) => resolve(ROOT, 'scripts', script)
    const isGuarded = (script) => existsSync(scriptPath(script)) && /guardArgs\s*\(/.test(read('scripts/' + script))
    // 判定行：行首 PASS/FAIL，或 "X: PASS (n checks)" 汇总行（0.14.1 的假绿形态）
    const hasVerdictLine = (text) => /^(?:PASS|FAIL) /m.test(text) || /: (?:PASS|FAIL) \(/.test(text)
    const probe = (script, argv) => {
      try {
        const stdout = execFileSync(process.execPath, [scriptPath(script), ...argv], {
          cwd: ROOT,
          encoding: 'utf8',
          timeout: 120000,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, [PROBE_ENV]: '1' },
        })
        return { status: 0, stdout: String(stdout), stderr: '' }
      } catch (error) {
        return {
          status: typeof error.status === 'number' ? error.status : -1,
          stdout: String(error.stdout ?? ''),
          stderr: String(error.stderr ?? ''),
        }
      }
    }

    // 2) 每个派生脚本都必须已接守卫：--bogus-arg -> exit 3 且无判定行；--help -> exit 0 且无判定行。
    //    未接守卫不做「静默跳过」（跳过 = 永远绿），而是显式 FAIL 并点名。
    for (const script of derived) {
      if (!existsSync(scriptPath(script))) {
        problems.push(script + ' 在 scripts/ 下不存在（package.json 链与文件不一致）')
        continue
      }
      if (!isGuarded(script)) {
        problems.push(script + ' 未接 guard（脚本顶部没有调用 args-guard.mjs 的 guardArgs）')
        continue
      }
      const bogus = probe(script, ['--bogus-arg'])
      const bogusAll = bogus.stdout + bogus.stderr
      if (bogus.status !== 3) problems.push(script + ' --bogus-arg exit=' + bogus.status + '（期望 3）')
      if (!/未知参数/.test(bogusAll)) problems.push(script + ' --bogus-arg 未提示「未知参数」')
      if (hasVerdictLine(bogus.stdout)) problems.push(script + ' --bogus-arg 仍打印 PASS/FAIL 判定行（假绿）')
      const help = probe(script, ['--help'])
      if (help.status !== 0) problems.push(script + ' --help exit=' + help.status + '（期望 0）')
      if (!help.stdout.includes(script)) problems.push(script + ' --help stdout 未含脚本名')
      if (!help.stdout.includes('--help')) problems.push(script + ' --help stdout 未含 --help')
      if (hasVerdictLine(help.stdout)) problems.push(script + ' --help 仍打印判定行（说明参数解析晚于检查）')
    }

    // 3) C7.4 取值是路径也必须 fail-closed，且「= 形式」必须解析（QA v0.7）：
    //    --file=<存在的文件> -> rc=0；--file=<不存在> 与空格形式不存在 -> rc=3（不得静默回落默认被检文件，也不得用 2）。
    //    目标不写死：从派生脚本源码里找「guardArgs 白名单声明了 --file <path>」的脚本，自动纳入矩阵。
    const FILE_FLAG_RE = /['"]--file\s+<[^>]+>['"]/
    const fileTargets = derived.filter((script) => existsSync(scriptPath(script)) && FILE_FLAG_RE.test(read('scripts/' + script)))
    if (fileTargets.length === 0) problems.push('未从派生脚本里推导出任何声明 --file <path> 的脚本（判据空扫）')
    for (const script of fileTargets) {
      const fileCases = [
        [['--file=web/nope.html'], 3],
        [['--file', 'web/nope.html'], 3],
        [['--file=web/board.html'], 0],
      ]
      for (const [fileArgv, expect] of fileCases) {
        const res = probe(script, fileArgv)
        const label = script + ' ' + fileArgv.join(' ')
        if (res.status !== expect) problems.push(label + ' exit=' + res.status + '（期望 ' + expect + '：= 形式必须解析，路径不存在必须 3 且不回落默认文件）')
        if (expect === 3 && hasVerdictLine(res.stdout)) problems.push(label + ' 仍打印 PASS/FAIL 判定行（静默回落默认文件=假绿）')
      }
    }

    if (problems.length === 0) ok('C17 门禁脚本参数 fail-closed（' + derived.length + ' scripts x 2 modes + --file 取值）')
    else fail('C17 门禁脚本参数 fail-closed', problems.join('; '))
  }
}

// ---------- C18 args-guard 入参自校验（0.14.2 QA C7.7 / Lead C18：防「脚本都调 guard、guard 自己不校验」的新假绿入口） ----------
{
  const probeArgv = process.argv.slice(2)
  const isProbeInvocation = probeArgv.some((a) => a === '--bogus-arg' || a === '--help' || a === '-h')
  if (!isProbeInvocation) {
    // 判据对象是 guard 本身：直接 import 后传非法声明，必须在子进程里非 0 退出且报错来自入参自校验。
    const guardUrl = pathToFileURL(resolve(ROOT, 'scripts/lib/args-guard.mjs')).href
    const cases = [
      ['guardArgs() 无入参', 'm.guardArgs()'],
      ['guardArgs({}) 缺 script', 'm.guardArgs({})'],
      ['guardArgs known 条目畸形', "m.guardArgs({ script: 'x.mjs', known: ['--ok <v>', 'not a flag'] })"],
    ]
    const problems = []
    for (const [label, expr] of cases) {
      const code = 'import(' + JSON.stringify(guardUrl) + ').then((m) => { ' + expr + ' })'
      let res
      try {
        execFileSync(process.execPath, ['-e', code], { cwd: ROOT, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] })
        res = { status: 0, stderr: '' }
      } catch (error) {
        res = { status: typeof error.status === 'number' ? error.status : -1, stderr: String(error.stderr ?? '') }
      }
      if (res.status === 0) problems.push('args-guard 入参自校验缺失：' + label + ' 仍以 0 退出（假绿入口）')
      else if (!/guardArgs:/.test(res.stderr)) problems.push('args-guard 入参自校验异常路径不符：' + label + ' exit=' + res.status)
    }
    if (problems.length === 0) ok('C18 args-guard 入参自校验（' + cases.length + ' 条非法声明必须非 0 退出）')
    else fail('C18 args-guard 入参自校验', problems.join('; '))
  }
}


// ---------- C19 时间字段口径（P3-D / W12-doc） ----------
{
  const missing = checkC19({ zhDoc: read('docs/PROTOCOL.md'), enDoc: read('docs/PROTOCOL.en.md'), agentsDoc: read('AGENTS.md') })
  if (missing.length === 0) ok('C19 时间字段口径（last_seen = step 边界 vs lastActivityAt = 消息层）')
  else fail('C19 时间字段口径', 'missing: ' + missing.join(', '))
}
// ---------- C21 待发布豁免必须登记白名单（Lead 2026-12-07 15:14 ②：豁免不得由代码自 declared） ----------
{
  const pkgVersion = JSON.parse(read('package.json')).version
  const esc = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const headNote = (() => { try { const m = read('CHANGELOG.md').match(new RegExp('^## ' + esc(pkgVersion) + ' *[（(]([^)）]*)[)）]', 'm')); return m ? m[1] : '' } catch { return '' } })()
  const pending = /待发布|未发布|未单独发布/.test(headNote)
  const required = pending ? [[C14D_NAME, PENDING_MISSING], [C14B_NAME, PENDING_MISSING]] : []
  const missingReg = required.filter(([n, m]) => !isExpectedSkip(n, m))
  if (expectedSkips === null) fail('C21 待发布豁免必须登记 expected-skips.json（含 C14d）', '白名单缺失或不可解析')
  else if (missingReg.length) fail('C21 待发布豁免必须登记 expected-skips.json（含 C14d）', '未登记: ' + missingReg.map((x) => x[0]).join(' / '))
  else ok('C21 待发布豁免已登记 expected-skips.json（' + (pending ? 'C14d + C14b，missing=' + PENDING_MISSING : '非待发布期，无需登记') + '）')
}

// ---------- 输出 ----------
const json = process.argv.includes('--json')
// P1（B1）：SKIP 两态计数前置（json 与人读共用）；UNVERIFIED 不进 PASS 计数。
const skippedCount = checks.filter((c) => /^SKIP-EXPECTED \(/.test(c.detail || '')).length
const unverifiedCount = checks.filter((c) => /^UNVERIFIED \(/.test(c.detail || '')).length
const skipsConfigBroken = expectedSkips === null
const skipsConfigLine = 'UNVERIFIED_EXPECTED_SKIPS_CONFIG (缺对象:criteria/expected-skips.json——白名单缺失或不可解析，SKIP 全按 UNVERIFIED 计)'
if (skipsConfigBroken) {
  // json 模式 stdout 必须纯 JSON（⑫ 口径）：诊断行走 stderr。
  if (json) console.error(skipsConfigLine)
  else console.log(skipsConfigLine)
}
if (json) {
  console.log(JSON.stringify({ ok: failures.length === 0 && unverifiedCount === 0, checks, failures, skips: skippedCount, unverified: unverifiedCount, npmTruth: npmTruthResult }, null, 1))
} else {
  // ③ RED_DOUBLE_VERDICT：同一 check 名既 SKIP 又 PASS = 结论自相矛盾，直接红（按名对账，不看总数）。
  // SKIP 本身的 checks 项（detail=SKIP (...)）是「跳过」不是「通过」，排除后再对账——否则正常 SKIP 被误伤。
  for (const c of checks) {
    if (c.pass && !/^(?:SKIP(?:-EXPECTED)?|UNVERIFIED) \(/.test(c.detail || '') && skipNames.has(c.name)) {  // P2：排除集加 UNVERIFIED（P1 四态的 noteSkip 登记项不得误判双结论）
      console.log('FAIL RED DOUBLE_VERDICT ' + c.name + '（③：同一 check 名既 SKIP 又 PASS）')
      failures.push('DOUBLE_VERDICT ' + c.name)
    }
  }
  for (const c of checks) console.log((c.pass ? 'PASS ' : 'FAIL ') + c.name + (c.detail ? '  ' + c.detail : ''))
  console.log('')
  // ② RED_SILENT_SKIP：有 SKIP 却仍裸 PASS = 静默跳过（release 实测 C14b 形态）。
  // k>0 时结论必须写成 PASS_WITH_SKIPS，PASS 不得作为唯一结论。
  const summary = failures.length > 0 ? 'DOCS_CONSISTENCY: FAIL (' + failures.length + '/' + checks.length + ')'
    : unverifiedCount > 0 ? 'DOCS_CONSISTENCY: UNVERIFIED (' + checks.length + ' checks, ' + unverifiedCount + ' unverified)'
    : skippedCount > 0 ? 'DOCS_CONSISTENCY: PASS_WITH_SKIPS (' + checks.length + ' checks, ' + skippedCount + ' skipped)'
      : 'DOCS_CONSISTENCY: PASS (' + checks.length + ' checks)'
  console.log(summary)
}
process.exit(failures.length > 0 ? 1 : unverifiedCount > 0 ? 2 : 0) // P1（B1）：意外跳过 ⇒ rc=2（UNVERIFIED，不进 PASS 计数）
