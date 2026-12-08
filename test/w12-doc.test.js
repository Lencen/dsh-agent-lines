import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import http from 'node:http'

// ============================================================================
// P3-D（W12-doc）：last_seen 与 lastActivityAt 的语义必须写进文档，且由门禁咬住。
//   last_seen       = step 边界（acquire/heartbeat/release 写），只证明进程活着
//   lastActivityAt  = 消息层最后活动，不代表进程此刻活着
//
// 反向开关内置在本文件（lead 12:23 令，照 test/send-delivery.test.js 形态）：
//   DSH_DOCS_CONSISTENCY_REVERSE=1 node --test test/w12-doc.test.js  # 删 PROTOCOL.md「时间字段口径」整节
//   DSH_DOCS_CONSISTENCY_REVERSE=2 node --test test/w12-doc.test.js  # 改 C19 need 表锚点句（last_seen=step 边界）
//   DSH_UNVERIFIED_REVERSE=1 node --test test/w12-doc.test.js  # P1（B1）：UNVERIFIED 回写装绿 ⇒ G-P1-a 必红
//   DSH_UNVERIFIED_REVERSE=2 node --test test/w12-doc.test.js  # P1（B1）：exit 改回不看 unverified ⇒ G-P1-a 必红
//   DSH_NPM_TRUTH_REVERSE=1 node --test test/w12-doc.test.js  # P2（B1）：查不到当已发布 ⇒ G-P2-a 必红
//   DSH_NPM_TRUTH_REVERSE=2 node --test test/w12-doc.test.js  # P2（B1）：registry URL 退回本地不可达 ⇒ G-P2-a/c 必红
//   DSH_DOCS_STATE_WORD_REVERSE=1 node --test test/w12-doc.test.js  # P3（B1）：状态词比对被删 ⇒ G-P3-a 必红
//   DSH_DOCS_STATE_WORD_REVERSE=2 node --test test/w12-doc.test.js  # P3（B1）：状态词枚举放开 ⇒ G-P3-b 必红
// 每模式：副本落外置盘 /media/xiaoqi/数据/tmp-work，断言锚点唯一命中=1，打印 [meta] mode=<n> ｜ copy=…；
// 未知模式直接 assert 失败（fail-closed，不静默跳过）。
// ============================================================================

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const EXT_BASE = process.env.DSH_REVERSE_BASE || '/media/xiaoqi/数据/tmp-work'
// P1/P2（B1）：三族反向开关分流——C19（1|2）/ P1 UNVERIFIED（1|2）/ P2 npm 真值（1|2）不得同设。
const reverseEnvC19 = process.env.DSH_DOCS_CONSISTENCY_REVERSE || ''
const reverseEnvP1 = process.env.DSH_UNVERIFIED_REVERSE || ''
const reverseEnvP2 = process.env.DSH_NPM_TRUTH_REVERSE || ''
const reverseEnvP3 = process.env.DSH_DOCS_STATE_WORD_REVERSE || ''
const ALL_REVERSE_ENVS = [reverseEnvC19, reverseEnvP1, reverseEnvP2, reverseEnvP3]
assert.ok(ALL_REVERSE_ENVS.filter(x => x !== '').length <= 1, '四族反向开关（DSH_DOCS_CONSISTENCY_REVERSE/DSH_UNVERIFIED_REVERSE/DSH_NPM_TRUTH_REVERSE/DSH_DOCS_STATE_WORD_REVERSE）不得同时设置（一次只变异一族）')
const reverseMode = reverseEnvC19 !== '' ? reverseEnvC19 : (reverseEnvP1 !== '' ? reverseEnvP1 : (reverseEnvP2 !== '' ? reverseEnvP2 : reverseEnvP3))
const tmpDirs = []

// S10 挂载守卫（fail-closed）：整树副本只能落外置盘；未挂载时 mkdirSync 会静默落到系统盘。
const REQUIRED_MOUNT = '/media/xiaoqi/数据'
function assertExternalDiskMounted(base) {
  // 反向副本只许落外置盘：未挂载时 mkdirSync 会静默落到系统盘（平台硬规则：未挂载即失败、禁止回落）
  if (!String(base).startsWith(REQUIRED_MOUNT)) {
    console.error('FATAL 副本基址不是外置盘: ' + base + '（要求前缀 ' + REQUIRED_MOUNT + '）')
    process.exit(1)
  }
  // 例：/mnt/not-mounted 也会被判「挂载了」，所以必须排除根挂载点 '/' 再按目标挂载点精确比对
  const points = readFileSync('/proc/mounts', 'utf8').split('\n')
    .map((line) => line.split(' ')[1])
    .filter((mp) => typeof mp === 'string' && mp.length > 0 && mp !== '/')
  if (!points.includes(REQUIRED_MOUNT)) {
    console.error('FATAL 外置盘未挂载: ' + REQUIRED_MOUNT + '（/proc/mounts 中无该挂载点）')
    console.error('       拒绝把整树副本写到系统盘，fail-closed 退出（先 . scripts/lib/ext-disk-guard.sh）')
    process.exit(1)
  }
}

const REVERSE_MUTATIONS = {
  1: {
    name: 'R-C19-1 删掉 PROTOCOL.md「时间字段口径」整节',
    expect: 'P3-D：C19 必红（rc!=0 且 C19.pass=false）',
    kind: 'delete-section',
    file: 'docs/PROTOCOL.md',
    anchor: '## 时间字段口径（0.14.4+，P3-D）',
  },
  2: {
    name: 'R-C19-2 改掉 C19 need 表锚点句（last_seen = step 边界）',
    expect: 'P3-D：C19 必红（同义改写也必须咬住）',
    kind: 'replace',
    file: 'docs/PROTOCOL.md',
    from: '`lines.last_seen`（库字段）= **step 边界**',
    to: '`lines.last_seen`（库字段）= **消息层**',
  },
}

// P1（B1 2026-12-06）：缺数据不许装绿——UNVERIFIED 族的变异表（DSH_UNVERIFIED_REVERSE=1|2，与 C19 族开关分流）。
const UNVERIFIED_MUTATIONS = {
  1: {
    name: 'R-P1-1 UNVERIFIED 回写装绿（缺对象不进计数直接当 PASS）',
    expect: 'G-P1-a 必红（status/unverified 断言 2/1 实际 0/0）',
    kind: 'replace',
    file: 'scripts/check-docs-consistency.mjs',
    from: ": 'UNVERIFIED (缺对象:' + missingObject + '; 未登记白名单)') })",
    to: ": 'SKIP (反向R-P1-1：UNVERIFIED 回写装绿)') })",
  },
  2: {
    name: 'R-P1-2 exit 改回不看 unverified（意外跳过当 PASS 放行）',
    expect: 'G-P1-a 必红（rc 断言 2 实际 0）',
    kind: 'replace',
    file: 'scripts/check-docs-consistency.mjs',
    from: 'process.exit(failures.length > 0 ? 1 : unverifiedCount > 0 ? 2 : 0) // P1（B1）：意外跳过 ⇒ rc=2（UNVERIFIED，不进 PASS 计数）',
    to: 'process.exit(failures.length === 0 ? 0 : 1) // 反向R-P1-2：改回不看 unverified',
  },
}

// P2（B1 2026-12-06）：声明与现实对账——npm 真值族的变异表（DSH_NPM_TRUTH_REVERSE=1|2）。
const NPM_TRUTH_MUTATIONS = {
  1: {
    name: 'R-P2-1 查不到当已发布（mismatch 回写 ok 装绿）',
    expect: 'G-P2-a 必红（断言 pass=false/npmTruth=mismatch 实际 true/ok）',
    kind: 'replace',
    file: 'scripts/check-docs-consistency.mjs',
    from: "        } else {\n          npmTruthResult = 'mismatch'\n          fail(c14dName, '声明已发布 ' + pkgVersion + '，registry versions 无此版本（latest=' + latest + '）——文档敢说已发布，registry 说没有')\n        }",
    to: "        } else {\n          npmTruthResult = 'ok' // 反向R-P2-1：查不到当已发布（装绿）\n          ok(c14dName + ' (反向装绿: registry versions 无 ' + pkgVersion + ' 也当已发布)')\n        }",
  },
  2: {
    name: 'R-P2-2 registry URL 退回本地不可达（不再问 npm 真值）',
    expect: 'G-P2-a 必红（mismatch 形态被 na 破坏）；G-P2-b 夹具 9.9.9 同 na 形态不独红；G-P2-c 待发布期走 pending 自洽不独红（发布转已发布后由本模式恢复红面——B2 0.15.2 起口径）',
    kind: 'replace',
    file: 'scripts/check-docs-consistency.mjs',
    from: "  const registryBase = process.env.DSH_NPM_REGISTRY || 'https://registry.npmjs.org'",
    to: "  const registryBase = 'http://127.0.0.1:9' // 反向R-P2-2：registry URL 退回本地（不可达，不再问 npm 真值）",
  },
  3: {
    name: 'R-P2-3 不可达当已发布（na 装绿）',
    expect: 'G-P2-b 必红（rc=2 断言失败：不可达被装成 ok 已发布）',
    kind: 'replace',
    file: 'scripts/check-docs-consistency.mjs',
    from: "    } else if (r.error && r.error.code === 'ETIMEDOUT') {\n      npmTruthResult = 'na'\n      checks.push({ name: c14dName, pass: true, detail: 'UNVERIFIED (缺对象:npm registry 可达性; npm view 超预算——真值未检，走 P1 四态)' })\n      noteSkip(c14dName, '缺对象:npm registry 可达性（npm view 超预算）')\n    } else if (err) {\n      npmTruthResult = 'na'\n      checks.push({ name: c14dName, pass: true, detail: 'UNVERIFIED (缺对象:npm registry 可达性; ' + err.split(\'\\n\')[0].slice(0, 60) + '——真值未检，走 P1 四态)' })\n      noteSkip(c14dName, '缺对象:npm registry 可达性（npm view 不可达）')\n    }",
    to: "    } else if (r.error && r.error.code === 'ETIMEDOUT') {\n      npmTruthResult = 'ok' // 反向R-P2-3：不可达当已发布（na 装绿）\n      ok(c14dName + ' (反向装绿: registry 超时也当已发布)')\n    } else if (err) {\n      npmTruthResult = 'ok' // 反向R-P2-3：不可达当已发布（na 装绿）\n      ok(c14dName + ' (反向装绿: registry 不可达也当已发布)')\n    }",
  },
}

// P3（B1 2026-12-06）：CHANGELOG 状态词互锁族的变异表（DSH_DOCS_STATE_WORD_REVERSE=1|2）。
const STATE_WORD_MUTATIONS = {
  1: {
    name: 'R-P3-1 状态词比对被删（一侧改了不再红）',
    expect: 'G-P3-a 必红（断言 C20 红 实际绿）',
    kind: 'replace',
    file: 'scripts/check-docs-consistency.mjs',
    from: "      if (z !== e) bad.push(v + ' 状态不同: zh=' + (z === 'unspecified' ? '(未声明)' : z) + ' en=' + (e === 'unspecified' ? '(undeclared)' : e) + '——一侧改了另一侧没跟')",
    to: "      // 反向R-P3-1：状态比对已删（一侧改了不再红）",
  },
  2: {
    name: 'R-P3-2 状态词枚举放开（非法词装合法）',
    expect: 'G-P3-b 必红（断言 C20 红 实际绿）',
    kind: 'replace',
    file: 'scripts/check-docs-consistency.mjs',
    from: "  const ZH_WORDS = ['已发布', '待发布', '待·发布', '未发布', '未单独发布']\n  const EN_WORDS = ['unreleased', 'pending release', 'released']\n  const zhMap = { '已发布': 'released', '待发布': 'pending release', '待·发布': 'pending release', '未发布': 'unreleased', '未单独发布': 'unreleased' }",
    to: "  const ZH_WORDS = ['已发布', '待发布', '待·发布', '未发布', '未单独发布', '马上发布'] // 反向R-P3-2：枚举放开\n  const EN_WORDS = ['unreleased', 'pending release', 'released', 'very soon']\n  const zhMap = { '已发布': 'released', '待发布': 'pending release', '待·发布': 'pending release', '未发布': 'unreleased', '未单独发布': 'unreleased', '马上发布': 'released' }",
  },
}

function localTmp(prefix) {
  const base = process.env.DSH_TEST_TMP_LOCAL || '/home/xiaoqi/.cache/dsh-test-tmp'
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, prefix))
  tmpDirs.push(dir)
  return dir
}

function copyTree(dir) {
  cpSync(ROOT, dir, {
    recursive: true,
    dereference: true,
    filter: (src) => !/[/\\\\](node_modules|\.git)([/\\\\]|$)/.test(src),
  })
}

/** 正向：本树。反向：整树复制到外置盘、打唯一变异、门禁跑副本。 */
function prepareTree() {
  if (reverseMode === '') return ROOT
  const mutation = reverseEnvP1 !== '' ? UNVERIFIED_MUTATIONS[reverseEnvP1] : (reverseEnvP2 !== '' ? NPM_TRUTH_MUTATIONS[reverseEnvP2] : (reverseEnvP3 !== '' ? STATE_WORD_MUTATIONS[reverseEnvP3] : REVERSE_MUTATIONS[reverseMode]))
  assert.ok(mutation, '未知的反向开关值（C19/UNVERIFIED/NPM_TRUTH/STATE_WORD 各族 1|2；NPM_TRUTH 1|2|3）；C19=' + reverseEnvC19 + ' P1=' + reverseEnvP1 + ' P2=' + reverseEnvP2 + ' P3=' + reverseEnvP3)
  assertExternalDiskMounted(EXT_BASE)
  // 卫生（lead 12:33 缺口③）：上次被 kill 留下的同前缀副本 >1h 就清掉，避免 /media 上累积。
  try {
    for (const name of readdirSync(EXT_BASE)) {
      if (!name.startsWith('agent-lines-c19-reverse-')) continue
      const stale = join(EXT_BASE, name)
      if (Date.now() - statSync(stale).mtimeMs > 3600000) rmSync(stale, { recursive: true, force: true })
    }
  } catch { /* 目录不存在或并发删除：不阻断判据 */ }
  mkdirSync(EXT_BASE, { recursive: true })
  const dir = mkdtempSync(join(EXT_BASE, 'agent-lines-c19-reverse-'))
  tmpDirs.push(dir)
  copyTree(dir)
  const file = join(dir, mutation.file)
  const source = readFileSync(file, 'utf8')
  if (mutation.kind === 'delete-section') {
    const hits = source.split(mutation.anchor).length - 1
    assert.equal(hits, 1, '反向变异锚点（' + mutation.name + '）必须唯一命中，实际 anchor-hit=' + hits)
    const start = source.indexOf(mutation.anchor)
    const nextHead = source.indexOf('\n## ', start + 10)
    assert.notEqual(nextHead, -1, '必须找到下一个二级标题作为截断点')
    writeFileSync(file, source.slice(0, start) + source.slice(nextHead + 1))
  } else {
    const hits = source.split(mutation.from).length - 1
    assert.equal(hits, 1, '反向变异锚点（' + mutation.name + '）必须唯一命中，实际 anchor-hit=' + hits)
    writeFileSync(file, source.replace(mutation.from, () => mutation.to))
  }
  console.log('[meta] mode=' + reverseMode + ' ｜ ' + mutation.name + ' ｜ copy=' + file + ' ｜ anchor-hit=1')
  return dir
}

const TREE = prepareTree()

// 2026-12-08（0.15.3 首项）：发布态自适应探针——版本 + CHANGELOG 该版本节头状态词（C20 词表）。
// 用途：P4-2 / R-C15 / R-C21 不再写死「待发布态」，两态各自断言（已发布态全链必须 rc=0，回退待发布态仍绿）。

// 2026-12-08（README 业务化改写后）：当前版本行措辞可能为「当前发布：vX」或「当前版本：X」（en: Current release: vX / Current: X）。
// 夹具一律用下面两个 helper 重写，不再写死某一种措辞（避免文案一变就 0 命中假红）。
function rewriteZhCurrentVersion(text, from, to) {
  for (const label of ["当前发布：v", "当前版本：", "当前发布："]) {
    const before = label + from
    if (text.includes(before)) return text.split(before).join("当前版本：" + to)
  }
  assert.fail("夹具锚必须命中中文当前版本行（期望 " + from + "）")
}
function rewriteEnCurrentVersion(text, from, to) {
  for (const label of ["Current release: v", "Current: "]) {
    const before = label + from
    if (text.includes(before)) return text.split(before).join("Current: " + to)
  }
  assert.fail("夹具锚必须命中英文当前版本行（期望 " + from + "）")
}
function releaseState(tree = TREE) {
  const pkgVersion = JSON.parse(readFileSync(join(tree, 'package.json'), 'utf8')).version
  const changelog = readFileSync(join(tree, 'CHANGELOG.md'), 'utf8')
  const esc = (v) => String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const head = changelog.match(new RegExp('^## ' + esc(pkgVersion) + ' *[（(]([^)）]*)[)）]', 'm'))
  const headNote = head ? head[1] : ''
  const pending = /待发布|未发布|未单独发布/.test(headNote)
  const versions = [...changelog.matchAll(/^## (\d+\.\d+\.\d+)/gm)].map((m) => m[1])
  const prevReleased = versions.find((v) => v !== pkgVersion) ?? null
  return { pkgVersion, headNote, pending, prevReleased }
}


test.after(() => {
  for (const dir of tmpDirs) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } }
})

// 2026-12-08：本地桩 registry（G-P2-a 用）——固定 packument，去掉公网依赖（直连探测与 npm CLI 都认这个基址）。
async function startLocalRegistry() {
  const http = await import('node:http')
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ name: 'dsh-agent-lines', 'dist-tags': { latest: '0.15.1' }, versions: { '0.14.4': { version: '0.14.4' }, '0.15.1': { version: '0.15.1' } } }))
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { base: 'http://127.0.0.1:' + server.address().port, close: () => new Promise((r) => server.close(r)) }
}

// 2026-12-08：异步门禁（同进程本地桩 registry 用）——spawnSync 会阻塞事件循环，同进程 HTTP 桩无法应答，
// 表现为子进程连得上却等不到响应（实测 2×8s 超时）。凡「测试内起桩 + 跑门禁」必须用本函数。
const require = (await import('node:module')).createRequire(import.meta.url)

function gateAsync(tree, extraEnv) {
  return new Promise((resolve, reject) => {
    const { spawn } = require('node:child_process')
    const child = spawn(process.execPath, ['scripts/check-docs-consistency.mjs', '--json'], { cwd: tree, env: extraEnv ? { ...process.env, ...extraEnv } : process.env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += String(d) })
    child.stderr.on('data', (d) => { stderr += String(d) })
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('gateAsync timeout')) }, 600_000)
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('close', (code) => {
      clearTimeout(timer)
      let payload = null
      try { payload = JSON.parse(stdout.slice(stdout.indexOf('{'))) } catch {}
      resolve({ status: code, payload, raw: stdout + stderr })
    })
  })
}

function gate(tree, extraEnv) {
  const run = spawnSync(process.execPath, ['scripts/check-docs-consistency.mjs', '--json'], { cwd: tree, encoding: 'utf8', timeout: 600_000, env: extraEnv ? { ...process.env, ...extraEnv } : process.env })
  // S11：被信号杀（run.status === null）不得当成红，也不得当成绿 —— 显式判不可判。
  if (run.status === null) {
    throw new Error('[不可判] 文档门禁子进程被信号 ' + (run.signal || 'null') + ' 终止（timeout=600000ms），本轮结论不可用（不是红也不是绿）')
  }
  const out = String(run.stdout ?? '')
  const brace = out.indexOf('{')
  let payload = null
  try { payload = brace < 0 ? null : JSON.parse(out.slice(brace)) } catch { payload = null }
  return { status: run.status, payload, raw: out + String(run.stderr ?? '') }
}

// ⑰ 拆 C19（QA 09:3x）：C19 单项判定与「门禁整体 rc」解耦——整体红（如版本对齐存量）不得挟持 C19 单项的证明；
// 各自能单独红：C19 内容坏 ⇒ 只有 C19 用例红；别的 check 坏 ⇒ 只有整体用例红。
test('P3-D：C19 单项绿（与门禁整体 rc 解耦；last_seen=step 边界 / lastActivityAt=消息层 已写进两份 PROTOCOL + AGENTS 交叉引用）', { timeout: 600_000 }, () => {
  const result = gate(TREE)
  const c19 = (result.payload?.checks ?? []).find(check => String(check.name).includes('C19'))
  assert.ok(c19 !== undefined, '门禁输出里必须存在 C19 这一项')
  assert.equal(c19.pass, true, 'C19 必须绿（单项判定，不看整体 rc）；detail=' + JSON.stringify(c19.detail))
})

test('P3-D：门禁整体 rc==0（独立用例；版本对齐存量红期间此用例红，发布线对齐后自动转绿——不挟持 C19 单项）', { timeout: 600_000, skip: process.env.DSH_NPM_TRUTH_REVERSE === '2' ? "mode2 树级变异（registry 退本地不可达）连带 C14d na rc=2——本用例断言门禁整体 rc==0，非本变异对象；已知附带红，隔离声明（Lead 09:42 d 项，见 evidence B1-4FIX d 节）" : false }, () => {
  const result = gate(TREE)
  assert.equal(result.status, 0, '文档门禁必须 rc=0；输出=' + result.raw.slice(-800))
})

test('P3-D 反向：反转 C19 锚点句（句级）-> C19 必红且 delta 恰 1 条、门禁 rc!=0（外部副本，正向跑时也执行）', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-w12-reverse-')
  copyTree(dir)
  const doc = join(dir, 'docs', 'PROTOCOL.md')
  const source = readFileSync(doc, 'utf8')
  // ⑰ 句级突变（删整节会顺带打断 C3 zh/en h2 parity，不满足「只有 C19 新红」）：只反转 C19 锚点句含义，结构不动
  const anchor = '`lines.last_seen`（库字段）= **step 边界**'
  assert.equal(source.split(anchor).length - 1, 1, '变异锚点必须唯一命中')
  // ⑰ delta 反向：改坏 C19 单项 ⇒ 相对未变异副本，**只有 C19 那条新红**（与存量红解耦：存量红两条跑都在，不计入 delta）
  const failSet = (r) => new Set((r.payload?.checks ?? []).filter(c => !c.pass).map(c => c.name))
  const baseline = gate(dir)
  const before = failSet(baseline)
  assert.equal((baseline.payload?.checks ?? []).find(c => String(c.name).includes('C19'))?.pass, true, '未变异副本里 C19 必须绿（否则 delta 无意义）')
  writeFileSync(doc, source.replace(anchor, () => '`lines.last_seen`（库字段）= **消息层**'))
  const result = gate(dir)
  const after = failSet(result)
  const c19 = (result.payload?.checks ?? []).find(check => String(check.name).includes('C19'))
  assert.equal(c19?.pass, false, '删掉该节后 C19 必须红；' + JSON.stringify(c19))
  const newlyRed = [...after].filter(n => !before.has(n))
  assert.equal(newlyRed.length, 1, '⑰ 必须恰有一条新红（实测：' + JSON.stringify(newlyRed) + '）')
  assert.match(newlyRed[0], /C19/, '⑰ 新红必须是 C19（实测：' + newlyRed[0] + '）')
  assert.notEqual(result.status, 0, '删掉该节后门禁必须非 0 退出；实际 rc=' + result.status)
})

// ⑰-D1 反向（manager 09:40 裁定 A）：D1 取样口径修正的正反两证——
test('P3-D ⑰-D1 反向：DSH_ 前缀 env 不被当错误码索取表行；真错误码缺表必红', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-d1-reverse-')
  copyTree(dir)
  // 场景 1：造 DSH_ 前缀的 LINE_ 形态 env ⇒ D1 必须不红（不得逼人把配置塞进错误码表 = D845 族）
  const toolsPath = join(dir, 'lib', 'tools.js')
  writeFileSync(toolsPath, readFileSync(toolsPath, 'utf8') + '\nexport const D1_PROBE = process.env.DSH_LINE_FAKE_ENV_PROBE\n')
  const r1 = gate(dir)
  const d1 = (r1.payload?.checks ?? []).find(c => String(c.name).includes('D1'))
  assert.equal(d1?.pass, true, 'DSH_ 前缀 env 不得被 D1 当错误码索取表行；' + JSON.stringify(d1))
  // 场景 2：真错误码从 zh 表删行 ⇒ D1 必红且点名 missing in zh
  const proto = join(dir, 'docs', 'PROTOCOL.md')
  const src = readFileSync(proto, 'utf8')
  const row = '| LINE_LIMIT | line_create 会超过 maxLines |'
  assert.equal(src.split(row).length - 1, 1, '夹具锚点必须唯一命中')
  writeFileSync(proto, src.replace(row + '\n', ''))
  const r2 = gate(dir)
  const d12 = (r2.payload?.checks ?? []).find(c => String(c.name).includes('D1'))
  assert.equal(d12?.pass, false, '真错误码缺表必须红；' + JSON.stringify(d12))
  assert.match(String(d12?.detail ?? ''), /missing in zh: LINE_LIMIT/, '必须点名 missing in zh: LINE_LIMIT')
})
// ============================================================================
// P1（B1 2026-12-06）：缺数据不许装绿——四态 UNVERIFIED（rc=2，不进 PASS 计数）。
// 副本 copyTree 排除 .git ⇒ 天然无 git tag ⇒ C14b 走 SKIP 路径，是 P1 四态的现成夹具。
// 反向：DSH_UNVERIFIED_REVERSE=1（UNVERIFIED 回写装绿）| 2（exit 改回不看 unverified）⇒ G-P1-a 必红。
// ============================================================================
test('G-P1-a 未登记缺对象 ⇒ UNVERIFIED 行 + rc=2 + --json unverified=1（不进 PASS 计数）', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-p1-a-')
  copyTree(dir)
  // 反向模式（DSH_UNVERIFIED_REVERSE=1|2）：夹具副本内手工应用对应变异（copyTree 源固定 ROOT，须在此自变异）
  if (reverseEnvP1 !== '') {
    const m = UNVERIFIED_MUTATIONS[reverseEnvP1]
    const g1 = join(dir, m.file)
    const gs = readFileSync(g1, 'utf8')
    assert.equal(gs.split(m.from).length - 1, 1, 'P1 反向变异锚必须唯一命中（' + m.name + '）')
    writeFileSync(g1, gs.replace(m.from, () => m.to))
  }
  const wl = join(dir, 'criteria', 'expected-skips.json')
  const src = readFileSync(wl, 'utf8')
  // B2（2026-12-07）：C14b 在待发布期有两条登记（missing=git tag / missing=待发布版本），锚必须带 missing 才唯一
  const entry = ['"check": "C14b release claims match tag",', '      "missing": "git tag"'].join('\n')  // B2：C14b 待发布期有两条登记，锚必须带 missing 才唯一
  assert.equal(src.split(entry).length - 1, 1, '白名单条目锚必须唯一命中（副本=' + dir + '）')
  writeFileSync(wl, src.replace(entry, '"check": "C14b-p1-a-removed"')) // 摘掉登记 ⇒ 意外跳过
  const result = gate(dir)
  assert.equal(result.status, 2, '未登记缺对象必须 rc=2；实际=' + result.status + '；输出尾=' + result.raw.slice(-300))
  const c14b = (result.payload?.checks ?? []).find(c => c.name === 'C14b release claims match tag')
  assert.match(String(c14b?.detail ?? ''), /UNVERIFIED \(缺对象:git tag/, 'SKIP 行必须写缺哪个对象且态为 UNVERIFIED；实际=' + JSON.stringify(c14b?.detail))
  assert.equal(result.payload?.unverified, 1, 'G-P1-c：--json 出口 unverified 必须=1；实际=' + JSON.stringify(result.payload?.unverified))
  assert.equal(result.payload?.ok, false, 'unverified>0 时 ok 必须 false（不进 PASS 计数）')
})

test('G-P1-b 白名单登记 ⇒ SKIP-EXPECTED 计 INFO：rc=0 + skips=1 + unverified=0（预期跳过不误伤）', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-p1-b-')
  copyTree(dir) // 副本白名单保留登记条目（.git 排除 ⇒ C14b 走 SKIP，登记态）
  if (reverseEnvP1 !== '') {
    const m = UNVERIFIED_MUTATIONS[reverseEnvP1]
    const g1 = join(dir, m.file)
    const gs = readFileSync(g1, 'utf8')
    assert.equal(gs.split(m.from).length - 1, 1, 'P1 反向变异锚必须唯一命中（' + m.name + '）')
    writeFileSync(g1, gs.replace(m.from, () => m.to))
  }
  const result = gate(dir)
  assert.equal(result.status, 0, '登记过的预期跳过不得误红（rc=0）；实际=' + result.status + '；输出尾=' + result.raw.slice(-300))
  // B2（0.15.2）：skips 与版本态自洽——待发布期夹具（主仓拷贝）C14d 走待发布豁免（SKIP+1），C14b 走白名单（SKIP+1）；
  // 真发布（状态词转已发布）后 C14d 恢复 registry 对账不 skip，skips 回 1——断言两态，发布后自动回窄。
  const pkgVersion = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version
  const head = readFileSync(join(dir, 'CHANGELOG.md'), 'utf8').match(new RegExp('^## ' + String(pkgVersion).replace(/[.*+?^${}()|[\\]/g, '\$&') + ' *[（(]([^)）]*)[)）]', 'm'))
  const pendingWord = head ? /待发布|未发布|未单独发布/.test(head[1]) : false
  assert.equal(result.payload?.skips, pendingWord ? 2 : 1, '--json skips 两态自洽（待发布=2：C14b 白名单+C14d 待发布豁免；已发布=1：仅 C14b 白名单）；实际=' + JSON.stringify(result.payload?.skips))
  assert.equal(result.payload?.unverified, 0, '预期跳过不得计入 unverified')
  assert.equal(result.payload?.ok, true, '登记态 ok=true（预期跳过不算失败）')
})

// ============================================================================
// P2（B1 2026-12-06）：声明与现实对账（npm 真值）——C14d。
// 夹具链：a=三处版本改假值 9.9.9（现有 C14/C14c 已知洞全绿）⇒ C14d 必点名 mismatch；
// b=DSH_NPM_REGISTRY 不可达 ⇒ UNVERIFIED rc=2 + npmTruth=na；c=json npmTruth 键。
// 反向：DSH_NPM_TRUTH_REVERSE=1（查不到当已发布）⇒ G-P2-a 必红；
//       =2（registry URL 退回本地不可达）⇒ G-P2-a/c 必红（G-P2-b 同 na 形态不独红）。
// ============================================================================
function applyP2Mutation(dir) {
  if (reverseEnvP2 === '') return
  const m = NPM_TRUTH_MUTATIONS[reverseEnvP2]
  const g1 = join(dir, m.file)
  const gs = readFileSync(g1, 'utf8')
  assert.equal(gs.split(m.from).length - 1, 1, 'P2 反向变异锚必须唯一命中（' + m.name + '）')
  writeFileSync(g1, gs.replace(m.from, () => m.to))
}

test('G-P2-a 版本三处同假值 9.9.9（现有判据已知洞）⇒ C14d 必点名 mismatch（不许静默绿）', { timeout: 600_000 }, async () => {
  const dir = localTmp('agent-lines-p2-a-')
  copyTree(dir)
  applyP2Mutation(dir)
  // B2（0.15.2）：夹具锚随主仓版本演进 0.15.1→0.15.2（package.json / zh / en 三处版本锚必须同步升级——
// 版本字面锚漂移=夹具断言 0 命中必红，历史教训 P2-B1 施工期 0.15.0→0.15.1 同款）。9.9.9 无 CHANGELOG 节头 ⇒ pendingWord=false ⇒ 走对账 ⇒ registry 无 9.9.9 ⇒ mismatch。
  for (const [f, from, to] of [
    ['package.json', '"version": "' + releaseState(TREE).pkgVersion + '"', '"version": "9.9.9"'],
    ['docs/index.html', '最新版本：<b>v' + releaseState(TREE).pkgVersion + '</b>', '最新版本：<b>v9.9.9</b>'],
    ['docs/en/index.html', 'Latest version: <b>v' + releaseState(TREE).pkgVersion + '</b>', 'Latest version: <b>v9.9.9</b>'],
  ]) {
    const p = join(dir, f)
    const s2 = readFileSync(p, 'utf8')
    assert.equal(s2.split(from).length - 1, 1, '版本锚必须唯一命中: ' + f)
    writeFileSync(p, s2.replace(from, () => to))
  }
  // 2026-12-08（C14d 直连修复）：去掉公网依赖——本地桩 registry 明确只有 0.14.4/0.15.1 ⇒ 9.9.9 必 mismatch（可复现）
  const stub = await startLocalRegistry()
  let result
  try { result = await gateAsync(dir, { DSH_NPM_REGISTRY: stub.base }) } finally { await stub.close() }
  const c14d = (result.payload?.checks ?? []).find(c => c.name.includes('C14d'))
  assert.equal(c14d?.pass, false, 'C14d 必须红（mismatch）——文档说 9.9.9 已发布、registry 无此版本；现有判据全绿的已知洞必须被 C14d 点名；' + JSON.stringify(c14d))
  assert.match(String(c14d?.detail ?? ''), /9\.9\.9/, 'C14d 必须点名假版本号')
  assert.equal(result.payload?.npmTruth, 'mismatch', 'G-P2-c：json npmTruth=mismatch')
})

test('G-P2-b registry 不可达（等价断网）⇒ UNVERIFIED rc=2 + json npmTruth=na（不许 PASS）', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-p2-b-')
  copyTree(dir)
  applyP2Mutation(dir)
  // 0.15.3：收敛态按 releaseState 现取（版本与当前发布都不写死），先翻成已发布态再测 na
  // 夹具把状态改成「已发布且版本一致」的收敛态以测 na：CHANGELOG 去掉待发布词（中英同改保 C20），
  // package 版本与 README「当前发布」同设为 CHANGELOG 首节版本，并把 README 里限定到 0.15.2 的「待发布」字样去掉（C7）。
  { const zh = join(dir, 'CHANGELOG.md'); const z = readFileSync(zh, 'utf8'); if (z.includes('，待发布')) writeFileSync(zh, z.replace('，待发布', '')) }
  { const en = join(dir, 'CHANGELOG.en.md'); const e = readFileSync(en, 'utf8'); if (e.includes(', pending release')) writeFileSync(en, e.replace(', pending release', '')) }
  {
    const zhPath = join(dir, 'README.md')
    let t = readFileSync(zhPath, 'utf8')
    // 0.15.3：按状态探针现取（不写死版本）——把「当前发布」改到当前 package 版本，并清掉待发布词
    const st = releaseState(dir)
    t = rewriteZhCurrentVersion(t, st.prevReleased, st.pkgVersion)
    t = t.split('当前发布 `' + st.prevReleased + '`').join('当前发布 `' + st.pkgVersion + '`')
    t = t.split('待发布').join('')  // 收敛态：整词清掉（精确括号正则随文案漂移，实测栽过）
    writeFileSync(zhPath, t)
    const enPath = join(dir, 'README.en.md')
    let u = readFileSync(enPath, 'utf8')
    u = rewriteEnCurrentVersion(u, st.prevReleased, st.pkgVersion)
    u = u.split('Current release `' + st.prevReleased + '`').join('Current release `' + st.pkgVersion + '`')
    u = u.split('pending release').join('')  // 同上（en）
    // docs/*.md 同批收敛：C7 也扫 docs（发布序列文档本身会写「待发布」这个流程词），收敛态必须全域无此词
    for (const name of readdirSync(join(dir, 'docs'))) {
      if (!name.endsWith('.md')) continue
      const p = join(dir, 'docs', name)
      const txt = readFileSync(p, 'utf8')
      const next = txt.split('待发布').join('').split('pending release').join('')
      if (next !== txt) writeFileSync(p, next)
    }
    writeFileSync(enPath, u)
  }
  const result = gate(dir, { DSH_NPM_REGISTRY: 'http://127.0.0.1:9' }) // 不监听端口 = 等价断网
  assert.equal(result.status, 2, '不可达必须 UNVERIFIED rc=2；实际=' + result.status + '；尾=' + result.raw.slice(-300))
  const c14d = (result.payload?.checks ?? []).find(c => c.name.includes('C14d'))
  assert.match(String(c14d?.detail ?? ''), /UNVERIFIED \(缺对象:npm registry 可达性/, '态必须 UNVERIFIED 且写缺哪个对象（P1 四态）')
  assert.equal(result.payload?.npmTruth, 'na', 'G-P2-c：json npmTruth=na')
  assert.equal(result.payload?.unverified, 1, 'unverified 计数=1')
})

test('G-P2-c 主仓 npmTruth 与 CHANGELOG 状态词自洽（B2 0.15.2 起两态：待发布⇒pending SKIP；已发布⇒ok 对账）', { timeout: 600_000 }, () => {
  const result = gate(TREE)
  const pkgVersion = JSON.parse(readFileSync(join(TREE, 'package.json'), 'utf8')).version
  const head = readFileSync(join(TREE, 'CHANGELOG.md'), 'utf8').match(new RegExp('^## ' + String(pkgVersion).replace(/[.*+?^${}()|[\\]/g, '\$&') + ' *[（(]([^)）]*)[)）]', 'm'))
  const pending = head ? /待发布|未发布|未单独发布/.test(head[1]) : false
  if (pending) {
    assert.equal(result.payload?.npmTruth, 'pending', '待发布版本 npmTruth=pending（SKIP-EXPECTED 不问 registry 不装绿）；实际=' + JSON.stringify(result.payload?.npmTruth))
    const c14d = (result.payload?.checks ?? []).find(c => c.name.includes('C14d'))
    assert.equal(c14d?.pass, true, 'C14d 待发布态走 SKIP-EXPECTED（pass=true 登记跳过）；' + JSON.stringify(c14d))
    assert.match(String(c14d?.detail ?? ''), /待发布版本/, 'SKIP detail 必须写明待发布豁免')
  } else {
    assert.equal(result.payload?.npmTruth, 'ok', '已发布版本可达时 npmTruth=ok；实际=' + JSON.stringify(result.payload?.npmTruth))
    const c14d = (result.payload?.checks ?? []).find(c => c.name.includes('C14d'))
    assert.equal(c14d?.pass, true, 'C14d 主仓必须绿（该版本真在 registry）；' + JSON.stringify(c14d))
  }
})

// ============================================================================
// P3（B1 2026-12-06）：CHANGELOG 状态词中英互锁——C20。
// 夹具链：a=只改 zh 侧 0.15.0 待发布→已发布（en 不跟）⇒ C20 必红；
// b=中英同时改非法词（马上发布/very soon）⇒ C20 必红（枚举封闭）；
// c=删 zh 侧状态词声明句 ⇒ C20 必红（互指双向句锚定）。
// 反向：DSH_DOCS_STATE_WORD_REVERSE=1（比对被删）⇒ G-P3-a 必红；
//       =2（枚举放开）⇒ G-P3-b 必红。
// ============================================================================
function applyP3Mutation(dir) {
  if (reverseEnvP3 === '') return
  const m = STATE_WORD_MUTATIONS[reverseEnvP3]
  const g1 = join(dir, m.file)
  const gs = readFileSync(g1, 'utf8')
  assert.equal(gs.split(m.from).length - 1, 1, 'P3 反向变异锚必须唯一命中（' + m.name + '）')
  writeFileSync(g1, gs.replace(m.from, () => m.to))
}

test('G-P3-a 只改 CHANGELOG.md 一侧状态词（en 不跟）⇒ C20 必红', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-p3-a-')
  copyTree(dir)
  applyP3Mutation(dir)
  const p = join(dir, 'CHANGELOG.md')
  const s2 = readFileSync(p, 'utf8')
  const anchor = '## 0.15.0 (2026-12-01，待发布)'
  assert.equal(s2.split(anchor).length - 1, 1, '0.15.0 zh 状态行锚必须唯一命中')
  writeFileSync(p, s2.replace(anchor, () => '## 0.15.0 (2026-12-01，已发布)'))
  const result = gate(dir)
  const c20 = (result.payload?.checks ?? []).find(c => c.name.includes('C20'))
  assert.equal(c20?.pass, false, 'C20 必须红：zh 待发布→已发布、en pending release 没跟；' + JSON.stringify(c20))
  assert.match(String(c20?.detail ?? ''), /状态不同/, 'C20 必须点名状态不同')
})

test('G-P3-b 词表外状态词不入合法面（zh 非法词 + en released ⇒ 异态必红）', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-p3-b-')
  copyTree(dir)
  applyP3Mutation(dir)
  const pz = join(dir, 'CHANGELOG.md'), pe = join(dir, 'CHANGELOG.en.md')
  const sz = readFileSync(pz, 'utf8'), se = readFileSync(pe, 'utf8')
  assert.equal(sz.split('## 0.15.0 (2026-12-01，待发布)').length - 1, 1, 'zh 0.15.0 锚唯一')
  assert.equal(se.split('## 0.15.0 (2026-12-01, pending release)').length - 1, 1, 'en 0.15.0 锚唯一')
  // zh 词表外词（马上发布）不入合法态 ⇒ unspecified；en 侧改为 released ⇒ 异态必红。
  // 反向 =2（枚举放开+映射）时 zh 被装成 released、en 也 released ⇒ 同态装绿 ⇒ 本断言必红。
  writeFileSync(pz, sz.replace('## 0.15.0 (2026-12-01，待发布)', () => '## 0.15.0 (2026-12-01，马上发布)'))
  writeFileSync(pe, se.replace('## 0.15.0 (2026-12-01, pending release)', () => '## 0.15.0 (2026-12-01, released)'))
  const result = gate(dir)
  const c20 = (result.payload?.checks ?? []).find(c => c.name.includes('C20'))
  assert.equal(c20?.pass, false, 'C20 必须红：zh 词表外词不入合法面（unspecified）、en 已发布 ⇒ 异态；反向 =2 装合法后此断言失守；' + JSON.stringify(c20))
  assert.match(String(c20?.detail ?? ''), /状态不同/, 'C20 必须点名状态不同')
})

test('G-P3-c 删 zh 侧状态词声明句 ⇒ C20 必红（互指双向句锚定）', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-p3-c-')
  copyTree(dir)
  applyP3Mutation(dir)
  const p = join(dir, 'CHANGELOG.md')
  const s2 = readFileSync(p, 'utf8')
  const line = s2.split('\n').find(l => l.includes('状态词逐版本一致'))
  assert.ok(line, 'zh 侧声明句必须存在（前置）')
  writeFileSync(p, s2.replace(line, () => ''))
  const result = gate(dir)
  const c20 = (result.payload?.checks ?? []).find(c => c.name.includes('C20'))
  assert.equal(c20?.pass, false, 'C20 必须红：互指声明句缺一侧；' + JSON.stringify(c20))
  assert.match(String(c20?.detail ?? ''), /状态词声明句/, 'C20 必须点名声明句缺失')
})

test('G-P3-d 两侧同改非法词（zh 马上发布 + en very soon）⇒ C20 必红（fail-closed，不再同态装绿）', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-p3-d-')
  copyTree(dir)
  applyP3Mutation(dir)
  const pz = join(dir, 'CHANGELOG.md'), pe = join(dir, 'CHANGELOG.en.md')
  const sz = readFileSync(pz, 'utf8'), se = readFileSync(pe, 'utf8')
  assert.equal(sz.split('## 0.15.1（2026-12-02）').length - 1, 1, 'zh 0.15.1 头锚唯一')
  assert.equal(se.split('## 0.15.1 (2026-12-02)').length - 1, 1, 'en 0.15.1 头锚唯一')
  // Lead 09:42 复现形态：两侧同改词表外状态位词——旧实现两侧同 unspecified 同态装绿；fail-closed 后词表外状态位词本身必红。
  writeFileSync(pz, sz.replace('## 0.15.1（2026-12-02）', () => '## 0.15.1（2026-12-02，马上发布）'))
  writeFileSync(pe, se.replace('## 0.15.1 (2026-12-02)', () => '## 0.15.1 (2026-12-02, very soon)'))
  const result = gate(dir)
  const c20 = (result.payload?.checks ?? []).find(c => c.name.includes('C20'))
  assert.equal(c20?.pass, false, 'C20 必须红：词表外状态位词 fail-closed（两侧同改非法词不再同态装绿）；' + JSON.stringify(c20))
  assert.match(String(c20?.detail ?? ''), /词表外状态位词/, 'C20 必须点名词表外状态位词')
})

// ============================================================================
// P4（B2 2026-12-07 ②）：待发布豁免**发布后必须失效**——registry latest == package 版本时仍 skip 即红。
// 判定逻辑拆到 scripts/lib/npm-truth.mjs 的纯函数 decideNpmTruth（三轴：pendingWord / reachable / latest），
// 本用例逐格验判定表 + 咬门禁接线；反向把纯函数改回「待发布一律 pending」⇒ 判定表用例必红。
// 这么做的原因：真打 npm 证明「发布后失效」= 必须真发布，施工期不可能；纯函数让守门逻辑提前可验，
// 且接线由源级断言咬住（门禁里有 decideNpmTruth( 调用，pending 分支按 verdict.result 分流）。
// ============================================================================
const NPM_TRUTH_PATH = join(TREE, 'scripts', 'lib', 'npm-truth.mjs')
const GATE_PATH = join(TREE, 'scripts', 'check-docs-consistency.mjs')

function loadNpmTruth(source) {
  const href = 'data:text/javascript;base64,' + Buffer.from(source, 'utf8').toString('base64')
  return import(href)
}

test('P4-1 判定表：待发布期 registry 已见该版本 ⇒ 必判 mismatch（豁免失效），其余三轴组合按表', { timeout: 120_000 }, async () => {
  const { decideNpmTruth } = await loadNpmTruth(readFileSync(NPM_TRUTH_PATH, 'utf8'))
  const base = { pkgVersion: '0.15.2', headNote: '2026-12-07，待发布' }
  // ① 待发布 + registry 已见该版本 ⇒ mismatch（发布后守门）
  {
    const v = decideNpmTruth({ ...base, pendingWord: true, reachable: true, latest: '0.15.2' })
    assert.equal(v.result, 'mismatch', '待发布但 registry latest 已是该版本 ⇒ 必须判 mismatch；实际=' + JSON.stringify(v))
    assert.match(v.reason, /豁免失效/, 'mismatch 必须点名「豁免失效」；实际=' + v.reason)
  }
  // ② 待发布 + registry 未见该版本 ⇒ pending（正常放行）
  {
    const v = decideNpmTruth({ ...base, pendingWord: true, reachable: true, latest: '0.15.1' })
    assert.equal(v.result, 'pending', '待发布且 registry 未见 ⇒ pending；实际=' + JSON.stringify(v))
  }
  // ③ 待发布 + registry 不可达 ⇒ pending（不装绿也不装红，SKIP 由白名单登记兜底）
  {
    const v = decideNpmTruth({ ...base, pendingWord: true, reachable: false, latest: null })
    assert.equal(v.result, 'pending', '待发布且不可达 ⇒ pending；实际=' + JSON.stringify(v))
  }
  // ④ 已发布 + registry 一致 ⇒ ok
  {
    const v = decideNpmTruth({ pkgVersion: '0.15.2', pendingWord: false, headNote: '', reachable: true, latest: '0.15.2' })
    assert.equal(v.result, 'ok', '已发布且 registry 一致 ⇒ ok；实际=' + JSON.stringify(v))
  }
  // ⑤ 已发布 + registry 不一致 ⇒ mismatch
  {
    const v = decideNpmTruth({ pkgVersion: '0.15.2', pendingWord: false, headNote: '', reachable: true, latest: '0.15.1' })
    assert.equal(v.result, 'mismatch', '已发布但 registry 不一致 ⇒ mismatch；实际=' + JSON.stringify(v))
  }
  // ⑥ 已发布 + 不可达 ⇒ na（P1 四态：未检不是通过）
  {
    const v = decideNpmTruth({ pkgVersion: '0.15.2', pendingWord: false, headNote: '', reachable: false, latest: null })
    assert.equal(v.result, 'na', '已发布且不可达 ⇒ na；实际=' + JSON.stringify(v))
  }
})

test('P4-2 接线：门禁 C14d 必须调 decideNpmTruth 且按其 result 分流（不许内联自 declared）', { timeout: 120_000 }, () => {
  const gateSrc = readFileSync(GATE_PATH, 'utf8')
  // 2026-12-08（C14d 稳定性修复）：登记口径——探测直连 registry，判定交 lib/registry-probe.mjs 的 decideRegistryTruth；
  // npm-truth.mjs 仍是「待发布是否过期」的规则源，但 C14d 的接线点已换成直连探测（不得再用 npm CLI）
  assert.match(gateSrc, /import \{ probeRegistry, decideRegistryTruth \} from '\.\.\/lib\/registry-probe\.mjs'/, '门禁必须 import 直连探测与判定纯函数')
  assert.match(gateSrc, /decideRegistryTruth\(\{ pkgVersion, pendingWord, headNote, probe \}\)/, 'C14d 必须把探测结果交给判定纯函数')
  assert.match(gateSrc, /probeRegistry\(\{ base: registryBase, pkgName, pkgVersion, timeoutMs: 12000, retries: 2 \}\)/, 'C14d 必须走直连探测（0.15.4 起 12s + 重试 2；随预算演进同步）')
  assert.doesNotMatch(gateSrc, /spawnSync\('npm'/, 'C14d 不得再用 npm CLI（实测单次 78–79s，8s 预算必超时 ⇒ 发布闸不可复现）')
  assert.match(gateSrc, /if \(verdict\.result === 'mismatch'\)/, 'mismatch 必须按 verdict 分流到 fail（红）')
  // C21 / C14d 豁免：**两态自适应**（0.15.3 首项）——待发布期必须登记；已发布期必须已清理（残留即红）
  const state = releaseState(TREE)
  const skips = JSON.parse(readFileSync(join(TREE, 'criteria', 'expected-skips.json'), 'utf8'))
  const c14dEntries = (skips.skips || []).filter((x) => x && String(x.check).includes('C14d') && x.missing === '待发布版本')
  if (state.pending) {
    assert.equal(c14dEntries.length, 1, 'P4-2 待发布态：expected-skips.json 必须恰登记 1 条 C14d；实际=' + JSON.stringify((skips.skips || []).map((x) => [x.check, x.missing])))
    assert.ok(String(c14dEntries[0].reason || '').length > 10, 'P4-2 待发布态：C14d 登记条目必须写明 reason（为什么可以跳过）')
  } else {
    assert.equal(c14dEntries.length, 0, 'P4-2 已发布态：待发布豁免必须已清理（残留即红）；实际=' + JSON.stringify(c14dEntries))
  }
  const doc = gate(TREE)
  const c21 = (doc.payload?.checks ?? []).find((c) => String(c.name).includes('C21'))
  assert.equal(c21?.pass, true, 'P4-2：C21 两态都必须绿；实际=' + JSON.stringify(c21))
  if (!state.pending) {
    const c14d = (doc.payload?.checks ?? []).find((c) => String(c.name).includes('C14d'))
    assert.ok(!/^SKIP-EXPECTED/.test(String(c14d?.detail || '')), 'P4-2 已发布态：C14d 不得再 SKIP-EXPECTED（发布后必须真值对账）；实际=' + JSON.stringify(c14d))
  }
})

test('P4-3 反向：纯函数改回「待发布一律 pending」⇒ P4-1 的 mismatch 断言必红', { timeout: 120_000 }, async (t) => {
  // 独立开关（不改树、不占四族反向语义）：只在内存里变异纯函数后重新 import，故可与 C19/P1/P2/P3 族并存
  if (process.env.DSH_NPM_TRUTH_PUBLISHED_REVERSE !== '1') return t.skip('未设置 DSH_NPM_TRUTH_PUBLISHED_REVERSE=1（正向跑不带反向）')
  const src = readFileSync(NPM_TRUTH_PATH, 'utf8')
  const from = 'if (latestKnown && latest.trim() === ver) {'
  const to = 'if (false) {  // 反向 P4：发布后守门被删（待发布一律 pending）'
  assert.equal(src.split(from).length - 1, 1, 'P4 反向锚必须唯一命中 npm-truth.mjs')
  const { decideNpmTruth } = await loadNpmTruth(src.replace(from, to))
  const v = decideNpmTruth({ pkgVersion: '0.15.2', pendingWord: true, headNote: '待发布', reachable: true, latest: '0.15.2' })
  assert.equal(v.result, 'pending', '反向：守门被删后必须落回 pending（否则反向不成立）；实际=' + JSON.stringify(v))
  assert.throws(() => assert.equal(v.result, 'mismatch', '正向断言：必须判 mismatch'), /必须判 mismatch/, '反向：正向的 mismatch 断言必须真的抛错（守门删除即被咬住）')
})

// ============================================================================
// P5（B2 2026-12-07 三）：本轮放宽/新增的三条口径必须各配反向——放宽判据没有反向对=假绿家族。
//   R-C15 待发布期把「当前发布」写成错误的上一个版本 ⇒ C15 必红；
//   R-C7  在非紧邻待发布版本号的行写裸「待发布」 ⇒ C7 必红；
//   R-C21 删 expected-skips 任一条（C14d）⇒ C21 必红（同时 C14d 落 UNVERIFIED）。
// 三条都真跑门禁子进程并断言 FAIL 明细与红原文，不只给绿面。
// ============================================================================

test('R-C15 两态：「当前发布」写错版本 ⇒ C15 必红（锚按现取版本自适应，不写死 0.15.1）', { timeout: 600_000 }, () => {
  const state = releaseState(TREE)
  const expected = state.pending ? state.prevReleased : state.pkgVersion
  assert.ok(expected, 'R-C15：先要能算出该态应有的「当前发布」版本')
  const dir = localTmp('agent-lines-r-c15-')
  copyTree(dir)
  const zh = join(dir, 'README.md')
  const before = readFileSync(zh, 'utf8')
  const anchorPair = ['当前发布：v' + expected, '当前版本：' + expected].filter((x) => before.includes(x))
  assert.equal(anchorPair.length, 1, 'R-C15 锚必须唯一命中 README.md（期望 ' + expected + '）')
  const wrong = state.prevReleased && state.prevReleased !== expected ? state.prevReleased : '0.0.1'
  writeFileSync(zh, before.split(anchorPair[0]).join('当前版本：' + wrong))
  const result = gate(dir)
  const c15 = (result.payload?.checks ?? []).find((c) => String(c.name).includes('C15'))
  assert.equal(c15?.pass, false, 'R-C15：C15 必红；实际=' + JSON.stringify(c15))
  const detail = String(c15?.detail ?? '')
  assert.ok(detail.includes('README.md: ' + wrong + '（expect ' + expected), 'R-C15：必须点名「写的是 ' + wrong + '、应为 ' + expected + '」；实际=' + detail)
  console.log('R-C15 红原文（' + (state.pending ? '待发布态' : '已发布态') + '）: ' + detail)
})
test('R-C7 非紧邻待发布版本号的行写裸「待发布」⇒ C7 必红（收窄后仍能咬陈旧标记）', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-r-c7-')
  copyTree(dir)
  const doc = join(dir, 'docs', 'ARCHITECTURE.md')
  const before = readFileSync(doc, 'utf8')
  // 追加一行「裸待发布」：不带任何版本号 ⇒ 不满足「紧邻待发布版本」限定
  writeFileSync(doc, before + '\n- 状态：待发布（这一行故意不带版本号，验 C7 收窄后仍咬）\n')
  const result = gate(dir)
  const c7 = (result.payload?.checks ?? []).find((c) => String(c.name).includes('C7'))
  assert.equal(c7?.pass, false, 'R-C7：C7 必红；实际=' + JSON.stringify(c7))
  assert.match(String(c7?.detail ?? ''), /非法「待发布」/, 'R-C7：必须点名非法用法；实际=' + JSON.stringify(c7?.detail))
  console.log('R-C7 红原文: ' + String(c7?.detail))
})

test('R-C21 两态自适应：待发布须点名两条登记 / 已发布须「无需登记」+ 不在白名单（正反各态）', { timeout: 900_000 }, () => {
  const state = releaseState(TREE)
  // 正：主仓 C21 必须绿
  const base = gate(TREE)
  const c21ok = (base.payload?.checks ?? []).find((c) => String(c.name).includes('C21'))
  assert.equal(c21ok?.pass, true, 'R-C21 正：主仓 C21 必须绿；实际=' + JSON.stringify(c21ok))
  const okText = String(c21ok?.name ?? '') + ' ' + String(c21ok?.detail ?? '')
  if (state.pending) {
    // 待发布态：必须点名 C14d + C14b 两条登记（ok() 把文案放 name）
    assert.match(okText, /C14d \+ C14b/, 'R-C21 正（待发布）：必须点名两条登记；实际=' + JSON.stringify(c21ok))
  } else {
    // 已发布态：必须报「非待发布期，无需登记」，且 C14d/C14b 的待发布豁免不在 expected-skips
    assert.match(okText, /非待发布期，无需登记/, 'R-C21 正（已发布）：必须报「非待发布期，无需登记」；实际=' + JSON.stringify(c21ok))
    const skips = JSON.parse(readFileSync(join(TREE, 'criteria', 'expected-skips.json'), 'utf8'))
    const leftover = (skips.skips || []).filter((s) => s && s.missing === '待发布版本')
    assert.equal(leftover.length, 0, 'R-C21 正（已发布）：待发布豁免必须已清理；实际=' + JSON.stringify(leftover))
  }
  // 反（**按态分支**，两态各一条反向）——0.15.3 返工 2：已发布态没有可删条目，不能无条件 filter「恰好删一条」
  const dir = localTmp('agent-lines-r-c21-')
  copyTree(dir)
  const wl = join(dir, 'criteria', 'expected-skips.json')
  const doc = JSON.parse(readFileSync(wl, 'utf8'))
  if (state.pending) {
    // 待发布态：删掉 C14d 登记 ⇒ C21 必红（C14d 同时落 UNVERIFIED）
    const kept = doc.skips.filter((s) => !(String(s.check).includes('C14d') && s.missing === '待发布版本'))
    assert.equal(kept.length, doc.skips.length - 1, 'R-C21 反（待发布）：必须恰好删掉 C14d 一条')
    writeFileSync(wl, JSON.stringify({ ...doc, skips: kept }, null, 2))
  } else {
    // 已发布态：把 CHANGELOG 中英节头翻回待发布但不登记豁免 ⇒ C21 必红（发布态不放行，语义并入本用例）
    const leftovers = doc.skips.filter((s) => s && s.missing === '待发布版本')
    assert.equal(leftovers.length, 0, 'R-C21 反（已发布）前提：待发布豁免必须已清理')
    for (const [f, from, to] of [['CHANGELOG.md', '，已发布', '，待发布'], ['CHANGELOG.en.md', ', released', ', pending release']]) {
      const p = join(dir, f); const s2 = readFileSync(p, 'utf8'); assert.ok(s2.includes(from), 'R-C21 反（已发布）锚必须命中 ' + f); writeFileSync(p, s2.replace(from, () => to))
    }
  }
  const result = gate(dir)
  const c21 = (result.payload?.checks ?? []).find((c) => String(c.name).includes('C21'))
  assert.equal(c21?.pass, false, 'R-C21 反：C21 必红；实际=' + JSON.stringify(c21))
  assert.match(String(c21?.detail ?? ''), /C14d/, 'R-C21 反：必须点名缺的是 C14d；实际=' + JSON.stringify(c21?.detail))
  const c14d = (result.payload?.checks ?? []).find((c) => String(c.name).includes('C14d'))
  if (state.pending) {
    assert.match(String(c14d?.detail ?? ''), /UNVERIFIED \(缺对象:白名单登记/, 'R-C21 反（待发布）：C14d 必须落 UNVERIFIED（不装绿）；实际=' + JSON.stringify(c14d?.detail))
  } else {
    // 已发布态反档：翻词后 registry 已见该版本 ⇒ C14d 判「豁免失效」mismatch（比 UNVERIFIED 更强），但绝不许落回 SKIP-EXPECTED
    assert.ok(!/^SKIP-EXPECTED/.test(String(c14d?.detail || '')), 'R-C21 反（已发布）：C14d 不得再 SKIP-EXPECTED；实际=' + JSON.stringify(c14d?.detail))
  }
  console.log('R-C21 红原文: ' + String(c21?.detail))
  console.log('R-C21 C14d 态: ' + String(c14d?.detail))
})

// ============================================================================
// P6（0.15.3 首项）：**两态都必须绿**——用「状态词副本」把当前树翻成另一态，再跑同一批判据。
//   ① 已发布态副本（CHANGELOG 中英同改「已发布」+ README 当前发布改到当前版本 + 豁免清理）⇒ 三例必须绿；
//   ② 状态词写错（只翻中英 CHANGELOG 不改 README）⇒ C15 必红（证明自适应不是「改宽到永远绿」）。
// ============================================================================

test('P6-1 已发布态副本：三例自适应后仍绿（翻状态词 + 当前发布改到本版 + 豁免清理）', { timeout: 900_000 }, (t) => {
  const dir = localTmp('agent-lines-p6-1-')
  copyTree(dir)
  const state = releaseState(dir)
  if (!state.pending) return t.skip('P6-1 前提不成立：本树已是已发布态，待发布→已发布 的翻态演练无对象（该态由 R-C15/R-C21 的已发布分支与 P6-2 覆盖）')
  assert.ok(state.prevReleased, 'P6-1 前提：必须能算出上一个已发布版本')
  // 翻成已发布态：CHANGELOG 中英同改（保 C20 同态）+ README 当前发布改到本版 + docs/index 一致 + 豁免清理
  for (const [f, from, to] of [
    ['CHANGELOG.md', '，待发布', '，已发布'],
    ['CHANGELOG.en.md', ', pending release', ', released'],
  ]) {
    const p = join(dir, f); const s2 = readFileSync(p, 'utf8')
    assert.ok(s2.includes(from), 'P6-1 锚必须命中 ' + f)
    writeFileSync(p, s2.replace(from, () => to))
  }
  { const p = join(dir, 'README.md'); const s2 = readFileSync(p, 'utf8'); writeFileSync(p, rewriteZhCurrentVersion(s2, state.prevReleased, state.pkgVersion)) }
  { const p = join(dir, 'README.en.md'); const s2 = readFileSync(p, 'utf8'); writeFileSync(p, rewriteEnCurrentVersion(s2, state.prevReleased, state.pkgVersion)) }
  { const p = join(dir, 'criteria', 'expected-skips.json'); const d = JSON.parse(readFileSync(p, 'utf8')); d.skips = d.skips.filter((x) => !(String(x.check).includes('C14d') || (String(x.check).includes('C14b') && x.missing === '待发布版本'))); writeFileSync(p, JSON.stringify(d, null, 2)) }
  const st2 = releaseState(dir)
  assert.equal(st2.pending, false, 'P6-1：副本必须已翻成已发布态')
  // ① C15 在已发布态期望 README 当前发布 == package 版本；副本已改 ⇒ 绿
  const r1 = gate(dir)
  const c15 = (r1.payload?.checks ?? []).find((c) => String(c.name).includes('C15'))
  assert.equal(c15?.pass, true, 'P6-1 已发布态：C15 必须绿（自适应）；实际=' + JSON.stringify(c15))
  const c21 = (r1.payload?.checks ?? []).find((c) => String(c.name).includes('C21'))
  assert.equal(c21?.pass, true, 'P6-1 已发布态：C21 必须绿（非待发布期无需登记）；实际=' + JSON.stringify(c21))
  const c14d = (r1.payload?.checks ?? []).find((c) => String(c.name).includes('C14d'))
  assert.ok(!/^SKIP-EXPECTED/.test(String(c14d?.detail || '')), 'P6-1 已发布态：C14d 不得再 SKIP-EXPECTED；实际=' + JSON.stringify(c14d))
  console.log('P6-1 已发布态实测：' + String(c15?.name) + ' / ' + String(c21?.name))
})

test('P6-2 状态词写错（只翻 CHANGELOG 不改 README）⇒ C15 必红（自适应不是改宽到永远绿）', { timeout: 900_000 }, (t) => {
  const dir = localTmp('agent-lines-p6-2-')
  copyTree(dir)
  if (!releaseState(dir).pending) return t.skip('P6-2 前提不成立：本树已是已发布态（本用例演练待发布→已发布 的错翻）；已发布态错翻由 R-C21 反档覆盖')
  for (const [f, from, to] of [['CHANGELOG.md', '，待发布', '，已发布'], ['CHANGELOG.en.md', ', pending release', ', released']]) {
    const p = join(dir, f); const s2 = readFileSync(p, 'utf8'); assert.ok(s2.includes(from), 'P6-2 锚必须命中 ' + f); writeFileSync(p, s2.replace(from, () => to))
  }
  const r = gate(dir)
  const c15 = (r.payload?.checks ?? []).find((c) => String(c.name).includes('C15'))
  assert.equal(c15?.pass, false, 'P6-2：状态词翻已发布而 README 仍写上一版 ⇒ C15 必红；实际=' + JSON.stringify(c15))
  console.log('P6-2 红原文: ' + String(c15?.detail))
})

// ============================================================================
// P7（0.15.3 C22）：README 行/段去重判据的反向——insert 重复必红；删白名单项若真重复必红。
// ============================================================================

test('R-C22-a 人为插入一行重复 blockquote ⇒ C22 必红且点名行号', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-r-c22a-')
  copyTree(dir)
  const p = join(dir, 'README.md')
  const lines = readFileSync(p, 'utf8').split(String.fromCharCode(10))
  const dup = lines.find((l) => /^>\s*\S/.test(l.trim()) && !/\.\d+\.\d+/.test(l))
  assert.ok(dup, 'R-C22-a：必须能找到一行可复制的 blockquote 作为语料')
  writeFileSync(p, lines.join(String.fromCharCode(10)) + String.fromCharCode(10) + dup + String.fromCharCode(10))
  const result = gate(dir)
  const c22 = (result.payload?.checks ?? []).find((c) => String(c.name).includes('C22'))
  assert.equal(c22?.pass, false, 'R-C22-a：重复 blockquote ⇒ C22 必红；实际=' + JSON.stringify(c22))
  assert.match(String(c22?.detail ?? ''), /README\.md:\d+,\d+ 重复 2 次/, 'R-C22-a：必须点名行号与次数；实际=' + JSON.stringify(c22?.detail))
  console.log('R-C22-a 红原文: ' + String(c22?.detail))
})

test('R-C22-b 删白名单项 ⇒ 该行若真的重复则 C22 必红（白名单不是通配）', { timeout: 600_000 }, () => {
  const dir = localTmp('agent-lines-r-c22b-')
  copyTree(dir)
  const wl = join(dir, 'criteria', 'readme-dup-allow.json')
  const doc = JSON.parse(readFileSync(wl, 'utf8'))
  assert.ok(Array.isArray(doc.allow) && doc.allow.length > 0, 'R-C22-b 前提：白名单必须有条目（空表则本反向无从证明）')
  writeFileSync(wl, JSON.stringify({ ...doc, allow: [] }, null, 2))
  const result = gate(dir)
  const c22 = (result.payload?.checks ?? []).find((c) => String(c.name).includes('C22'))
  assert.equal(c22?.pass, false, 'R-C22-b：清空白名单后真实重复必须红；实际=' + JSON.stringify(c22))
  assert.match(String(c22?.detail ?? ''), /重复 \d+ 次/, 'R-C22-b：必须报重复次数；实际=' + JSON.stringify(c22?.detail))
  console.log('R-C22-b 红原文: ' + String(c22?.detail))
})

test('R-C21-b 已发布态反向：把树翻成待发布但不登记豁免 ⇒ C21 必红（发布态不放行）', { timeout: 900_000 }, (t) => {
  const state = releaseState(TREE)
  if (!state.pending) return t.skip('已发布态由 R-C21 反档覆盖（翻词不登记 ⇒ 必红）；本用例只在待发布态建桩')
  const dir = localTmp('agent-lines-r-c21b-')
  copyTree(dir)
  // 制造「已发布态树里又写待发布词、却不登记豁免」的矛盾：中英同翻（保 C20 同态），并清掉豁免登记
  for (const [f, from, to] of [['CHANGELOG.md', '，待发布', '，已发布'], ['CHANGELOG.en.md', ', pending release', ', released']]) {
    const p = join(dir, f); const s2 = readFileSync(p, 'utf8'); assert.ok(s2.includes(from), 'R-C21-b 锚必须命中 ' + f); writeFileSync(p, s2.replace(from, () => to))
  }
  { const p = join(dir, 'README.md'); const s2 = readFileSync(p, 'utf8'); writeFileSync(p, rewriteZhCurrentVersion(s2, state.prevReleased, state.pkgVersion)) }
  { const p = join(dir, 'README.en.md'); const s2 = readFileSync(p, 'utf8'); writeFileSync(p, rewriteEnCurrentVersion(s2, state.prevReleased, state.pkgVersion)) }
  { const p = join(dir, 'criteria', 'expected-skips.json'); const d = JSON.parse(readFileSync(p, 'utf8')); d.skips = d.skips.filter((x) => x.missing !== '待发布版本'); writeFileSync(p, JSON.stringify(d, null, 2)) }
  // 已发布态且无待发布豁免 ⇒ C21 必须绿（正）；再把它翻回待发布词 ⇒ C21 必红（反）
  const green = gate(dir)
  const c21g = (green.payload?.checks ?? []).find((c) => String(c.name).includes('C21'))
  assert.equal(c21g?.pass, true, 'R-C21-b 正：已发布态 + 无豁免 ⇒ C21 绿；实际=' + JSON.stringify(c21g))
  for (const [f, from, to] of [['CHANGELOG.md', '，已发布', '，待发布'], ['CHANGELOG.en.md', ', released', ', pending release']]) {
    const p = join(dir, f); const s2 = readFileSync(p, 'utf8'); writeFileSync(p, s2.replace(from, () => to))
  }
  const red = gate(dir)
  const c21r = (red.payload?.checks ?? []).find((c) => String(c.name).includes('C21'))
  assert.equal(c21r?.pass, false, 'R-C21-b 反：翻回待发布却不登记 ⇒ C21 必红；实际=' + JSON.stringify(c21r))
  assert.match(String(c21r?.detail ?? ''), /未登记: .*C14d/, 'R-C21-b 反：必须点名缺 C14d 登记；实际=' + JSON.stringify(c21r?.detail))
  console.log('R-C21-b 红原文: ' + String(c21r?.detail))
})
