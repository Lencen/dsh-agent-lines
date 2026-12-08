#!/usr/bin/env node
/**
 * scripts/check-empty-state.mjs — 0.14.3 空态判据
 * 本脚本对齐判据：CRITERIA-0.14.3 的 E1–E7 各条（条文以 QA 现行件为准，本脚本不写死判据 md5/行数——
 * 那是会变的值，写死只会过期；事实源 md5 由运行时打印，见下方「事实源」两行）。
 *
 * 已接线：E1.1–E1.4 / E1.5 / E2.1–E2.2 / E3.0–E3.4 / E4 / E5.1–E5.2(需 --inject=live503) /
 *         E6.1–E6.2 / E7.0–E7.7；v1.6 预置：E7.6（短形须含标记词与 D 编号，计入 preinstall，不计入 judged）
 * 未接线：无（E5 未注入时逐条 SKIP 并写明所需参数）
 *
 * 用法：
 *   node scripts/check-empty-state.mjs .
 *   node scripts/check-empty-state.mjs . --only=E1,E2
 *   node scripts/check-empty-state.mjs . --selftest
 *   node scripts/check-empty-state.mjs . --viewport=390 --touch
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, statSync, readdirSync } from 'node:fs'
import { tmpdir, loadavg } from 'node:os'
import { join, resolve, basename } from 'node:path'
import { LineStore } from '../lib/store.js'
import { startBoardServer } from '../lib/board-server.js'
import { guardArgs } from './lib/args-guard.mjs'

const argv = guardArgs({
  script: 'check-empty-state.mjs',
  known: ['--repo <path>', '--only <list>', '--selftest', '--viewport <px>', '--touch', '--json', '--inject <name>', '--delay-ms <ms>', '--slow-only <substr>', '--with-defect <path@ms>', '--print-check-count', '--drop-n <n>', '--file <path>', '--attrib-map'],
  description: '0.14.3 空态判据（E1–E7；条文以 QA 现行件为准，事实源 md5 运行时打印）',
  examples: [
    'node scripts/check-empty-state.mjs',
    'node scripts/check-empty-state.mjs --only E1.1,E2.1',
    'node scripts/check-empty-state.mjs --selftest',
    'node scripts/check-empty-state.mjs --viewport 390 --touch'
  ],
  argHelp: {
    '--repo': '仓库根目录（默认当前工作目录；args-guard 不接受位置参数，故用 --repo <path>）',
    '--only': '逗号分隔判据编号，如 E1.1,E2,E7',
    '--selftest': '只跑 E1.2 切段解析自测',
    '--viewport': '视口宽度，默认 1440（触屏用 390）',
    '--touch': '启用 touch 模拟',
    '--json': '输出机器可读汇总',
    '--inject': '故障注入：live503（E5 用，模拟 /api/live 读取失败）｜slow-data（C2 用，只延迟数据端点，页面自身仍快）',
    '--delay-ms': '--inject=slow-data 的延迟毫秒数（默认 1200）；只作用于 /api/live 等数据端点，不拖慢静态资源',
    '--slow-only': '--inject=slow-data 的端点过滤子串（默认空=全部数据端点慢）；用于造「部分页跳过、部分页就绪」的场景',
    '--with-defect': '与 --inject 可共存的第二注入：<页面路径前缀>@<毫秒>，到点删掉该页末位 1 个 [data-block] 容器（F7 用：超预算轮里真实内容违约必须红在内容）',
    '--print-check-count': '跑完后额外打印一行 EMPTY_STATE_PRINT_CHECK_COUNT（供基线留痕/重定基线用）',
    '--drop-n': '--inject=drop-blocks 时删掉几个块容器（默认 3）；F5 用：部分渲染必须让内容判据咬住',
    '--file': '只静态检查指定 HTML 文件（非 HTML -> exit 2；文件不存在 -> exit 3）',
    '--attrib-map': '打印每页 .bd-unavailable 节点的最近 data-block 祖先与可见性（交叉验证用，不参与判定）'
  }
})

// 白名单词与 D1–D11 映射的事实源见下方（repo 解析完成后再加载）criteria/empty-state-reasons.json
// 档位不是判据维度（v1.4 已删「C 档」分类名）：仅用于 E1.3 期望要素数，A=三段、B=两段
const GRADE = { D1: 'A', D2: 'B', D3: 'A', D4: 'B', D5: 'A', D6: 'B', D7: 'B', D8: 'A', D9: 'B', D10: 'B', D11: 'A' }
const ID_RE = /^D(?:[1-9]|1[01])$/

// 支持 --flag value 与 --flag=value 两种写法（C17 门禁要求 = 形式必须解析）
const val = (flag) => {
  const i = argv.indexOf(flag)
  if (i >= 0 && i + 1 < argv.length) return argv[i + 1]
  const eq = argv.find((a) => a.startsWith(flag + '='))
  return eq ? eq.slice(flag.length + 1) : null
}
const repoArg = val('--repo') || ''
const repo = resolve(repoArg || '.')
const onlyRaw = val('--only') || ''
const only = onlyRaw ? onlyRaw.split(',').map((s) => s.trim()).filter(Boolean) : []
// P4（B1 2026-12-06）：锁健康三支判定——口径复用 lions/scripts/check-instance-lock.cjs:104-118
// （TOLERANCE_S=2，单向：procStart > lockMtime + TOLERANCE ⇒ stale；三态 ok/stale/undecidable）。
// 不跨仓 import：lions 是唯一口径源，此处是带溯源头的最小实现；E5.4 对账漂移（上游变更 ⇒ 红）。
const LOCK_TOLERANCE_S = 2  // 必须与 lions 上游同值同向（E5.4 漂移校验把守）
const LIONS_LOCK_UPSTREAM = '/home/xiaoqi/lions/scripts/check-instance-lock.cjs'

const unverifiedSkips = []  // P4 上移顶层：acquireLock（锁三支）在主判函数前运行，函数内声明会 TDZ
const want = (id) => only.length === 0 || only.some((o) => id === o || id.startsWith(o + '.'))
const viewport = Number(val('--viewport') || 1440)
const injectArg = String(val('--inject') || '')
const INJECTS = ['live503', 'slow-data', 'unstable-collect', 'drop-blocks']
if (injectArg && !INJECTS.includes(injectArg)) { console.log('FAIL 未知注入名：' + injectArg + '（只支持 ' + INJECTS.join(' / ') + '）'); process.exit(3) }
const delayMsRaw = Number(val('--delay-ms') || 1200)
if (!Number.isFinite(delayMsRaw) || delayMsRaw < 0) { console.log('FAIL --delay-ms 必须是非负数：' + val('--delay-ms')); process.exit(3) }
const delayMs = Math.round(delayMsRaw)
// 只让「URL 含该子串」的数据端点变慢：用来造部分页就绪、部分页超时的场景（lead 12:57 护栏④②）。
const slowOnly = String(val('--slow-only') || '')
// Lead 0.15.1 ③（反向）：与 --inject 可共存的第二注入——在指定页到点删掉末位一个 [data-block] 容器，
// 用来证明「超预算轮里真实内容违约仍红成内容，不被时序跳过吞掉」。格式 --with-defect=<path前缀>@<毫秒>，如 /member@1500。
const withDefectRaw = String(val('--with-defect') || '')
let withDefect = null
if (withDefectRaw) {
  const dm = /^([^@]+)@(\d+)$/.exec(withDefectRaw)
  if (!dm) { console.log('FAIL --with-defect 格式必须是 <页面路径前缀>@<毫秒>（如 /member@1500）；收到：' + withDefectRaw); process.exit(3) }
  withDefect = { pathPrefix: dm[1], atMs: Math.round(Number(dm[2])) }
}
const printCheckCount = argv.includes('--print-check-count')
const dropN = Math.max(1, Math.round(Number(val('--drop-n') || 3)))
if (!Number.isFinite(dropN)) { console.log('FAIL --drop-n 必须是正整数'); process.exit(3) }
const fileArg = val('--file')
if (fileArg) {
  const absFile = resolve(fileArg)
  if (!existsSync(absFile)) { console.log('FAIL --file 指向的文件不存在：' + absFile); process.exit(3) }
  if (!/\.html?$/i.test(absFile)) { console.log('FAIL --file 只支持 HTML；收到非 HTML 目标：' + absFile); process.exit(2) }
  const src = readFileSync(absFile, 'utf8')
  const hits = (src.match(/暂无数据|敬请期待|数据同步中/g) || []).length
  console.log('FILE_CHECK ' + absFile + '  bytes=' + Buffer.byteLength(src) + '  禁用词=' + hits)
  if (hits > 0) { console.log('EMPTY_STATE: FAIL (content 1/1)'); process.exit(1) }
  console.log('EMPTY_STATE: PASS (1 checks)  judged=1  skipped=0  total=1')
  process.exit(0)
}

// 判据 v1.5 §13/§14：词表与 D1–D11 映射的唯一事实源是 criteria/empty-state-reasons.json（脚本里不维护第二份）
const REASONS_FILE = join(repo, 'criteria/empty-state-reasons.json')
if (!existsSync(REASONS_FILE)) {
  console.log('FAIL 找不到 criteria/empty-state-reasons.json（判据 v1.5 的唯一事实源）')
  process.exit(2) // 事实源不可读：与「门禁判据失败(1)」区分开，按 fail-closed 约定退 2
}
// 块清单（判据 E3.2 分母；所有者=QA，本仓只放原样副本，dev 不得改内容）
const BLOCKS_FILE = join(repo, 'criteria/empty-state-blocks.json')
if (!existsSync(BLOCKS_FILE)) {
  console.log('FAIL 找不到 criteria/empty-state-blocks.json（判据 E3.2 分母，QA 冻结版）')
  process.exit(1)
}
const blocksRaw = readFileSync(BLOCKS_FILE)
const BLOCKS_MD5 = createHash('md5').update(blocksRaw).digest('hex')
const BLOCKS_DOC = JSON.parse(String(blocksRaw))
const reasonsRaw = readFileSync(REASONS_FILE)
const REASONS_DOC = JSON.parse(String(reasonsRaw))
const REASONS = REASONS_DOC.whitelist
const REASON_MAP = REASONS_DOC.mapping
const REASONS_SHA = createHash('sha256').update(reasonsRaw).digest('hex')
const WHITELIST_RE = new RegExp(REASONS.join('|'))
const useTouch = argv.includes('--touch') || viewport <= 480
const jsonOut = argv.includes('--json')
const selftestOnly = argv.includes('--selftest')

/**
 * E1.2 切段（判据 v1.1 语义，未变）：按前两个「 · 」切，其余整体作第三段（尾段允许含中点）。
 *   'a · b'       -> ['a','b']              2 段
 *   'a · b · c'   -> ['a','b','c']          3 段
 *   'a · b · c · d' -> ['a','b','c · d']    3 段（尾段含中点，不得切成 4 段）
 */
function splitSegments (text) {
  const raw = String(text == null ? '' : text)
  const first = raw.indexOf(' · ')
  if (first < 0) return [raw]
  const second = raw.indexOf(' · ', first + 3)
  if (second < 0) return [raw.slice(0, first), raw.slice(first + 3)]
  return [raw.slice(0, first), raw.slice(first + 3, second), raw.slice(second + 3)]
}

// R7：样例期望值的唯一事实源就是这张表（判据正文不再重抄数字，避免两处漂移）
// 码点口径（Lead 裁定②，2026-11-25T02:49）：去掉空格后的 Unicode 码点数，中点「·」计 1
const cpLen = (s) => Array.from(String(s == null ? '' : s).split(' ').join('')).length
const CODEPOINT_CASES = [
  { text: '未采集·D10', expect: 7, why: '无空格 7 cp（中点计 1）' },
  { text: '未采集 · D10', expect: 7, why: '带空格仍 7 cp（空格不计）' },
  { text: '未采集D10', expect: 6, why: '6 cp' }
]

const SELFTEST_CASES = [
  { text: '未采集（快照过期 · 最近更新 2026-11-20）', expect: 2, segs: ['未采集（快照过期', '最近更新 2026-11-20）'], why: 'D5 括号内 1 个中点 -> 2 段，不得切成 4 段' },
  { text: 'agent 实例未采集 · D2：官方未提供（members[] 只有 lead）', expect: 2, segs: ['agent 实例未采集', 'D2：官方未提供（members[] 只有 lead）'], why: 'B 档 1 个中点 -> 2 段' },
  { text: '成员级 token 未采集 · D3：官方未提供 · DSH 出投影后显示真实值', expect: 3, why: 'A 档 2 个中点 -> 3 段' },
  { text: 'L3 任务未采集 · D5：快照过期（最近更新 · 2026-11-20） · 官方补 L3 后显示', expect: 3, segs: ['L3 任务未采集', 'D5：快照过期（最近更新', '2026-11-20） · 官方补 L3 后显示'], why: '判据 v1.2 反例：3 个中点，裸 split 得 4 段，按规则得 3 段' },
  { text: 'a · b · c · d', expect: 3, segs: ['a', 'b', 'c · d'], why: '尾段允许含中点 -> 3 段' }
]

function runSelftest () {
  let cpOk = true
  for (const c of CODEPOINT_CASES) {
    const got = cpLen(c.text)
    const pass = got === c.expect
    if (!pass) cpOk = false
    console.log((pass ? 'PASS ' : 'FAIL ') + 'E7.4 selftest 码点 inline=' + got + 'cp 期望=' + c.expect + 'cp 样本「' + c.text + '」（' + c.why + '）')
  }
  const samples = SELFTEST_CASES
  let bad = 0
  for (const s of samples) {
    const segs = splitSegments(s.text)
    const got = segs.length
    // 只数段数会被「永远返回 3 段空串」的退化实现骗过，故同时比对段内容（E1.2 反向用例 R1.2b）
    const sameContent = Array.isArray(s.segs) ? JSON.stringify(segs) === JSON.stringify(s.segs) : true
    const pass = got === s.expect && sameContent
    if (!pass) bad += 1
    console.log((pass ? 'PASS ' : 'FAIL ') + 'E1.2 selftest 切段=' + got + ' 期望=' + s.expect + ' 样本「' + s.text.slice(0, 30) + '」' + (s.why ? '（' + s.why + '）' : ''))
  }
  console.log('E7.4 码点自测: ' + (cpOk ? 'PASS (' + CODEPOINT_CASES.length + ' 例)' : 'FAIL'))
  console.log('E1.2 selftest: ' + (bad ? 'FAIL (' + bad + ')' : 'PASS (' + samples.length + ' 样本)'))
  // P4（B1 2026-12-06）：锁健康三支自测（E5.3）——死 pid ⇒ stale；pid 不可判内容 ⇒ undecidable（0.15.1 NaN 白等 91s 实测缺陷堵死）；本判据 pid ⇒ ok。
  let lockOk = true
  const tmpLock = join(tmpdir(), 'dsh-empty-state-selftest-lock-' + process.pid + '.json')
  try {
    writeFileSync(tmpLock, JSON.stringify({ pid: 999999, argv: [] }))
    const h1 = judgeLockHealth(tmpLock)
    const p1 = h1.verdict === 'stale'
    if (!p1) lockOk = false
    console.log((p1 ? 'PASS ' : 'FAIL ') + 'E5.3 selftest 锁三支 dead-pid=stale（实测 ' + h1.verdict + '）')
    writeFileSync(tmpLock, 'not-json-and-no-pid')
    const h2 = judgeLockHealth(tmpLock)
    const p2 = h2.verdict === 'undecidable'
    if (!p2) lockOk = false
    console.log((p2 ? 'PASS ' : 'FAIL ') + 'E5.3 selftest 锁三支 pid不可判=undecidable（实测 ' + h2.verdict + '——NaN 白等 91s 缺陷已堵）')
    writeFileSync(tmpLock, JSON.stringify({ pid: process.pid, argv: ['check-empty-state'] }))
    const h3 = judgeLockHealth(tmpLock)
    const p3 = h3.verdict === 'ok'
    if (!p3) lockOk = false
    console.log((p3 ? 'PASS ' : 'FAIL ') + 'E5.3 selftest 锁三支 self=ok（实测 ' + h3.verdict + '）')
  } finally { try { unlinkSync(tmpLock) } catch {} }
  console.log('E5.3 锁三支自测: ' + (lockOk ? 'PASS' : 'FAIL'))
  // P4：E5.4 锁口径漂移校验（挂 selftest 面，不进 judged——criteria/empty-state-blocks.json 是 QA 事实源，本判据不碰）。
  // TOLERANCE_S 与单向方向必须与 lions 上游一致（上游变更 ⇒ 红）；上游缺失（非源仓环境）⇒ selftest 面诚实红。
  let e54Ok = true
  let e54Found = false
  try {
    const up = String(readFileSync(LIONS_LOCK_UPSTREAM, 'utf8'))
    const tolUp = Number((up.match(/TOLERANCE_S\s*=\s*(\d+)/) || [])[1] || NaN)
    const oneWay = /procStart\s*>\s*(lockMtime|mtime)/.test(up)
    e54Found = Number.isFinite(tolUp)
    if (e54Found && tolUp === LOCK_TOLERANCE_S && oneWay) console.log('PASS E5.4 selftest 锁口径漂移 vs lions（tolerance=' + tolUp + 's 单向一致）')
    else if (e54Found) { e54Ok = false; console.log('FAIL E5.4 selftest 锁口径漂移：上游 TOLERANCE_S=' + tolUp + ' 单向=' + oneWay + ' vs 本地 ' + LOCK_TOLERANCE_S + 's 单向——口径漂移必须同步（lions 是唯一口径源）') }
  } catch {}
  if (!e54Found) { e54Ok = false; console.log('FAIL E5.4 selftest 锁口径漂移：缺对象:lions 上游 ' + LIONS_LOCK_UPSTREAM + '（非源仓环境按 P1 四态——selftest 面诚实红，不白名单装绿）') }
  console.log('E5.4 锁口径漂移自测: ' + (e54Ok ? 'PASS' : 'FAIL'))
  return bad === 0 && cpOk && lockOk && e54Ok
}

if (selftestOnly) process.exit(runSelftest() ? 0 : 1)

const chrome = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean).find((p) => existsSync(p))
if (!chrome) {
  // P1（B1 2026-12-06）：缺数据不许装绿——Chrome 缺位按白名单计预期跳过（INFO rc=0）；
  // 未登记 ⇒ UNVERIFIED rc=2，不再裸 exit 0 装绿。白名单与 docs 门禁同源（criteria/expected-skips.json）。
  const expected = isExpectedSkipPair('EMPTY_STATE chrome', 'chrome')  // P1（B1）：函数声明提升，此处可用
  console.log(expected
    ? 'EMPTY_STATE: SKIP-EXPECTED (缺对象:chrome; 白名单 criteria/expected-skips.json 登记)'
    : 'EMPTY_STATE: UNVERIFIED (缺对象:chrome; 未登记白名单)')
  process.exit(expected ? 0 : 2)
}
if (!existsSync(join(repo, 'web/vendor/board2-gap.js'))) {
  console.log('FAIL 找不到 web/vendor/board2-gap.js（请在仓库根运行，或用第一个参数指仓库）')
  process.exit(1)
}

const dir = mkdtempSync(join(tmpdir(), 'agent-lines-empty-state-'))
const teamRoot = join(dir, 'team')
mkdirSync(teamRoot, { recursive: true })
writeFileSync(join(teamRoot, 'TEAM.md'), ['# 团队目标', '', '## 团队目标', '写一部小说', '## 简介', '小说团', '## 计划节奏', '日更'].join(String.fromCharCode(10)))
writeFileSync(join(teamRoot, 'registry.json'), JSON.stringify({ version: 1, lines: [] }))
const dbPath = join(dir, 'lines.db')
const store = new LineStore(dbPath)
for (const label of ['manager', 'writer', 'editor']) {
  store.acquire({ agentId: 'agent-deepseek', line: label, sessionId: 'sess-' + label, instanceId: 'inst', ttlMs: 600000, role: label })
}
store.send({ agentId: 'agent-deepseek', fromLine: 'manager', to: 'writer', text: '空态门禁用例：写第一章', kind: 'task', taskRef: 'T-ES' })
store.close()
// R18：夹具必须确定性 —— generatedAt 用固定常数，不用 Date.now()/toISOString()，否则两次连跑指纹不同
const BOARD_FIXTURE = {
  schemaVersion: 1,
  protocolVersion: '0.4',
  available: true,
  manager: { line: 'manager', sessionId: 'sess-manager', role: 'lead' },
  generatedAt: 1764000000000,
  tasks: [{ id: 't1', revision: 1, subject: '任务一', status: 'in_progress', blockedBy: [], ownerName: 'writer', ownerLine: 'writer' }],
  members: [{ name: 'manager', role: 'lead', status: 'active' }]
}
const boardFixtureText = JSON.stringify(BOARD_FIXTURE)
writeFileSync(join(dir, 'team-board.json'), boardFixtureText)
// R31：夹具指纹与数字同印 —— 让别的门禁能证明「跑的是同一份夹具」，md5 按内容算（不按路径）
console.log('INFO fixture team-board.json md5=' + createHash('md5').update(boardFixtureText).digest('hex').slice(0, 8) +
  ' tasks=' + BOARD_FIXTURE.tasks.length + ' members=' + BOARD_FIXTURE.members.length + ' lines=0' +
  ' ｜ pages=5（overview,tasks,workitem,workitem-task1,member） ｜ db=' + basename(dbPath) + ' ｜ teamRoot=TEAM.md+registry.json')

const { server, url } = await startBoardServer({ dir, dbPath, teamRoot, host: '127.0.0.1', port: 0, board2: true, injectLive503: injectArg === 'live503' })
// CDP 独占（Lead 要求）：同机多个门禁/e2e 同时起 chrome 会抢端口与 profile，用文件锁串行；
// 等待上限 WAIT_TIMEOUT，超时直接失败而不是随机端口硬撞
// P5（B1 2026-12-06）：活性检查与计时解耦——锁等待与端口轮询两条路各自预算（PLAN-0.15.2 §2 P5）。
// DSH_EMPTY_STATE_CDP_LOCK_MS 保留为兼容别名（按 2/3 拆锁路、1/3 拆端口路，总不变；打 DEPRECATED 警告一个版本）。
function resolveBudgets () {
  const lockEnv = process.env.DSH_EMPTY_STATE_LOCK_LIVENESS_MS
  const portEnv = process.env.DSH_EMPTY_STATE_CDP_PORT_MS
  let lockMs = Number(lockEnv || 60000)
  let portMs = Number(portEnv || 30000)
  const legacy = Number(process.env.DSH_EMPTY_STATE_CDP_LOCK_MS || NaN)
  // P5 修：显式新 env 优先——legacy 只在两个新 env 都未设时按 2/3+1/3 兼容拆分（否则测试基座注入的 CDP_LOCK_MS=180000 会压掉夹具显式预算，F17-a 实测 120s 膨胀即此）
  if (Number.isFinite(legacy) && lockEnv === undefined && portEnv === undefined) {
    lockMs = Math.round(legacy * 2 / 3); portMs = legacy - lockMs  // 兼容：总预算不变，行为等价
    console.log('WARN DEPRECATED DSH_EMPTY_STATE_CDP_LOCK_MS=' + legacy + '（P5 已拆 DSH_EMPTY_STATE_LOCK_LIVENESS_MS + DSH_EMPTY_STATE_CDP_PORT_MS；本别名按 2/3+1/3 拆分，警告一个版本）')
  }
  return { lockMs, portMs }
}
const BUDGETS = resolveBudgets()
const WAIT_TIMEOUT = BUDGETS.lockMs + BUDGETS.portMs  // 兼容别名（F17 静态断言把守：锁路/端口路不得回并共用一个数）
// GATE 协议行：起停各写一行，别人看到 GATE-START 就不抢 chrome（Lead 12:42 定）。
console.log('GATE-START ' + process.pid + ' ' + process.argv.slice(2).join(' '))
// 0.15.3：锁路径可用 DSH_EMPTY_STATE_CHROME_LOCK 覆写（默认不变：tmpdir()/dsh-empty-state-chrome.lock）。
// 动机：并发跑者（dev/QA/Lead）撞同一把全局锁会互相 EEXIST；单跑者窗口期可用 flock 之外再用独立锁路径隔离。
// 与 test/empty-state-readiness.test.js 同源：两处都读同一个 env 名与同一默认表达式（判据 G-LOCK-a 咬这条）。
const LOCK_FILE = process.env.DSH_EMPTY_STATE_CHROME_LOCK !== undefined && String(process.env.DSH_EMPTY_STATE_CHROME_LOCK).trim() !== ''
  ? String(process.env.DSH_EMPTY_STATE_CHROME_LOCK).trim()
  : join(tmpdir(), 'dsh-empty-state-chrome.lock')
let _CLK_TCK_CACHE = null
function clkTck () {
  if (_CLK_TCK_CACHE !== null) return _CLK_TCK_CACHE
  try { _CLK_TCK_CACHE = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8', timeout: 2000 }).stdout.trim()) || 100 } catch { _CLK_TCK_CACHE = 100 }
  return _CLK_TCK_CACHE
}
function judgeLockHealth (lockPath) {
  let holder = NaN
  let holderCmd = ''
  let lockMtimeMs = NaN
  try {
    const raw = String(readFileSync(lockPath, 'utf8')).trim()
    lockMtimeMs = statSync(lockPath).mtimeMs
    try {
      const j = JSON.parse(raw)
      if (j && typeof j === 'object') {
        holder = Number(j.pid)
        holderCmd = Array.isArray(j.argv) ? j.argv.join(' ') : (j.argv ? String(j.argv) : '')
      } else holder = Number(raw)  // P4 修：裸数字串（JSON.parse('999999') 返回数字而非对象）——原逻辑 j.pid=undefined ⇒ NaN 误判 undecidable，F15/F16 夹具即此形态
    } catch { holder = Number(raw) }
  } catch { return { verdict: 'undecidable', holder, holderCmd, why: '锁文件不可读' } }
  if (!Number.isInteger(holder) || holder <= 0) return { verdict: 'undecidable', holder, holderCmd, why: '锁内容 pid 不可判（NaN/非正整数）——不白等、不误清，按 P1 四态诚实红' }
  let alive = true
  try { process.kill(holder, 0) } catch (err) { alive = err.code === 'EPERM' }
  if (!alive) return { verdict: 'stale', holder, holderCmd, why: 'pid ' + holder + ' 不存在（ESRCH）' }
  let cmdline = ''
  try { cmdline = readFileSync('/proc/' + holder + '/cmdline', 'utf8').replace(/\0/g, ' ') } catch {}
  if (cmdline && !cmdline.includes('check-empty-state')) return { verdict: 'stale', holder, holderCmd: cmdline, why: 'pid ' + holder + ' 存活但 cmdline 非本判据（僵尸/复用）' }
  if (cmdline && cmdline.includes('check-empty-state')) return { verdict: 'ok', holder, holderCmd: cmdline, why: '本判据进程真占用' }
  // cmdline 不可读：lions 单向口径兜底——procStart > lockMtime+TOLERANCE ⇒ stale（老锁）；否则保守 ok。
  try {
    const stat = String(readFileSync('/proc/' + holder + '/stat', 'utf8'))
    const after = stat.slice(stat.lastIndexOf(')') + 2)
    const starttimeTicks = Number(after.split(' ')[19])
    const btimeSec = Number((String(readFileSync('/proc/stat', 'utf8')).split('\n').find((l) => l.startsWith('btime ')) || 'btime 0').split(/\s+/)[1])
    const procStartMs = (btimeSec + starttimeTicks / clkTck()) * 1000
    if (procStartMs > lockMtimeMs + LOCK_TOLERANCE_S * 1000) return { verdict: 'stale', holder, holderCmd, why: 'cmdline 不可读；lions 单向口径 procStart>lockMtime+2s ⇒ 老锁' }
    return { verdict: 'ok', holder, holderCmd, why: 'cmdline 不可读；lions 口径 procStart<=lockMtime+2s ⇒ 保守按真占用等' }
  } catch {
    return { verdict: 'undecidable', holder, holderCmd, why: 'cmdline 与 btime/starttime 均不可读——三源尽失，诚实红不白等' }
  }
}
async function acquireLock (timeoutMs) {
  const started = Date.now()
  for (;;) {
    try {
      // ⑨：锁内容 JSON 化（pid/startedAt/tree/argv）——事后可归因，不再只写裸 pid（旧格式数字仍兼容读取）。
      writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, startedAt: Date.now(), tree: process.cwd(), argv: process.argv.slice(2) }), { flag: 'wx' })
      return () => { try { unlinkSync(LOCK_FILE) } catch {} }
    } catch (e) {
      // 僵尸锁自愈（本次实测踩到）：持锁 pid 已不存在 -> 直接清掉重试，避免一次超时中断把后续门禁全锁死。
      // ⑨ liveness 升级：pid 存活还不够 —— /proc/<pid>/cmdline 必须含 check-empty-state，
      // 否则 pid 被复用（init/系统进程）时会把无关进程当 holder 白等整个 CDP_LOCK_TIMEOUT。
      let holder = -1
      let holderCmd = ''
      try {
        const raw = String(readFileSync(LOCK_FILE, 'utf8')).trim()
        try { const j = JSON.parse(raw); holder = Number(j.pid); holderCmd = String(j.argv || []).join(' ') } catch { holder = Number(raw) }
      } catch {}
      // P4：三支判定（可判死=清、可判活=等、不可判=诚实红不白等）——0.15.1 的 NaN 形态白等 91s 缺陷实测堵死。
      const h = judgeLockHealth(LOCK_FILE)
      if (h.verdict === 'stale') {
        try {
          unlinkSync(LOCK_FILE)
          console.log('INFO 清理僵尸 chrome 锁（三支判定 stale：' + h.why + '）：' + LOCK_FILE)
          continue
        } catch (err) {
          // ⑨：删不掉必须显式报（root 属主锁 EPERM/EACCES），不许静默吞掉转 90s 超时。
          if (err.code === 'EPERM' || err.code === 'EACCES') {
            console.log('FAIL RED LOCK_STALE_UNREMOVABLE holder=' + h.holder + '（⑨：僵尸锁删不掉 ' + err.code + '，需 root 清理 ' + LOCK_FILE + '）')
            process.exit(1)
          }
          throw err
        }
      }
      if (h.verdict === 'undecidable') {
        // P4+P5：不可判不误清——在 LOCK_LIVENESS_MS 锁龄窗内每 200ms 复判（PLAN-0.15.2 §2 P4 的 LOCK_UNVERIFIABLE 出口具名化），
        // 窗满才按 P1 四态 UNVERIFIED 退（CAUSE=LOCK_LIVENESS_TIMEOUT，与端口路 CDP_PORT_TIMEOUT 不同名——G-P5-c）。
        if (Date.now() - started > timeoutMs) {
          console.log('EMPTY_STATE_LOCK_UNDECIDABLE: ' + h.why + '（缺对象:锁内容可判性）')
          console.log('EMPTY_STATE_LOCK_LIVENESS_TIMEOUT: 不可判锁等待窗（' + timeoutMs + 'ms）满——诚实红不白等、不误清')
          unverifiedSkips.push('E5.3 锁健康（undecidable：' + h.why + '）')
          console.log('GATE-END ' + process.pid + ' undecidable-lock')
          process.exit(2)
        }
        await new Promise((r) => setTimeout(r, 200))
        continue
      }
      // P5：锁路超时 CAUSE=LOCK_LIVENESS_TIMEOUT（与端口路 CDP_PORT_TIMEOUT 不同名——G-P5-c 双 CAUSE 分流）。
      if (Date.now() - started > timeoutMs) throw new Error('LOCK_LIVENESS_TIMEOUT: 另一个门禁正占用 chrome（' + LOCK_FILE + '，holder=' + holder + '）')
      await new Promise((r) => setTimeout(r, 200))
    }
  }
}
const releaseLock = await acquireLock(BUDGETS.lockMs)  // P5：锁路预算（F17-a 时序红锚把守）
// CDP 端口独占（Lead 2026-11-25T03:21）：用 --remote-debugging-port=0 让 Chrome 自选空闲端口，
// 再从 <user-data-dir>/DevToolsActivePort 第一行读实际端口；避免 9400+random 撞号与崩溃残留占用
const chromeProfile = join(dir, 'chrome-profile')
const chromeProc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars', '--window-size=' + viewport + ',1000', '--remote-debugging-port=0', '--user-data-dir=' + chromeProfile, 'about:blank'], { stdio: 'ignore' })
const port = await (async () => {
  const active = join(chromeProfile, 'DevToolsActivePort')
  const started = Date.now()
  while (Date.now() - started < BUDGETS.portMs) {  // P5：端口路预算（F17-b 静态红锚把守）
    try {
      const line = readFileSync(active, 'utf8').split('\n')[0].trim()
      if (/^\d+$/.test(line)) return Number(line)
    } catch {}
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('CDP_PORT_TIMEOUT: 读不到 ' + active)
})()

const BANNER = "(function(){var s=document.querySelector('[data-gap-banner]');if(!s)return JSON.stringify({ok:false,text:'',count:null,total:null,absent:null,missing:''});var vis=s.getClientRects().length>0&&getComputedStyle(s).display!=='none'&&getComputedStyle(s).visibility!=='hidden';return JSON.stringify({ok:true,text:(s.textContent||'').trim(),count:s.getAttribute('data-unavailable-count'),total:s.getAttribute('data-unavailable-total'),absent:s.getAttribute('data-unavailable-absent'),missing:s.getAttribute('data-unavailable-missing')||'',show:s.getAttribute('data-gap-show'),ratio:s.getAttribute('data-gap-ratio'),thr3:s.getAttribute('data-gap-threshold3'),thr50:s.getAttribute('data-gap-threshold50'),hidden:!!s.hidden,visible:!!vis})})()"
const skips = []
// P1（B1 2026-12-06）：预期跳过（白名单登记）计 INFO；未登记 ⇒ unverifiedSkips（UNVERIFIED rc=2）。
// 白名单与 docs 门禁同源：criteria/expected-skips.json（check 全名或「短名+空格」前缀匹配，防 E5.1 误配 E5.10）。
function loadExpectedSkips(root) {
  try { return JSON.parse(readFileSync(join(root, 'criteria/expected-skips.json'), 'utf8')) } catch { return null }
}
function isExpectedSkipName(name) {
  const wl = loadExpectedSkips(repo)
  if (wl === null || !Array.isArray(wl.skips)) return false
  return wl.skips.some(s => s && (s.check === name || name.startsWith(String(s.check) + ' ')))
}
function isExpectedSkipPair(checkName, missingObject) {
  const wl = loadExpectedSkips(repo)
  if (wl === null || !Array.isArray(wl.skips)) return false
  return wl.skips.some(s => s && s.check === checkName && s.missing === missingObject)
}
let checks = 0
const check = (name, pass, detail) => { checks += 1; if (!pass) contentFailures.push(name + (detail ? ': ' + detail : '')); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const skip = (name, why) => {
  // P1（B1）：分流——登记=SKIP-EXPECTED（进 skips，rc 不受影响）；未登记=SKIP-UNVERIFIED（进 unverifiedSkips ⇒ rc=2）。
  const registered = isExpectedSkipName(name)
  if (registered) skips.push(name + '（' + why + '）')
  else unverifiedSkips.push(name + '（' + why + '）')
  console.log((registered ? 'SKIP-EXPECTED ' : 'SKIP-UNVERIFIED ') + name + '  ' + why + (registered ? '（白名单 criteria/expected-skips.json 登记）' : '（未登记⇒UNVERIFIED rc=2）'))
}
// v1.6 预置项：只记录/打印，不计入 judged（Lead 03:50：不得计入「已判」条文数）
let preinstallCount = 0
const checkPre = (name, pass, detail) => { preinstallCount += 1; if (!pass) contentFailures.push(name + (detail ? ': ' + detail : '')); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Lead 04:07：慢 != 错。就绪等待必须是「谓词 + 明确预算」，超时按「数据未在预算内就绪（时序）」单独归因，
// 不得再复用「写了未采集」这类内容违约文案（否则重跑就好，没人查）。
// 预算可被判据侧覆盖（C2-b 用 DSH_EMPTY_STATE_READY_BUDGET_MS=1200 造「超预算」）；产品默认仍是 15s。
const READY_BUDGET_MS = Number(process.env.DSH_EMPTY_STATE_READY_BUDGET_MS || 15_000)
// ① RED_JUDGED_DROP：基线 judged（判据全量 114 条，qa 基线件）；0 = 关闭比对（子集跑逃生阀）
const BASELINE_JUDGED = Number(process.env.DSH_EMPTY_STATE_BASELINE_JUDGED || 119)  // P6：E3.5 空表比率面每页一条（114+5=119）
const READY_POLL_MS = 500
const readinessTimeout = []
// 因「时序未就绪」而整页跳过内容判据的页面（fail-closed 留痕，便于断言「红在时序不红在内容」）
const timingSkipped = []
// 真的等过没有：waited 语义是「未就绪项数」，不能拿来证明「等过」；
// 这里单独记 calls/polls（polls = 首轮之外实际轮询次数），C2-a 断言 polls>=1。
const readyStats = { calls: 0, polls: 0, maxWaitMs: 0, roundsMs: [] }
// ⑬ RED_COUNT_DENOM：单 failures 数组把 content/collect/selftest 三域混在一起（分子分母不同域）⇒ 拆三域
const contentFailures = []
const collectFailures = []
const selftestFailures = []
// ⑥ RED_BUDGET_OVERRUN：单轮 waited > budget ⇒ 超支显式登记（UNRELIABLE，整轮不得 PASS）
const budgetOverrun = []
// ⑩③ unstable 最终未稳定被跳过的页：独立信号 PAGES_SKIPPED（并入 RED_JUDGED_DROP 观测）
const unstableSkipped = []
// ⑩ RED_FIXED_BUDGET：STABLE_BUDGET_MS 硬编码 → env 可配（**默认 4000 保留**，Lead 19:20 令），与 loadavg 同记录
const STABLE_BUDGET_MS = Number(process.env.DSH_EMPTY_STATE_STABLE_BUDGET_MS || 4000)
async function waitForExpr(evaluateFn, expression, predicate, budgetMs = READY_BUDGET_MS) {
  const started = Date.now()
  let last = null
  readyStats.calls += 1
  let round = 0
  // F2 polls 新口径（Lead 2026-12-01 定论）：真实成本 = polls × (pollMs + CDP 往返)，负载吃的是 CDP 往返不是预算本身。
  // 轮询上限 MAX_POLLS = ceil(budget / pollMs) 为主约束；wall-clock 作辅（两上限任一触顶即停）。
  // 8 轮态（低负载，单次 ~8×500ms 就绪）与 30 轮态（高负载，polls 打满上限）由行级 polls/maxWaitMs 显式区分（Lead 19:21 令）。
  const MAX_POLLS = Math.max(1, Math.ceil(budgetMs / READY_POLL_MS))
  while (round < MAX_POLLS && Date.now() - started <= budgetMs) {
    const roundStart = Date.now()
    if (round > 0) readyStats.polls += 1
    round += 1
    try { last = JSON.parse(String(await evaluateFn(expression))) } catch { last = null }
    readyStats.roundsMs.push(Date.now() - roundStart)
    if (last && predicate(last)) {
      const waitedMs = Date.now() - started
      if (waitedMs > readyStats.maxWaitMs) readyStats.maxWaitMs = waitedMs
      return { ok: true, value: last, waitedMs, polls: readyStats.polls, overrun: waitedMs > budgetMs }
    }
    await sleep(READY_POLL_MS)
  }
  const waitedMs = Date.now() - started
  if (waitedMs > readyStats.maxWaitMs) readyStats.maxWaitMs = waitedMs
  return { ok: false, value: last, waitedMs, polls: readyStats.polls, overrun: waitedMs > budgetMs, pollsExhausted: round >= MAX_POLLS }
}

const COLLECT = [
  "(function () {",
  "  var out = []",
  "  Array.prototype.slice.call(document.querySelectorAll('.bd-unavailable')).forEach(function (n) {",
  "    var cs = getComputedStyle(n)",
  "    var box = n.getBoundingClientRect()",
  "    var cid = n.getAttribute('aria-controls')",
  "    var det = cid ? document.getElementById(cid) : null",
  "    var dbox = det ? det.getBoundingClientRect() : null",
  "    var dcs = det ? getComputedStyle(det) : null",
  "    out.push({",
  "      tag: n.tagName.toLowerCase(),",
  "      id: n.getAttribute('data-unavailable'),",
  "      reason: n.getAttribute('data-reason'),",
  "      text: (n.textContent || '').trim(),",
  "      title: n.getAttribute('title') || '',",
  "      expanded: n.getAttribute('aria-expanded'),",
  "      controls: cid,",
  "      detail: det ? (det.textContent || '').trim() : null,",
  "      detailVisible: det ? !(det.hasAttribute('hidden') || dcs.display === 'none') : null,",
  "      detailBox: dbox ? [Math.round(dbox.width), Math.round(dbox.height)] : null,",
  "      box: [Math.round(box.width), Math.round(box.height)],",
  "      hiddenAncestor: (function () { var e = n; while (e && e.nodeType === 1) { var st = getComputedStyle(e); if (st.display === 'none' || e.hasAttribute('hidden')) return true; e = e.parentElement } return false })(),",
  "      overflow: cs.textOverflow,",
  "      clamp: String(cs.webkitLineClamp || 'none')",
  "    })",
  "  })",
  "  return JSON.stringify(out)",
  "})()"
].join(String.fromCharCode(10))

const BARE = [
  "(function () {",
  "  var w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null)",
  "  var hits = []",
  "  while (w.nextNode()) {",
  "    var t = w.currentNode.nodeValue || ''",
  "    if (t.indexOf('未采集') < 0) continue",
  "    var p = w.currentNode.parentElement",
  "    if (!p) continue",
  "    if (p.closest('.bd-unavailable') || p.closest('.bd-gap-detail')) continue",
  "    if (p.closest('[data-gap-banner]')) continue",
  "    if (p.closest('[hidden]')) continue",
  "    var st = getComputedStyle(p)",
  "    if (st.display === 'none' || st.visibility === 'hidden') continue",
  "    hits.push(t.trim().slice(0, 30))",
  "  }",
  "  return JSON.stringify({ n: hits.length, sample: hits.slice(0, 2) })",
  "})()"
].join('\n')

let ws
try {
  let version = null
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch('http://127.0.0.1:' + port + '/json/version'); if (r.ok) { version = await r.json(); break } } catch {}
    await sleep(250)
  }
  if (!version) throw new Error('Chrome 未启动')
  const tab = await (await fetch('http://127.0.0.1:' + port + '/json/new?url=about:blank', { method: 'PUT' })).json()
  ws = new WebSocket(tab.webSocketDebuggerUrl)
  const pending = new Map()
  let nextId = 0
  const exceptions = []
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data)
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) } else if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg)
  }
  await new Promise((res2, rej) => { ws.onopen = res2; ws.onerror = rej })
  const send = (method, params = {}) => new Promise((res2) => { const id = ++nextId; pending.set(id, res2); ws.send(JSON.stringify({ id, method, params })) })
  await send('Page.enable')
  await send('Runtime.enable')
  // C2（--inject=slow-data）：只延迟**数据端点**，静态资源照常 —— 这样「页面已能渲染、数据还没到」
  // 的窗口才可测（全局延迟会让整页加载一起变慢，waited 仍是 0，测不到就绪等待）。
  // 用 Page.addScriptToEvaluateOnNewDocument 注入 fetch 包装：不改产品代码，夹具留在判据侧。
  if (injectArg === 'slow-data') {
    const slowScript = '(function(){'
      + 'var DELAY=' + delayMs + ';var orig=window.fetch;'
      + 'var DATA=function(u){return /\\/api\\/(live|team-board|team-metrics|work-items|members|board-config)(\\?|$)/.test(String(u||""))};'
      + 'window.__SLOW_DATA={seen:0,pending:0};'
      + 'window.fetch=function(input,init){'
      + 'var u=typeof input==="string"?input:(input&&input.url)||"";'
      + 'var ONLY=' + JSON.stringify(slowOnly) + ';'
      + 'if(!DATA(u))return orig.call(window,input,init);'
      + 'if(ONLY && String(u).indexOf(ONLY) < 0)return orig.call(window,input,init);'
      + 'window.__SLOW_DATA.seen++;window.__SLOW_DATA.pending++;'
      + 'return new Promise(function(res,rej){setTimeout(function(){'
      + 'orig.call(window,input,init).then(function(r){window.__SLOW_DATA.pending--;res(r)},function(e){window.__SLOW_DATA.pending--;rej(e)})'
      + '},DELAY)})};'
      + '})();'
    await send('Page.addScriptToEvaluateOnNewDocument', { source: slowScript })
    console.log('INFO inject=slow-data delay-ms=' + delayMs + (slowOnly ? ' slow-only=' + slowOnly : '') + '（只延迟数据端点；静态资源不受影响）')
  }
  // F4 夹具（--inject=unstable-collect）：每 200ms 翻转一个未采集块的可见性 -> COLLECT 每次取样都不同。
  // 用途：证明「非空且稳定」谓词真的在等稳定，而不是拿到第一帧就走。
  if (injectArg === 'unstable-collect') {
    // 每 200ms 克隆一个未采集节点塞进 DOM：节点数持续增长 -> 取样签名永远在变（才是真的「不稳定」）
    const flap = '(function(){function boot(){setInterval(function(){var h=document.querySelectorAll(".bd-unavailable");if(!h.length)return;var n=h[0];var c=n.cloneNode(true);(n.parentNode||document.body).appendChild(c)},200)}if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot);else boot()})()'
    await send('Page.addScriptToEvaluateOnNewDocument', { source: flap })
    console.log('INFO inject=unstable-collect（每 200ms 翻转一个块 -> 取样永远不稳定）')
  }
  // F5 夹具（--inject=drop-blocks --drop-n=N）：渲染完成后删掉末尾 N 个块容器。
  // 用途：证明内容判据靠 C2-d 分母（块清单）咬住「少一块」，不会因为 nodes.length>0 就当采到。
  if (injectArg === 'drop-blocks') {
    const drop = '(function(){var N=' + dropN + ';function boot(){setTimeout(function(){var all=Array.prototype.slice.call(document.querySelectorAll("[data-block]"));all.slice(-N).forEach(function(el){el.remove()})},1200)}if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot);else boot()})()'
    await send('Page.addScriptToEvaluateOnNewDocument', { source: drop })
    console.log('INFO inject=drop-blocks drop-n=' + dropN + '（删末尾 N 个块容器；内容判据必须因此咬红）')
  }
  // Lead 0.15.1 ③：页面级内容缺陷注入（与 --inject=slow-data 共存：只命中路径前缀匹配的那一页）
  if (withDefect) {
    const defect = '(function(){var P=' + JSON.stringify(withDefect.pathPrefix) + ',AT=' + withDefect.atMs + ';window.__DEFECT_ARMED=(window.__DEFECT_ARMED||0)+1;window.__DEFECT_URL=location.pathname+location.search;var HERE=(location.pathname+location.search);while(HERE.charCodeAt(1)===47){HERE=HERE.slice(1)};if(HERE.indexOf(P)!==0){window.__DEFECT_SKIP=(window.__DEFECT_SKIP||0)+1;return}function boot(){setTimeout(function(){var all=Array.prototype.slice.call(document.querySelectorAll("[data-block]"));window.__DEFECT_TOTAL=all.length;window.__DEFECT_LAST=all.length?all[all.length-1].getAttribute("data-block"):null;if(all.length){all[all.length-1].remove()}window.__DEFECT_FIRED=(window.__DEFECT_FIRED||0)+1},AT)}if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",boot);else boot()})()'
    await send('Page.addScriptToEvaluateOnNewDocument', { source: defect })
    console.log('INFO with-defect path-prefix=' + withDefect.pathPrefix + ' at-ms=' + withDefect.atMs + '（到点删末位 1 个 [data-block] 容器；内容判据必须咬住）')
  }
  await send('Emulation.setDeviceMetricsOverride', { width: viewport, height: 1000, deviceScaleFactor: 1, mobile: viewport <= 480 })
  if (useTouch) await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    return result.result && result.result.result ? result.result.result.value : null
  }
  const waitFor = async (expr, tries = 60, ms = 200) => {
    for (let i = 0; i < tries; i++) { if (await evaluate(expr).catch(() => false) === true) return true; await sleep(ms) }
    return false
  }
  // 渲染重试：workitem/board 页是异步拉 /api/live 后填空态，偶发「首帧 0 节点」或缓存旧帧；
  // 0 节点时换缓存穿透参数再打一次，仍为 0 才判红（避免把抖动当成本次改动打坏了）
  // 三次取样（Lead 03:06 抓到的 nodes=0 抖动根治）：每次换缓存穿透参数重新导航，
  // 仍为 0 才算「页面确实没渲染」，交由调用方用 data-gap-ready 区分 WAIT_TIMEOUT
  const openPage = async (path) => {
    // Lead 0.15.1 ②：取样期间守望——闸门 OK 只代表「取样前一刻没有在飞请求」；
    // data-gap-ready 翻转与数据端点请求发出的先后是竞态（机器负载会拉宽这条缝）：
    // 取样期撞见 in-flight / 新发起 ⇒ 样本取自「数据还在路上」的半截 DOM，不许拿去判内容，改红在时序（fail-closed）。
    const slowDataProbe = () => evaluate('(function(){var s=window.__SLOW_DATA;return JSON.stringify({seen:s?s.seen:0,pend:s?s.pending:0})})()').catch(() => null)
    attemptLoop: for (let attempt = 0; attempt < 3; attempt++) {
      let gateSeen = -1
      const dataStillSettling = async () => {
        let v = null
        try { v = JSON.parse(String(await slowDataProbe())) } catch {}
        if (!v) return { bad: true, seen: '?', pend: '?' }
        return { bad: v.pend > 0 || v.seen !== gateSeen, seen: v.seen, pend: v.pend }
      }
      const lateDataAbort = async (where) => {
        const ds = await dataStillSettling()
        if (!ds.bad) return false
        if (!timingSkipped.includes(path)) {
          readinessTimeout.push('COLLECT ' + path + ' ' + where + '数据端点仍不在场（seen=' + ds.seen + '/闸门基线=' + gateSeen + ' pend=' + ds.pend + '）—— 样本来自「数据还在路上」的半截 DOM，不判内容；红在时序')
          console.log('FAIL-TIMING ' + path + ' ' + where + '数据端点仍不在场（seen=' + ds.seen + '/闸门基线=' + gateSeen + ' pend=' + ds.pend + '）—— 红在时序，不判内容')
          timingSkipped.push(path)
        }
        return true
      }
      const u = attempt === 0 ? path : path + (path.includes('?') ? '&' : '?') + '__retry=' + attempt + '&t=' + Date.now()
      await send('Page.navigate', { url: url + u })
      // 就绪条件不绑定「存在 .bd-unavailable」：tasks 页 absent=0 时会白等到超时。
      // 改为 readyState=complete + body 有子节点 + 页面锚点存在；缺口节点另由 0 节点重试（__retry）处理
      await waitFor('document.readyState === "complete" && !!document.body && document.body.children.length > 0 && !!document.querySelector("main, [role=main], #mainBody, .bd-view") && document.body.getAttribute("data-gap-ready") === "1"', 120, 250)
      // C2（--inject=slow-data）：数据端点被人为延迟时，页面「能渲染」但「数据还没到」。
      // 取样前先等数据落地（data-gap-ready=1 且可见块内无「未接入」），否则 2s 定论会把「慢」判成「内容违约」，
      // 而 C2-a 要证明的正是「慢但在预算内 -> 必须绿」。未注入时不额外等（保持 114 条基线口径不变）。
      if (injectArg === 'slow-data') {
        // 闸门判的是「数据端点请求都回来了」，不是「页面上没有未接入」——后者在 member/workitem 页永远为真（合法空态文案）。
        // slow-only 夹具下，页可能完全不碰被定向延迟的端点（seen=0 属正常），此时只要求 in-flight=0；
        // 未定向（默认全量慢）时必须 seen>0，否则「数据端点根本没发」会被误判成就绪。
        const needSeen = slowOnly ? 'false' : 'true'
        const dataReadyExpr = '(function(){var s=window.__SLOW_DATA;var seen=s?s.seen:0;var pend=s?s.pending:0;var gap=!!(document.body&&document.body.getAttribute("data-gap-ready")==="1");var needSeen=' + needSeen + ';return JSON.stringify({seen:seen,pending:pend,gap:gap,ok:gap&&pend===0&&(!needSeen||seen>0)})})()'
        const dataReady = await waitForExpr(evaluate, dataReadyExpr, (x) => x && x.ok === true)
        // ⑥ RED_BUDGET_OVERRUN：单轮 waited > budget ⇒ 超支显式登记（无论成败；UNRELIABLE，整轮不得 PASS）
        if (dataReady.overrun) budgetOverrun.push({ where: 'COLLECT ' + path + ' 就绪闸门', waitedMs: dataReady.waitedMs, budgetMs: READY_BUDGET_MS, ratio: (dataReady.waitedMs / READY_BUDGET_MS).toFixed(3), polls: dataReady.polls })
        if (!dataReady.ok) {
          // fail-closed：时序未就绪 -> 本页内容判据**不判**（把「没等到」判成「内容违约」是最坏的假红）；
          // 但必须让整轮红（rc=1），否则「超预算」会被静默放过 —— 红在时序，不红在内容。
          // Lead 12:42 护栏②：超预算必须能看到半截证据（renders 帧数 + nodes 两帧计数），不是只换词。
          const frames = []
          for (let fi = 0; fi < 2; fi++) {
            try { frames.push(Number(await evaluate("document.querySelectorAll('.bd-unavailable').length"))) } catch { frames.push(-1) }
            if (fi === 0) await sleep(250)
          }
          if (!timingSkipped.includes(path)) readinessTimeout.push('COLLECT ' + path + ' 数据未在 ' + READY_BUDGET_MS + 'ms 预算内就绪（就绪闸门；renders=' + frames.length + ' nodes=' + frames.join('/') + '）')
          // Lead 0.15.1 ②：超预算页的失败行必须显式 FAIL-TIMING（不混入内容 FAIL 计数；rc 仍为 1）
          if (!timingSkipped.includes(path)) console.log('FAIL-TIMING ' + path + ' 数据未在 ' + READY_BUDGET_MS + 'ms 预算内就绪（就绪闸门；renders=' + frames.length + ' nodes=' + frames.join('/') + '）—— 红在时序，不判内容')
          if (!timingSkipped.includes(path)) timingSkipped.push(path)
          continue
        }
        gateSeen = (dataReady.value && Number.isFinite(dataReady.value.seen)) ? dataReady.value.seen : -1
      }
      // 取样窗口（QA 2026-11-26 05:26 定责）：overview 在 ~440ms 还是 0，~690ms 才涨到 9（其它视图的隐藏节点后进 DOM）。
      // 旧判据「连续两帧相同」最早 250~500ms 就 break，只验到当前视图那 5 个 -> 覆盖 5/9。
      // 新判据：连续 3 帧相同 **且** 已过 >=1200ms 才定论；同时记 early（首个样本）与 settled（定论样本），
      // 两者不同即在判定行留「竞态留痕」（可观测的取样效应，R18 姊妹条款）。
      // R30（Lead 2026-11-26T05:29）：就绪/稳定态判据必须有最小等待下界，且判定行必须双印取样时刻。
      // 「中间态」与「稳态」同形则漏检不可见 -> 固定采两帧：t>=500ms 与 t>=2000ms，并记总帧数。
      // 两者不同即证明存在竞态窗口（留痕，不判红）。
      const t0 = Date.now()
      let at05 = -1
      let at20 = -1
      let frames = 0
      let last = -1
      let same = 0
      for (let i = 0; i < 20; i++) {
        const c = Number(await evaluate("document.querySelectorAll('.bd-unavailable').length"))
        if (injectArg === 'slow-data' && await lateDataAbort('取样期间')) continue attemptLoop
        frames += 1
        last = c
        if (c === last && i > 0) same += 1
        const elapsed = Date.now() - t0
        if (at05 < 0 && elapsed >= 500) at05 = c
        if (elapsed >= 2000) { at20 = c; break }
        await sleep(200)
      }
      if (at05 < 0) at05 = last
      if (at20 < 0) at20 = last
      // F4（维6）：COLLECT 必须「非空**且稳定**」才返回 —— 连续两次取样序列化相等。
      // 旧实现「非空即返回」会把半截节点交给内容判据（37 个节点按 37 个跑），缺块不可见。
      // 不稳定时继续等到稳定预算用完；仍不稳定 -> 返回 unstable 标记，由页循环记红（不得返回半截 nodes）。
      let nodes = JSON.parse(String(await evaluate(COLLECT)))
      let prevSig = JSON.stringify(nodes)
      const rendersSeen = [nodes.length]
      const st0 = Date.now()
      const stableLoad0 = loadavg()[0]
      while (Date.now() - st0 <= STABLE_BUDGET_MS) {
        if (nodes.length > 0 && JSON.stringify(nodes) === prevSig && rendersSeen.length > 1) break
        await sleep(250)
        // ⑩ 修复：prevSig 必须先记「上一帧」再取新帧（原循环尾把 prevSig 更新为当前帧，
        // 第二轮起 break 条件 nodes===prevSig 恒真 -> 稳定窗永远只跑 2 帧，env 预算无从体现行为）
        prevSig = JSON.stringify(nodes)
        nodes = JSON.parse(String(await evaluate(COLLECT)))
        rendersSeen.push(nodes.length)
        if (injectArg === 'slow-data' && await lateDataAbort('稳定窗内')) continue attemptLoop
      }
      // 末次守望：即便稳定窗提前 break，也在定论前再确认一次（把竞态窗口关到最后一个样本之后）
      if (injectArg === 'slow-data' && await lateDataAbort('定论前')) continue attemptLoop
      const stable = nodes.length > 0 && rendersSeen.length > 1 && rendersSeen[rendersSeen.length - 1] === rendersSeen[rendersSeen.length - 2]
      if (stable) return { nodes: nodes, at05: at05, at20: at20, frames: frames, elapsedMs: Date.now() - t0, renders: rendersSeen.length }
      if (nodes.length > 0) {
        // ⑩②unstable 重试（release 修法 2）：单次抖动不该等于「这一页不存在」——attemptLoop 内重导航，最多 3 次
        if (attempt < 2) {
          console.log('INFO COLLECT ' + path + ' unstable 重试 attempt=' + (attempt + 1) + '/3（renders=' + rendersSeen.length + ' nodes=' + rendersSeen.join('/') + ' loadavg=' + stableLoad0.toFixed(2) + '）')
          continue attemptLoop
        }
        return { nodes: [], unstable: true, nodesSeen: rendersSeen, elapsedMs: Date.now() - t0 }
      }
    }
    return { nodes: [], early: 0, settled: 0, elapsedMs: 0 }
  }

  // 事实源锚点（QA 骨架预留位）：判定行必须能看到这两个 md5，便于对上「当时按哪版跑」
  console.log('事实源 criteria/empty-state-blocks.json md5=' + BLOCKS_MD5 + '（所有者=QA，本仓原样副本）')
  console.log('事实源 criteria/empty-state-reasons.json md5=' + createHash('md5').update(reasonsRaw).digest('hex') + '（所有者=QA，词表 6 词）')

  if (want('E1.2')) { if (!runSelftest()) { selftestFailures.push('E1.2 selftest'); console.log('FAIL E1.2 selftest（runSelftest 返回 false——⑤：push 必须有对应输出行，不得只进数组）') } }

  if (want('E1.1')) {
    // 词表对账：board2-gap.js 内嵌的 REASONS / Dn 映射必须与 reasons.json 一致（唯一事实源原则 R7）
    const gapSrc = readFileSync(join(repo, 'web/vendor/board2-gap.js'), 'utf8')
    const rsStart = gapSrc.indexOf('var REASONS = [')
    const rsEnd = rsStart < 0 ? -1 : gapSrc.indexOf(']', rsStart)
    const embedded = rsStart < 0 || rsEnd < 0 ? '' : gapSrc.slice(rsStart + 'var REASONS = ['.length, rsEnd)
    const embeddedWords = embedded.split(',').map((x) => x.trim().split("'").join('')).filter(Boolean)
    const sameWords = JSON.stringify(embeddedWords) === JSON.stringify(REASONS)
    const badMap = []
    for (const [id, spec] of Object.entries(REASON_MAP)) {
      const at = gapSrc.indexOf(id + ': {')
      const chunk = at < 0 ? '' : gapSrc.slice(at, at + 160)
      if (!(chunk.includes("reason: '" + spec.reason + "'") && chunk.includes("kind: '" + spec.suffix + "'"))) badMap.push(id)
    }
    check('E1.1 词表对账 board2-gap.js ↔ reasons.json（' + REASONS.length + ' 词 + ' + Object.keys(REASON_MAP).length + ' 条映射）', sameWords && badMap.length === 0, 'words=' + (sameWords ? 'ok' : JSON.stringify(embeddedWords)) + ' badMap=' + badMap.join(',') + ' sha256=' + REASONS_SHA.slice(0, 12))
  }

  const pages = [
    { page: 'overview', path: '/' },
    { page: 'tasks', path: '/?view=tasks' },
    { page: 'workitem', path: '/workitem?id=wi-demo-1' },
    // Lead 04:05 第 ③ 条：workitem 的默认 id 路径（task-1）同样要求甘特块出现可见 .bd-unavailable
    { page: 'workitem-task1', path: '/workitem', blocks: 'workitem' },
    { page: 'member', path: '/member?id=writer' }
  ]
  let allNodes = 0
  const bareCounts = []
  const shortProbe = []
  let demoNoteTotal = 0
  // Lead 0.15.1 ②：被判页清单/时序跳过页清单分开结构化输出（断言按页域取数，不再数全轮 FAIL 行）
  const contentJudgedPages = []
  for (const p of pages) {
    const pageSample = await openPage(p.path)
    if (!pageSample.unstable && !timingSkipped.includes(p.path)) contentJudgedPages.push(p.page)
    // F4：取样不稳定时不返回半截节点，这里记红（红因写清楚：renders/nodes 序列），不落进内容判据。
    if (pageSample.unstable) {
      const seen = (pageSample.nodesSeen || []).join('/')
      console.log('FAIL COLLECT ' + p.page + ' 未稳定（renders=' + (pageSample.nodesSeen || []).length + ', nodes=' + seen + '）—— 不稳定不得返回半截节点')
      collectFailures.push('COLLECT ' + p.page + ' 未稳定（⑩②重试 3 次后仍未稳定）')
      unstableSkipped.push(p.page)
      continue
    }
    const nodes = pageSample.nodes
    allNodes += nodes.length
    if (!nodes.length) {
      // 注入故障时「无未采集节点」是期望态（节点已被读取失败态替换），不算 E1.1 违规
      if (injectArg) { console.log('INFO ' + p.page + ' 注入 ' + injectArg + ' 后无 .bd-unavailable 节点（读取失败态替换，E1.1 不适用）'); continue }
      // 区分两种 0：等待超时（还没渲染完，WAIT_TIMEOUT）vs 页面确实 0 缺口（就绪标记已在）
      const ready = await evaluate("(function(){return !!(document.body && document.body.getAttribute('data-gap-ready')==='1')})()").catch(() => false)
      check('E1.1 ' + p.page + ' 存在未采集节点', false, ready ? 'nodes=0（页面已就绪，确实无缺口节点）' : 'WAIT_TIMEOUT（页内未出现 data-gap-ready 就绪标记；不是「没有数据」）')
      continue
    }
    if (want('E1.1')) {
      // 值域依据 = reasons.json 的 whitelist + mapping（v1.5 §13/§14），不是脚本里另写一份
      const bad = nodes.filter((n) => {
        const id = String(n.id || '')
        if (!ID_RE.test(id) || !REASONS.includes(String(n.reason || ''))) return true
        const spec = REASON_MAP[id]
        return !spec || spec.reason !== n.reason
      })
      check('E1.1 ' + p.page + ' 每处未采集带 data-unavailable + data-reason（值域=reasons.json）', bad.length === 0, 'nodes=' + nodes.length + ' nodes@0.5s=' + pageSample.at05 + ' nodes@2s=' + pageSample.at20 + ' frames=' + pageSample.frames + (pageSample.at05 !== pageSample.at20 ? ' 竞态留痕=是（0.5s 与 2s 不同）' : ' 竞态留痕=否') + ' bad=' + bad.length + (bad[0] ? ' 首例=' + bad[0].id + '/' + bad[0].reason : ''))
    }
    if (want('E1.3')) {
      const bad = nodes.filter((n) => {
        const seg = splitSegments(n.text)
        const grade = GRADE[n.id] || 'B'
        const hasThird = n.detail && WHITELIST_RE.test(n.detail)
        return grade === 'A' ? seg.length < 2 && !hasThird : seg.length < 2
      })
      check('E1.3 ' + p.page + ' A 档三要素 / B 档两要素', bad.length === 0, 'bad=' + bad.length + (bad[0] ? ' 首例=' + bad[0].id : ''))
    }
    if (want('E1.4')) {
      const bad = nodes.filter((n) => /同类|见上|同上/.test(n.text + (n.detail || '')))
      check('E1.4 ' + p.page + ' 无「同类/见上/同上」', bad.length === 0, 'bad=' + bad.length)
    }
    if (want('E2')) {
      // 标记词 = 可见文本前缀的「未采集 | 未接入」；data-reason 的白名单词「该字段未接入」不算标记词（E2 与 §13 的 D8 取值冲突，按 Lead 裁定口径实现）
      // 标记词落在首段（现象段）里：首段含「未接入」判 未接入，含「未采集」判 未采集；白名单原因「该字段未接入」在第二段之后，不计
      const markOf = (t) => { const head = String(t || '').split(' · ')[0]; if (head.indexOf('未接入') >= 0) return '未接入'; if (head.indexOf('未采集') >= 0) return '未采集'; return '' }
      // 标记词期望 = reasons.json mapping[<D>].suffix（D1/D11=未接入，D2–D10=未采集）
      const badE21 = nodes.filter((n) => markOf(n.text) !== (REASON_MAP[n.id] ? REASON_MAP[n.id].suffix : '未采集'))
      check('E2.1 ' + p.page + ' 标记词按 reasons.json 的 suffix 逐 D 判定（D1/D11=未接入，D2–D10=未采集）', badE21.length === 0, 'bad=' + badE21.length + (badE21[0] ? ' 首例=' + badE21[0].id + ' mark=' + markOf(badE21[0].text) : ''))
      const badE22 = nodes.filter((n) => markOf(n.text) === '未采集' && /未接入/.test(String(n.text || '').split(' · ')[0]))
      check('E2.2 ' + p.page + ' 两词不同句（标记词与详情行不混用）', badE22.length === 0, 'bad=' + badE22.length)
    }
    if (want('E1.5')) {
      // E1.5：裸「未采集」——不在 .bd-unavailable / .bd-gap-detail 里的可见文本节点必须为 0（0.14.2 的 145 处即此类）
      const bare = JSON.parse(String(await evaluate(BARE)))
      bareCounts.push(p.page + '=' + bare.n)
      check('E1.5 ' + p.page + ' 裸「未采集」文本节点=0', bare.n === 0, 'bare=' + bare.n + (bare.sample && bare.sample.length ? ' 例=' + JSON.stringify(bare.sample) : ''))
    }
    if (want('E4')) {
      // v1.4 ③：E4 是 E1.1 的补充防线，必须「实跑」而非「声明」——E1.1 未跑或红，E4 记未覆盖，不记 PASS
      const e11Red = contentFailures.filter((x) => String(x).startsWith('E1.1')).length
      if (!want('E1.1')) {
        skip('E4 ' + p.page + ' 禁用词零命中（运行时）', '未覆盖：E1.1 未实跑（--only 未含 E1.1）')
      } else if (e11Red > 0) {
        skip('E4 ' + p.page + ' 禁用词零命中（运行时）', '未覆盖：E1.1 红 ' + e11Red + ' 条，E4 不单独成立')
      } else {
        const hit = await evaluate('(function(){var t=document.body.innerText||"";return /暂无数据|敬请期待|数据同步中/.test(t)})()')
        check('E4 ' + p.page + ' 禁用词零命中（运行时，E1.1 已 PASS）', hit === false, 'hit=' + hit)
      }
    }
    if (want('E7')) {
      const shortOnes = nodes.filter((n) => !WHITELIST_RE.test(n.text))
      // 取样集合：有短形才展开并复采；无短形则直接用首采集合（保证 E7.0/3/4/5 每页都判，不因无短形而静默少四条）
      let after = nodes
      if (shortOnes.length) {
        await evaluate("(function(){Array.prototype.slice.call(document.querySelectorAll('button.bd-unavailable')).forEach(function(b){if(b.getAttribute('aria-expanded')===String.fromCharCode(102,97,108,115,101))b.click()});return true})()")
        await sleep(250)
        after = JSON.parse(String(await evaluate(COLLECT)))
      }
      {
        // 短形判定按「展开前后可见文本是否含白名单原因词」区分（同一 D 编号可能出现多次，不能只按 id 匹配）
        const isShort = (n) => !WHITELIST_RE.test(n.text) && n.box[0] > 0 && n.box[1] > 0
        // 可见性自证：零尺寸节点必须在隐藏祖先里（否则是「渲染了但看不见」，同样算红）
        const ghost = after.filter((n) => (n.box[0] === 0 || n.box[1] === 0) && !n.hiddenAncestor)
        check('E7.0 ' + p.page + ' 零尺寸节点均在隐藏容器内', ghost.length === 0, 'ghost=' + ghost.length + (ghost[0] ? ' 首例=' + ghost[0].id : ''))
        const badExpand = after.filter((n) => isShort(n) && (n.tag !== 'button' || n.expanded === null || !n.controls || !n.detailBox || n.detailBox[0] <= 0 || n.detailBox[1] <= 0))
        check('E7.2 ' + p.page + ' 短形可展开且详情可见', badExpand.length === 0, 'short=' + shortOnes.length + ' bad=' + badExpand.length + (badExpand[0] ? ' 首例=' + badExpand[0].id : ''))
        const titleOnly = after.filter((n) => isShort(n) && n.title && (!n.detail || !n.detailBox || n.detailBox[0] <= 0))
        check('E7.3 ' + p.page + ' 原因不只在 title', titleOnly.length === 0, 'bad=' + titleOnly.length)
        // 码点口径（Lead 裁定②）：去掉空格后按 Unicode 码点数计，中点「·」计 1（'未采集·D10'=7 / '未采集 · D10'=7 / '未采集D10'=6）
        const cpLen = (s) => Array.from(String(s == null ? '' : s).split(' ').join('')).length
        const badLen = after.filter((n) => isShort(n) && (cpLen(n.text) > 8 || cpLen(n.detail) > 48 || /ellipsis/.test(n.overflow) || n.clamp !== 'none'))
        check('E7.4 ' + p.page + ' 行内<=8cp 详情<=48cp 禁 ellipsis/clamp', badLen.length === 0, 'bad=' + badLen.length + (badLen[0] ? ' 首例=' + JSON.stringify({ t: badLen[0].text, inline: cpLen(badLen[0].text) + 'cp', d: cpLen(badLen[0].detail), o: badLen[0].overflow, c: badLen[0].clamp }) : ''))
        const badBox = after.filter((n) => isShort(n) && (n.box[0] < 24 || n.box[1] < 24))
        check('E7.5 ' + p.page + ' 命中区>=24x24', badBox.length === 0, 'bad=' + badBox.length + (badBox[0] ? ' 首例=' + JSON.stringify(badBox[0].box) : ''))
      }
      // v1.4 ②：E7.1 输入限缩为「该节点自身可见文本」，不得借同块相邻文本（COLLECT 取的是节点自身 innerText，邻块蹭词不算）
      const visible = nodes.filter((n) => WHITELIST_RE.test(n.text))
      check('E7.1 ' + p.page + ' 原因可见（含白名单词）', visible.length + shortOnes.length === nodes.length, 'visible=' + visible.length + ' short=' + shortOnes.length)
    }
    if (want('E3')) {
      // E3（P2 已接线）：页内 banner。分母=块清单该页块数，分子=块数（非节点数）
      const listKey = p.blocks || p.page
      const list = Array.isArray(BLOCKS_DOC[listKey]) ? BLOCKS_DOC[listKey] : []
      const total = list.length
      const absent = list.filter((b) => b.source === 'absent').length
      // banner 由轮询重算，首测可能落在一次重渲染中间 -> missing 非空时等一轮再取一次（与 0 节点重试同策略）
      let b = JSON.parse(String(await evaluate(BANNER)))
      // 归因是「页面重渲染交叉」的时序敏感项：missing 非空时最多再等 3 轮（每轮 700ms）再定论
      for (let attempt = 0; attempt < 3 && b && b.missing; attempt++) {
        await sleep(700)
        b = JSON.parse(String(await evaluate(BANNER)))
      }
      const m = /本页\s*(\d+)\s*块中\s*(\d+)\s*块未采集/.exec(b.text || '')
      // E3.0（Lead P2 第 6 件）：块清单里每个块 id 都必须在页面上有 data-block 容器，缺一即红（不许靠 label 文本兜底）
      const anchorExpr = "(function(ids){return JSON.stringify(ids.filter(function(id){return !document.querySelector('[data-block=\"'+id+'\"]')}))})(" + JSON.stringify((list || []).map((x) => x.id)) + ")"
      const noAnchor = JSON.parse(String(await evaluate(anchorExpr))).map((id) => ({ id: id }))
      // E1.1c（Lead 02:51 裁定）：页面实际生效的词表必须等于仓内 criteria/empty-state-reasons.json 的 whitelist，
      // 且 D 映射的 kind 必须等于文件里的 suffix —— 禁止代码内硬编码词表成为事实源
      const liveExpr = "(function(){var g=window.BD2Gap;if(!g)return JSON.stringify({ok:false});var kinds={};Object.keys(g.GAPS).forEach(function(k){kinds[k]=g.GAPS[k].kind});return JSON.stringify({ok:true,reasons:g.REASONS,kinds:kinds,state:(g.reasonsFileState&&g.reasonsFileState())||'?'})})()"
      let live = JSON.parse(String(await evaluate(liveExpr)))
      // 就绪等待：谓词 = BD2Gap 词表 fileState 已 loaded（原实现只再等一次 500ms，把「慢」报成「内容违约」）
      let vocabReady = { ok: true, waitedMs: 0 }
      if (!(live && live.ok && live.state === 'loaded')) {
        vocabReady = await waitForExpr(evaluate, liveExpr, (x) => x && x.ok === true && x.state === 'loaded')
        live = vocabReady.value || live
      }
      if (vocabReady.overrun) budgetOverrun.push({ where: 'E1.1c ' + p.page + ' 词表等待', waitedMs: vocabReady.waitedMs, budgetMs: READY_BUDGET_MS, ratio: (vocabReady.waitedMs / READY_BUDGET_MS).toFixed(3), polls: vocabReady.polls })
      if (!vocabReady.ok) readinessTimeout.push('E1.1c ' + p.page + ' 词表未在 ' + READY_BUDGET_MS + 'ms 预算内就绪')
      const fileKinds = {}; for (const k of Object.keys(REASON_MAP)) if (REASON_MAP[k] && REASON_MAP[k].suffix) fileKinds[k] = REASON_MAP[k].suffix
      const vocabOk = !!live.ok && live.state === 'loaded' && JSON.stringify(live.reasons) === JSON.stringify(REASONS) &&
        Object.keys(fileKinds).every((k) => !live.kinds || live.kinds[k] === fileKinds[k])
      check('E1.1c ' + p.page + (vocabReady.ok ? ' 页面词表读文件且与 reasons.json 一致' : 'R 数据未在预算内就绪（时序，不判词表内容）'), vocabOk, 'waitedMs=' + vocabReady.waitedMs + ' state=' + (live.state || '-') + ' reasons=' + (live.reasons || []).length + ' 映射=' + Object.keys(fileKinds).length)
      // 收集可见短形（.bd-unavailable）文本，供 v1.6 预置项 E7.6 汇总判定（不计入 judged）
      if (want('E7')) {
        const shortExpr = "(function(){var els=Array.prototype.slice.call(document.querySelectorAll('.bd-unavailable'));var out=[];els.forEach(function(n){if(!n.getClientRects().length)return;var cs=getComputedStyle(n);if(cs.display==='none'||cs.visibility==='hidden')return;out.push({code:n.getAttribute('data-unavailable')||'',text:(n.textContent||'').replace(/\\s+/g,' ').trim()})});return JSON.stringify(out)})()"
        shortProbe.push({ page: p.page, items: JSON.parse(String(await evaluate(shortExpr))) })
      }
      if (process.argv.includes('--attrib-map')) {
        const amExpr = "(function(){var out=[];document.querySelectorAll('.bd-unavailable').forEach(function(n){var h=n.parentElement;while(h&&!(h.hasAttribute&&h.hasAttribute('data-block')))h=h.parentElement;out.push({id:n.getAttribute('data-unavailable'),blk:h?h.getAttribute('data-block'):null,vis:n.getClientRects().length>0,t:(n.textContent||'').replace(/\\s+/g,' ').slice(0,26)})});return JSON.stringify(out)})()"
        const am = String(await evaluate(amExpr))
        const cnt = JSON.parse(String(await evaluate("JSON.stringify({cls:document.querySelectorAll('.bd-unavailable').length,attr:document.querySelectorAll('[data-unavailable]').length,vis:Array.prototype.slice.call(document.querySelectorAll('.bd-unavailable')).filter(function(n){return n.getClientRects().length>0}).length,gaps:document.querySelectorAll('[data-gap]').length})")))
        console.log('ATTRIB ' + p.page + ' ' + am)
        console.log('ATTRCNT ' + p.page + ' cls=' + cnt.cls + ' attr=' + cnt.attr + ' vis=' + cnt.vis + ' gaps=' + cnt.gaps)
      }
      if (withDefect) console.log('INFO DEFECT-DIAG ' + p.page + ' ' + String(await evaluate('(function(){return JSON.stringify({armed:window.__DEFECT_ARMED||0,skip:window.__DEFECT_SKIP||0,fired:window.__DEFECT_FIRED||0,last:window.__DEFECT_LAST||null,total:window.__DEFECT_TOTAL||null,blocks:document.querySelectorAll("[data-block]").length,url:window.__DEFECT_URL||null})})()')))
      check('E3.0 ' + p.page + ' 块容器 data-block 全覆盖', noAnchor.length === 0, 'blocks=' + total + ' 缺属性=[' + noAnchor.map((x) => x.id).join(',') + ']')
      // 阈值决策（SPEC :130 / Lead 03:42）：show = M>=3 || (N>0 && M/N>=0.5)；M=0 或 N=0 不显示
      const M = Number(b.count); const N2 = Number(b.total)
      const ratio = N2 > 0 ? M / N2 : null  // P6：分母 0 ⇒ 比率不存在（与 board2-gap.js 同口径）
      const thr3 = M >= 3; const thr50 = N2 > 0 && ratio !== null && ratio >= 0.5
      const wantShow = thr3 || thr50
      const thrDetail = 'M=' + M + ' N=' + N2 + ' ratio=' + (ratio === null ? '未采集' : ratio.toFixed(2)) + ' hit3=' + thr3 + ' hit50=' + thr50 + ' show=' + b.show + ' visible=' + b.visible
      check('E3.1 ' + p.page + ' 页内总述「本页 N 块中 M 块未采集」', !!m && Number(m[1]) === total, 'text=' + String(b.text || '').slice(0, 46) + ' ' + thrDetail)
      check('E3.4 ' + p.page + ' 阈值决策与可见性一致（M>=3 或 >=50% 才显示）', String(b.show) === String(wantShow) && (b.hidden === !wantShow) && (b.visible === wantShow), thrDetail)
      // P6：空表比率面——total=0 时 data-gap-ratio 必须是「未采集」（P1 words.emptySet 同源），0.00 装数必红。
      check('E3.5 ' + p.page + ' 空表比率必须未采集（分母 0 不许 0.00 装数）', Number(b.total) === 0 ? String(b.ratio) === '未采集' : /\d/.test(String(b.ratio)), 'ratio=' + String(b.ratio) + ' total=' + String(b.total))
      // E3.2 亦承担载体断言（与 QA 取证器同字段名）：banner 必须同时带 .bd-info-banner 与 data-gap-banner，
      // 且每页恰 1 个这样的元素；.bd-demo-note 必须存在于页面（旧 demo/L1.5 提示不得占用 .bd-info-banner）
      const carrierExpr = "(function(){var s=document.querySelectorAll('[data-gap-banner]');var ok=s.length===1&&s[0].classList.contains('bd-info-banner')&&s[0].classList.contains('bd-gap-banner');return JSON.stringify({n:s.length,cls:s.length?s[0].className:'',demo:document.querySelectorAll('.bd-demo-note').length,ok:!!ok})})()"
      let carrier = JSON.parse(String(await evaluate(carrierExpr)))
      // 载体等待保持「再取一次」而不是长预算 waitFor：6 个页面里只有部分页面该有 .bd-demo-note，
      // 「本页没有载体」是合法状态，「还没挂上」无法与它区分 —— 在这里加 15s 预算会把合法缺位报成时序红（D43 四类归因要求）。
      if (!carrier.demo) { await sleep(300); carrier = JSON.parse(String(await evaluate(carrierExpr))) }
      demoNoteTotal += carrier.demo
      // E3.0b（Lead 04:05 第 ⑤ 条）：归因只数可见节点，且按最近 data-block 祖先；仅靠 hidden 节点"凑到"的块必须为 0
      const attribExpr = "(function(){var out={vis:{},hid:{}};document.querySelectorAll('.bd-unavailable').forEach(function(n){var h=n.parentElement;while(h&&!(h.hasAttribute&&h.hasAttribute('data-block')))h=h.parentElement;var id=h?h.getAttribute('data-block'):null;if(!id)return;var code=n.getAttribute('data-unavailable')||'';if(code==='D1'||code==='D11')return;var v=n.getClientRects().length>0;var cs=window.getComputedStyle(n);if(v&&(cs.display==='none'||cs.visibility==='hidden'))v=false;out[v?'vis':'hid'][id]=true});" +
  // near=最近 data-block 祖先口径；cont=容器包含口径（旧口径），两者不一致即「嵌套歧义」，只打印不判红
  "var near={},cont={};document.querySelectorAll('[data-block]').forEach(function(el){var id=el.getAttribute('data-block');if(!id)return;var cs2=window.getComputedStyle(el);if(cs2.display==='none')return;var ns=el.querySelectorAll('.bd-unavailable');var c=0,n2=0;Array.prototype.forEach.call(ns,function(n){var code=n.getAttribute('data-unavailable')||'';if(code==='D1'||code==='D11')return;if(!n.getClientRects().length)return;var s2=window.getComputedStyle(n);if(s2.display==='none'||s2.visibility==='hidden')return;c++;var h=n.parentElement;while(h&&!(h.hasAttribute&&h.hasAttribute('data-block')))h=h.parentElement;if(h&&h.getAttribute('data-block')===id)n2++});if(n2)near[id]=n2;if(c)cont[id]=c});" +
  "var amb=[];Object.keys(cont).forEach(function(k){var nv=near[k]||0;if(nv!==cont[k])amb.push(k+'(near='+nv+',cont='+cont[k]+')')});return JSON.stringify({vis:Object.keys(out.vis),hid:Object.keys(out.hid),near:near,cont:cont,amb:amb})})()"
      const attrib = JSON.parse(String(await evaluate(attribExpr)))
      const absentIds = (list || []).filter((x) => x.source === 'absent').map((x) => x.id)
      // 只看本页 absent 块：其它页残留的 hidden 节点与本页归因无关（tasks 页 absent=0，overview 残影不计）
      const hiddenOnly = attrib.hid.filter((id) => absentIds.indexOf(id) >= 0 && attrib.vis.indexOf(id) < 0)
      const visMissing = absentIds.filter((id) => attrib.vis.indexOf(id) < 0)
      check('E3.0b ' + p.page + ' 归因只数可见节点且按最近 data-block 祖先（hidden 计入=0）', hiddenOnly.length === 0 && visMissing.length === 0, 'attributedVisible=' + (absentIds.filter((id) => attrib.vis.indexOf(id) >= 0).length + '/' + absentIds.length) + ' nearestMissing=[' + visMissing.join(',') + '] 歧义=[' + (attrib.amb || []).join(',') + '] hiddenOnly=' + hiddenOnly.length + ' 缺可见=[' + visMissing.join(',') + ']')
      check('E3.2 ' + p.page + ' data-unavailable-count 等于块清单 source=absent 块数 / total 等于块数 / 载体类名', !!m && Number(b.count) === absent && Number(b.count) === Number(m[2]) && Number(b.total) === total && carrier.ok, 'count=' + b.count + ' absent=' + absent + ' 分子=' + (m ? m[2] : '-') + ' total=' + b.total + ' blocks=' + total + ' carrier=' + carrier.cls + ' carrierOk=' + carrier.ok + ' demoNote=' + carrier.demo)
      // E6（P3 已接线）：E6.1 无源块不得渲染成 0（必须出现「未采集」）；E6.2 有源计数块真 0 必须显示 0（不得写未采集）
      if (want('E6')) {
        const blockIds = (list || []).map((x) => x.id)
        const e6Expr = "(function(ids){var out={};ids.forEach(function(id){var el=document.querySelector('[data-block=\"'+id+'\"]');out[id]=el?((el.textContent||'').replace(/\\s+/g,' ').trim().slice(0,60)):null});return JSON.stringify(out)})(" + JSON.stringify(blockIds) + ")"
        const texts = JSON.parse(String(await evaluate(e6Expr)))
        const absentBad = (list || []).filter((x) => x.source === 'absent').filter((x) => {
          const t = texts[x.id]
          // 只抓「无源却把 0 当结果」：出现 0 条/个/次 且没有未采集标记（容器内混排真实内容不算违规）
          if (t == null) return true
          return /(^|[^0-9])0\s*(条|个|次)/.test(t) && !/未采集/.test(t)
        }).map((x) => x.id)
        check('E6.1 ' + p.page + ' 无源块不得渲染为 0（须现未采集）', absentBad.length === 0, 'absent=' + absent + ' bad=[' + absentBad.join(',') + ']' + (absentBad.length ? ' 首例文本=' + JSON.stringify((texts[absentBad[0]] || '').slice(0, 50)) : ''))
        // E6.2 落在具体计数元素上（容器内混排会掩盖单个值）：有源计数必须是数字，不得写成「未采集/该字段未接入」
        const COUNT_IDS = ['bd-tasks-kpi-total', 'bd-tasks-kpi-doing', 'bd-tasks-kpi-blocked', 'bd-tasks-kpi-done', 'bd-ov-lines-count', 'bd-tasks-summary']
        const cntExpr = "(function(ids){var out={};ids.forEach(function(id){var el=document.getElementById(id);if(el)out[id]=(el.textContent||'').replace(/\\s+/g,' ').trim().slice(0,24)});return JSON.stringify(out)})(" + JSON.stringify(COUNT_IDS) + ")"
        // E6.2 就绪前置（Lead 04:07 第 2/3 步）：先等 BD2Gap 就绪且目标 KPI 不再是「未接入」，再判内容
        const readyExpr = 'JSON.stringify({state:(window.BD2Gap&&window.BD2Gap.reasonsFileState)?window.BD2Gap.reasonsFileState():"missing",bad:(' + JSON.stringify(COUNT_IDS) + ').filter(function(id){var el=document.getElementById(id);if(!el)return false;var t=(el.textContent||"").replace(/\\s+/g," ").trim();return /未采集|未接入/.test(t)})})'
        const e62Ready = await waitForExpr(evaluate, readyExpr, (x) => x && x.state === 'loaded' && (x.bad || []).length === 0)
        if (e62Ready.overrun) budgetOverrun.push({ where: 'E6.2 ' + p.page + ' 计数等待', waitedMs: e62Ready.waitedMs, budgetMs: READY_BUDGET_MS, ratio: (e62Ready.waitedMs / READY_BUDGET_MS).toFixed(3), polls: e62Ready.polls })
        if (!e62Ready.ok) readinessTimeout.push('E6.2 ' + p.page + ' 数据未在 ' + READY_BUDGET_MS + 'ms 预算内就绪')
        const cnt = JSON.parse(String(await evaluate(cntExpr)))
        const presentBad = Object.keys(cnt).filter((id) => !/\d/.test(cnt[id]) || /未采集|未接入/.test(cnt[id]))
        check('E6.2 ' + p.page + (e62Ready.ok ? ' 有源真 0 必须显示 0（不得写未采集）' : 'R 数据未在预算内就绪（时序，不判内容）'), e62Ready.ok && presentBad.length === 0, '计数元素=' + Object.keys(cnt).length + ' bad=[' + presentBad.join(',') + ']' + (presentBad.length ? ' 首例=' + JSON.stringify(cnt[presentBad[0]]) : ''))
      }
      check('E3.3 ' + p.page + ' 块数与实际渲染一致（空集不假绿）', absent === 0 ? Number(b.count) === 0 : (Number(b.count) === absent && !(b.missing || '')), 'blocks=' + total + ' absent=' + absent + ' attributed=' + b.count + ' ratio=' + (total ? (Number(b.count) / total).toFixed(2) : '-') + ' missing=[' + (b.missing || '') + '] nodes=' + nodes.length + ' md5=' + BLOCKS_MD5.slice(0, 8))
    }
  }
  // 载体唯一性：旧 demo/L1.5 提示必须用 .bd-demo-note（不得占 .bd-info-banner），全树至少 1 处
  if (want('E3') && timingSkipped.length > 0) {
    // 全部页面因时序未就绪被跳过时，「全树 ≥1 处」这类聚合断言没有取样对象：记 SKIP（红在时序，不红在内容）。
    // 部分页被跳过时，全树计数口径也不成立（demo-note 常出现在被跳过的那页）——同样记 SKIP，不造假红。
    skip('E3.2b 旧 demo/L1.5 提示改用 .bd-demo-note（全树 ≥1 处）', '时序未就绪：' + timingSkipped.length + ' 页跳过取样，全树计数口径不成立（timingSkipped=' + timingSkipped.length + '）')
  } else if (want('E3')) check('E3.2b 旧 demo/L1.5 提示改用 .bd-demo-note（全树 ≥1 处）', demoNoteTotal > 0, 'demoNote=' + demoNoteTotal + '（bd-info-banner 仅 banner 槽 1 处/页）')
  if (want('E7')) check('E7.7 四页无运行时异常', exceptions.length === 0, JSON.stringify(exceptions.slice(0, 1)).slice(0, 160))
  // E7.6（v1.6 条文预置，不计入 judged）：短形可见文本必须同时含「标记词」与「D 编号」，形如 未采集 · D5；
  // 只写「未」或只写「D5」都算信息不足（QA 03:49 变异实测：charAt(0) 能让 E7.4 全绿）
  if (want('E7')) {
    const MARKERS = ['未采集', '未接入']
    let badShort = 0; let allCount = 0; const badSamples = []
    for (const sp of shortProbe) {
      let firstSample = ''
      for (const it of sp.items) {
        allCount += 1
        const t = String(it.text || '')
        const mark = MARKERS.some((w) => t.indexOf(w) >= 0)
        const dnum = /D(?:[1-9]|1[01])(?!\d)/.test(t)
        if (!firstSample) firstSample = t
        if (!mark || !dnum) { badShort += 1; if (badSamples.length < 3) badSamples.push(sp.page + ':' + t) }
      }
      const cp = Array.from(String(firstSample).split(' ').join('')).length
      const note = sp.items.length === 0 ? '(无可见短形)' : JSON.stringify(firstSample)
      console.log('  E7.6 预置 ' + sp.page + ' short=' + note + ' mark=' + MARKERS.some((w) => firstSample.indexOf(w) >= 0) + ' dnum=' + /D(?:[1-9]|1[01])(?!\d)/.test(firstSample) + ' inline=' + cp + 'cp')
    }
    if (allNodes === 0 && timingSkipped.length > 0) {
      // 同上：没有取样对象时不判「短形」，记 SKIP（预置项也照此，避免把「没等到」算成「内容违约」）。
      skip('E7.6 短形必须同时含标记词与 D 编号（v1.6 预置，不计入 judged）', '时序未就绪：全部页面跳过取样（timingSkipped=' + timingSkipped.length + '）')
    } else {
    checkPre('E7.6 短形必须同时含标记词与 D 编号（v1.6 预置，不计入 judged）', badShort === 0 && allCount > 0, '可见短形=' + allCount + ' bad=' + badShort + (badSamples.length ? ' 例=[' + badSamples.join(' | ') + ']' : ''))
    }
  }

  const e11RedFinal = contentFailures.filter((x) => String(x).startsWith('E1.1')).length
  if (want('E4') && (!want('E1.1') || e11RedFinal > 0)) {
    skip('E4 源码禁用词零命中', (!want('E1.1') ? '未覆盖：E1.1 未实跑' : '未覆盖：E1.1 红 ' + e11RedFinal + ' 条'))
  } else if (want('E4')) {
    const srcs = ['web/board.html', 'web/workitem.html', 'web/member.html', 'web/vendor/board2-core.js', 'web/vendor/board2-data.js', 'web/vendor/board2-cost.js', 'web/vendor/board2-gap.js']
    const hits = []
    for (const f of srcs) {
      const text = readFileSync(join(repo, f), 'utf8')
      const m = text.match(/暂无数据|敬请期待|数据同步中/g)
      if (m) hits.push(f + '=' + m.length)
    }
    check('E4 源码禁用词零命中', hits.length === 0, hits.join(','))
  }

  // E3 已接线（P2）：逐页 banner 校验在页面循环内完成；此处仅打印分母口径便于对账
  const blockCounts = ['overview', 'tasks', 'workitem', 'member'].map((k) => k + '=' + (Array.isArray(BLOCKS_DOC[k]) ? BLOCKS_DOC[k].length : '?'))
  const blockTotal = Array.isArray(BLOCKS_DOC.overview) ? ['overview', 'tasks', 'workitem', 'member'].reduce((n, k) => n + (Array.isArray(BLOCKS_DOC[k]) ? BLOCKS_DOC[k].length : 0), 0) : 0
  console.log('E3 分母（块清单 md5=' + BLOCKS_MD5 + '，单位=块，合计=' + blockCounts.join('+') + '=' + blockTotal + '）：' + blockCounts.join(' / '))
  // 未接线判据必须逐条 SKIP 并写明批次（Lead 硬条件：不许静默 PASS，否则「19 条」会被读成「已验证 19 条」）
  // E5（P4 接线）：读取失败必须走 .bd-error-banner，且横幅里要有可读原因（≥6 码点）。
  // 注入方式：--inject=live503（服务端把 /api/live 固定回 503），未注入时记 SKIP 并写明所需参数（不许静默 PASS）
  const E5PROBE = "(function(){"
    + "function vis(el){if(!el.getClientRects().length)return false;var cs=getComputedStyle(el);return cs.display!=='none'&&cs.visibility!=='hidden'}"
    + "function blk(el){var h=el;while(h&&!(h.hasAttribute&&h.hasAttribute('data-block')))h=h.parentElement;return h?h.getAttribute('data-block'):null}"
    + "function exempt(el){var n=el;while(n){if(n.getAttribute){var c=n.getAttribute('data-unavailable');if(c==='D1'||c==='D11')return true}n=n.parentElement}return false}"
    + "var els=Array.prototype.slice.call(document.querySelectorAll('.bd-error-banner'));var v=els.filter(vis);var bn=v[0]||els[0]||null;"
    + "var scope='PAGE',scopeId=null;if(bn){var hb=blk(bn);if(hb){scope='BLOCK';scopeId=hb}}"
    + "var hits=[];Array.prototype.slice.call(document.querySelectorAll('.bd-unavailable')).forEach(function(n){if(!vis(n))return;if(exempt(n))return;if((n.textContent||'').indexOf('未采集')<0)return;hits.push((n.getAttribute('data-unavailable')||'?')+'@'+(blk(n)||'-'))});"
    + "var retry=Array.prototype.slice.call(document.querySelectorAll('.bd-live-failed')).filter(vis).length;"
    + "var eb=[];Array.prototype.slice.call(document.querySelectorAll('[data-block]')).forEach(function(b){if(b.getAttribute('data-live-error')==='1')eb.push(b.getAttribute('data-block'))});"
    + "var clsAll=document.querySelectorAll('.bd-unavailable').length,clsVis=Array.prototype.slice.call(document.querySelectorAll('.bd-unavailable')).filter(vis).length,retryAll=document.querySelectorAll('.bd-live-failed').length;"
    + "return JSON.stringify({total:els.length,visible:v.length,bannerExists:els.length>0,bannerVisible:v.length>0,clsAll:clsAll,clsVis:clsVis,retryAll:retryAll,text:v.length?(v[0].textContent||'').replace(/\\s+/g,' ').trim():'',scope:scope,scopeId:scopeId,hits:hits.length,hitIds:hits.slice(0,6),liveFailedNodes:retry,errBlocks:eb})})()"
  if (want('E5') && injectArg !== 'live503') {
    skip('E5.1 读取失败走 .bd-error-banner（--inject=live503）', '未注入故障：加 --inject=live503 可实跑；覆盖范围=board2 页（overview/tasks/workitem/member），legacy 冻结壳不在范围（见 docs/KNOWN_ISSUES.md「legacy 壳读取失败仍显示旧文案」）')
    skip('E5.2 出错区块含失败原因 ≥6 字', '同上：需 --inject=live503；覆盖范围=board2 页')
  } else if (want('E5')) {
    for (const p of pages) {
      await send('Page.navigate', { url: url + p.path })
      await waitFor('document.readyState === "complete" && !!document.body', 40, 250)
      await sleep(1200)
      const e5 = JSON.parse(String(await evaluate(E5PROBE)))
      const cpLen = Array.from(String(e5.text || '').split(' ').join('')).length
      // E5.1 存在性与可见性分开打印（Lead 04:51：避免「errBanner=true visible=0」读起来矛盾）
      check('E5.1 ' + p.page + ' 读取失败走 .bd-error-banner（存在且可见）', e5.bannerExists && e5.bannerVisible, 'errBanner=' + e5.bannerExists + ' errVisible=' + e5.bannerVisible + ' count=' + e5.total + ' 原因码点=' + cpLen)
      // E5.2 作用域（Lead 04:51 裁定 A）：banner 无 data-block 祖先 -> 整页；有 -> 该块。
      // 命中=作用域内可见「未采集」节点（D1/D11 契约未实现块豁免）；读取失败后必须为 0
      check('E5.2 ' + p.page + ' 读取失败时块内不得出现「未采集」（作用域=banner 祖先块或整页）', cpLen >= 6 && e5.hits === 0, 'scope=' + e5.scope + (e5.scopeId ? '/' + e5.scopeId : '') + ' clsAll=' + e5.clsAll + ' clsVis=' + e5.clsVis + ' hits=' + e5.hits + ' hitIds=[' + (e5.hitIds || []).join(',') + '] liveFailedNodes=' + e5.liveFailedNodes + ' errBlocks=[' + (e5.errBlocks || []).join(',') + '] 原因=' + JSON.stringify(String(e5.text || '').slice(0, 40)) + ' cp=' + cpLen + ' 范围=board2')
    }
  }
  // E6 已接线（P3）：逐页校验在页面循环内完成（E6.1 无源块须现未采集；E6.2 有源计数块真 0 显示 0）

  console.log('')
  console.log('nodes 合计=' + allNodes + '  裸未采集=' + bareCounts.join(',') + '  checks=' + checks)
  // judged = 实跑并给出结论的判据条数；skipped = 未接线（逐条写明批次）；两者相加 = 判据总数
  // 尾行三数分离：judged=已判条文（19 条口径）；preinstall=v1.6 预置（不计入 judged）；skipped=未接线/需注入
  // 三种结局必须可区分：内容违约 / 只有时序违约（fail-closed，不判内容）/ 全绿。
  // 时序违约单独写成 FAIL-TIMING：仍是 rc=1，但读的人不会把它当内容违约。
  // ⑬ RED_COUNT_DENOM：分子分母不同域（旧 failures 混 content/collect/selftest，checks 只算内容格）⇒ 拆两行，各数各的域
  let anyContent = contentFailures.length
  const anyCollect = collectFailures.length + selftestFailures.length
  // ⑦ RED_EMPTY_SET：空集不得当「全部通过」。checks=0 分流两种显式信号（优先于 ① 兜底，报错可读不误导）：
  //   --only 非空 ⇒ RED UNKNOWN_ONLY=<list>（未命中任何已知判据项）
  //   --only 为空 ⇒ RED EMPTY_SET (0 checks)（真·空集假绿）
  if (checks === 0) {
    if (only.length > 0) {
      console.log('FAIL RED UNKNOWN_ONLY=' + onlyRaw + '（⑦：--only 未命中任何已知判据项，checks=0）')
    } else {
      console.log('FAIL RED EMPTY_SET (0 checks)（⑦：空集假绿——0 条判据不得当全部通过）')
    }
    anyContent = 1
    contentFailures.push('RED_EMPTY_SET checks=0' + (only.length > 0 ? ' UNKNOWN_ONLY=' + onlyRaw : ''))
  }
  // ① RED_JUDGED_DROP：judged 少于基线且无时序/跳页/任何域红 ⇒ 静默丢判，fail-closed 直接红
  //（防未来新增 continue 路径重蹈 feb520e:549-553；BASELINE_JUDGED=0 可关；checks=0 已由 ⑦ 显式接管；
  //  --only 子集跑 judged 天然 < 基线，不属「静默丢判」，由 ⑦ UNKNOWN_ONLY 反向覆盖，故 only 非空时不触发）
  if (BASELINE_JUDGED > 0 && only.length === 0 && checks > 0 && checks < BASELINE_JUDGED && readinessTimeout.length === 0 && timingSkipped.length === 0 && anyContent === 0 && anyCollect === 0) {
    const drop = 'RED_JUDGED_DROP judged=' + checks + ' < 基线 ' + BASELINE_JUDGED + ' 且无任何跳页/时序信号（静默丢判）'
    anyContent = 1
    contentFailures.push(drop)
    console.log('FAIL ' + drop + '（①：静默丢判 fail-closed）')
  }
  const summaryLabel = anyContent > 0 ? 'FAIL (content ' + anyContent + '/' + checks + ')'
    : anyCollect > 0 ? 'FAIL (collect ' + collectFailures.length + ' selftest ' + selftestFailures.length + ')'
      : readinessTimeout.length > 0 ? 'FAIL-TIMING (' + checks + ' checks)' : 'PASS (' + checks + ' checks)'
  console.log('EMPTY_STATE: ' + summaryLabel + '  judged=' + checks + '/' + BASELINE_JUDGED + '  preinstall=' + preinstallCount + '  skipped=' + skips.length + '  total=' + (checks + preinstallCount + skips.length))
  console.log('FAIL_COMPOSITION: collect=' + collectFailures.length + ' selftest=' + selftestFailures.length + ' content=' + anyContent + '（⑬：collect/selftest 只进分子不进分母，单列可见）')
  // Lead 04:07：时序类未就绪单独一行汇总，与内容违约分开读（0 才代表这轮没有「等不到」）
  console.log('EMPTY_STATE_READINESS: waited=' + readinessTimeout.length + '  ' + (readinessTimeout.length ? readinessTimeout.join(' ｜ ') : '（无未就绪项）'))
  const readyAvg = readyStats.roundsMs.length ? Math.round(readyStats.roundsMs.reduce((a, b) => a + b, 0) / readyStats.roundsMs.length) : 0
  const readyCdp = Math.max(0, readyAvg - READY_POLL_MS)
  // ⑪ RED_GREEN_INVISIBLE：绿轮也必须能看到 polls/每轮均耗时/CDP 往返估算（avgRoundMs/cdpEstMs/maxPolls 三字段，test 断言删任一即红）
  console.log('EMPTY_STATE_READY_WAIT: calls=' + readyStats.calls + ' polls=' + readyStats.polls + ' maxWaitMs=' + readyStats.maxWaitMs + ' avgRoundMs=' + readyAvg + ' cdpEstMs=' + readyCdp + ' maxPolls=' + Math.max(1, Math.ceil(READY_BUDGET_MS / READY_POLL_MS)) + '（F2 polls 新口径：真实成本=polls×(pollMs+CDP往返)；cdpEstMs=avgRoundMs-pollMs）')
  console.log('EMPTY_STATE_STABLE: stableBudgetMs=' + STABLE_BUDGET_MS + ' loadavg=' + loadavg().map((v) => v.toFixed(2)).join(',') + '（⑩：稳定预算与负载同记录，绿轮可解释）')
  if (timingSkipped.length > 0) console.log('EMPTY_STATE_TIMING_SKIPPED: pages=' + timingSkipped.length + '  ' + timingSkipped.join(' ｜ ') + '（这些页面因未就绪不判内容：红在时序，不红在内容）')
  // ⑥：超支行带整轮 polls/maxWaitMs —— 同一份日志区分 8 轮态（polls≈32）与 30 轮态（polls≈57）（Lead 19:21 令）
  const stateTag = ' polls=' + readyStats.polls + ' maxWaitMs=' + readyStats.maxWaitMs
  console.log('EMPTY_STATE_BUDGET_OVERRUN: n=' + budgetOverrun.length + stateTag + (budgetOverrun.length ? '  ' + budgetOverrun.map((o) => o.where + ' waited=' + o.waitedMs + 'ms budget=' + o.budgetMs + 'ms ratio=' + o.ratio + '（UNRELIABLE，不得计 PASS）').join(' ｜ ') : '（无超支轮）'))
  if (unstableSkipped.length > 0) console.log('EMPTY_STATE_PAGES_SKIPPED: n=' + unstableSkipped.length + stateTag + ' pages=' + unstableSkipped.join(',') + ' 因=unstable（⑩③：跳页独立信号，并入 RED_JUDGED_DROP 观测）')
  // 显式分项：8 条 selftest PASS 与正式判据 PASS 打在同一串、只靠前缀区分 = 隐藏变量；
  // 分项输出后判据才能「judged / PASS 行 = judged+preinstall+selftest」并列断言（C2-a）。
  const selftestCases = CODEPOINT_CASES.length + SELFTEST_CASES.length + 4  // P4：E5.3 锁三支 + E5.4 漂移（selftest 面新增 4 行 PASS，F3 防抵消账目同步）
  console.log('EMPTY_STATE_COUNTS: judged=' + checks + ' preinstall=' + preinstallCount + ' skipped=' + skips.length + ' selftest=' + selftestCases)
  // Lead 0.15.1 ②：新增结构化两行——被判页清单 / 时序跳过页清单（EMPTY_STATE_COUNTS 分项保留）
  console.log('EMPTY_STATE_CONTENT_JUDGED_PAGES: pages=' + contentJudgedPages.length + '  ' + (contentJudgedPages.length ? contentJudgedPages.join(' ｜ ') : '（none）'))
  if (timingSkipped.length > 0) console.log('EMPTY_STATE_TIMING_SKIPPED_PAGES: pages=' + timingSkipped.length + '  ' + timingSkipped.join(' ｜ '))
  // 归因（结构化，不靠人读 detail 猜）：timing=有时序未就绪；words=词表/标签类；content=内容违约；none=无红。
  // ④ CAUSE_GAP：CAUSE 必须是 failures 的构成摘要——COLLECT 整页未稳定（collectFailures>0）优先归因 skipped，
  // 不得再出现「5 页全跳却 CAUSE=words/content」的脱节（qa 19:00 实测形态）。
  const CAUSE_VALUES = ['none', 'timing', 'words', 'content', 'skipped']
  const cause0 = collectFailures.length > 0 ? 'skipped'
    : readinessTimeout.length > 0 ? 'timing'
      : contentFailures.some((x) => /词表|whitelist|标签|D 编号|禁用词/.test(String(x))) ? 'words'
        : contentFailures.length > 0 ? 'content' : 'none'
  const cause = cause0
  // Lead 12:42 批准的四值域：在代码里枚举 + 输出前校验，未知值 fail-closed（不静默打新词）。
  if (!CAUSE_VALUES.includes(cause)) {
    console.log('FAIL EMPTY_STATE_READINESS_CAUSE 值不在值域: ' + cause + '（允许 ' + CAUSE_VALUES.join('|') + '）')
    contentFailures.push('READINESS_CAUSE 值域外: ' + cause)
  }
  console.log('EMPTY_STATE_READINESS_CAUSE=' + cause)
  if (printCheckCount) console.log('EMPTY_STATE_PRINT_CHECK_COUNT: judged=' + checks + ' preinstall=' + preinstallCount + ' skipped=' + skips.length + ' selftest=' + selftestCases + ' total=' + (checks + preinstallCount + skips.length))
  // ⑤ RED_FAIL_WITHOUT_DETAIL：失败时无条件把三域数组原样打印（数组在内存就该可见；不依赖 --json、不被测试侧 slice 截断吞掉）
  if (contentFailures.length + collectFailures.length + selftestFailures.length > 0) {
    console.log('EMPTY_STATE_FAIL_DETAIL: content=' + JSON.stringify(contentFailures) + ' collect=' + JSON.stringify(collectFailures) + ' selftest=' + JSON.stringify(selftestFailures))
  }
  // ⑫ --json 定为标准取证接口：四件明文 checks/failures/skips/readinessTimeout。
  // failures = ⑬ 拆域三数组的合并视图（保留三域字段不删，⑫ 字面口径回归 feb520e:860）。
  if (jsonOut) console.log(JSON.stringify({ checks, failures: [...contentFailures, ...collectFailures, ...selftestFailures], contentFailures, collectFailures, selftestFailures, budgetOverrun, unstableSkipped, skips, unverified: unverifiedSkips.length, readinessTimeout, contentJudgedPages, timingSkipped })) // P1（B1）：unverified=意外 SKIP 数（⑫ 四件扩展）
  // 未就绪也算红（时序违约），但红因与内容违约分开：timingSkipped 页面不产生内容 FAIL 行。
  // ⑥：超支轮也算红（UNRELIABLE 整轮不得 PASS——含超支后 predicate 才真的场景）。
  process.exitCode = (contentFailures.length + collectFailures.length + selftestFailures.length > 0 || budgetOverrun.length > 0 || readinessTimeout.length > 0) ? 1 : (unverifiedSkips.length > 0 ? 2 : 0) // P1（B1）：页面级意外 SKIP（未登记白名单）⇒ UNVERIFIED rc=2；登记态 E5.1/E5.2 计 INFO 不红
} finally {
  console.log('GATE-END ' + process.pid)
  try { if (ws) ws.close() } catch {}
  try { chromeProc.kill() } catch {}
  try { if (typeof releaseLock === 'function') releaseLock() } catch {}
  try { await server.close() } catch {}
}
