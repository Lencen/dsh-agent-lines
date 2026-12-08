import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'  // 0.15.3：锁路径默认值须与 scripts/check-empty-state.mjs 同源（tmpdir()）
import { spawnSync } from 'node:child_process'

// ============================================================================
// C2（P3-C / 维7 等待谓词、维6 取样入口）判据：
//   F1 数据端点慢但仍在预算内 -> 必须绿，且证明「真的等过」（polls>=1）；输出必带 polls/avgRoundMs/cdpEstMs（⑪）
//     N 实测注（Lead 2026-12-01 polls 新口径）：--inject=slow-data 全量注入时被延迟端点 N=10
//     （qa 19:19 实测 calls=10；每轮真实成本 = pollMs 500ms + CDP 往返，负载吃的是 CDP 往返不是预算本身）
//   F2 超预算 -> 必须红，且红在时序不红在内容（fail-closed：未就绪页面不判内容）；⑥：超支必须显式 BUDGET_OVERRUN ratio
//   F3 无注入 -> 与现状等价：counts 三条并列断言（judged 对基线件 / PASS 行 = judged+preinstall+selftest / 无 FAIL）
//
// 注入只延迟**数据端点**（/api/live 等），静态资源照常 —— 全局延迟会让整页一起变慢，测不到就绪等待。
//
// 反向开关内置在本文件（同 test/send-delivery.test.js 形态）：
//   DSH_EMPTY_STATE_READINESS_REVERSE=1 node --test test/empty-state-readiness.test.js  # waitForExpr 退回单次采样
//   DSH_EMPTY_STATE_READINESS_REVERSE=2 …  # 删掉取样前就绪闸门（不等待）
//   DSH_EMPTY_STATE_READINESS_REVERSE=3 …  # 超预算静默放过（不记时序、不跳过内容）
// 每模式：副本落外置盘 /media/xiaoqi/数据/tmp-work，断言锚点唯一命中=1，打印 [meta] mode=<n> ｜ copy=…；
// 未知模式直接 assert 失败（fail-closed，不静默跳过）。
// ============================================================================

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const EXT_BASE = process.env.DSH_REVERSE_BASE || '/media/xiaoqi/数据/tmp-work'
const reverseMode = process.env.DSH_EMPTY_STATE_READINESS_REVERSE || ''

// 0.15.3：chrome 锁路径与 scripts/check-empty-state.mjs 同源——同一 env 名、同一默认表达式。
// 动机：并发跑者撞同一把全局锁会互相 EEXIST；单跑者窗口期可用独立锁路径隔离（env 覆写，默认不变）。
const CHROME_LOCK_FILE = process.env.DSH_EMPTY_STATE_CHROME_LOCK !== undefined && String(process.env.DSH_EMPTY_STATE_CHROME_LOCK).trim() !== ''
  ? String(process.env.DSH_EMPTY_STATE_CHROME_LOCK).trim()
  : join(tmpdir(), 'dsh-empty-state-chrome.lock')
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
    name: 'R-l3-1 waitForExpr 退回单次采样（不再轮询）',
    expect: 'F3 时序未就绪（polls 停留在 0）',
    file: 'scripts/check-empty-state.mjs',
    from: [
      '  let round = 0',
      '  while (Date.now() - started <= budgetMs) {',
    ].join('\n'),
    to: [
      '  let round = 0',
      '  // 反向 R-l3-1：轮询被退回成「只采一次」，慢数据必红',
      '  while (false) {',
    ].join('\n'),
  },
  2: {
    name: 'R-l3-2 删掉取样前就绪闸门（完全不等待数据）',
    expect: 'F2-a 慢数据未等待（预算内就绪断言失守）',
    file: 'scripts/check-empty-state.mjs',
    from: [
      "      if (injectArg === 'slow-data') {",
      '        // 闸门判的是「数据端点请求都回来了」，不是「页面上没有未接入」——后者在 member/workitem 页永远为真（合法空态文案）。',
    ].join('\n'),
    to: [
      '      if (false) {',
      '        // 反向 R-l3-2：取样前就绪闸门被人为删除',
    ].join('\n'),
  },
  4: {"name":"R-l3-4 COLLECT 稳定谓词退回「非空即返回」","expect":"F4 取样不稳定必须红（FAIL COLLECT 未稳定）","file":"scripts/check-empty-state.mjs","from":"      // F4（维6）：COLLECT 必须「非空**且稳定**」才返回 —— 连续两次取样序列化相等。\n      // 旧实现「非空即返回」会把半截节点交给内容判据（37 个节点按 37 个跑），缺块不可见。\n      // 不稳定时继续等到稳定预算用完；仍不稳定 -> 返回 unstable 标记，由页循环记红（不得返回半截 nodes）。\n      let nodes = JSON.parse(String(await evaluate(COLLECT)))\n      let prevSig = JSON.stringify(nodes)\n      const rendersSeen = [nodes.length]\n      const st0 = Date.now()\n      const STABLE_BUDGET_MS = 4000\n      while (Date.now() - st0 <= STABLE_BUDGET_MS) {\n        if (nodes.length > 0 && JSON.stringify(nodes) === prevSig && rendersSeen.length > 1) break\n        await sleep(250)\n        nodes = JSON.parse(String(await evaluate(COLLECT)))\n        prevSig = JSON.stringify(nodes)\n        rendersSeen.push(nodes.length)\n      }\n      const stable = nodes.length > 0 && rendersSeen.length > 1 && rendersSeen[rendersSeen.length - 1] === rendersSeen[rendersSeen.length - 2]\n      if (stable) return { nodes: nodes, at05: at05, at20: at20, frames: frames, elapsedMs: Date.now() - t0, renders: rendersSeen.length }\n      if (nodes.length > 0) return { nodes: [], unstable: true, nodesSeen: rendersSeen, elapsedMs: Date.now() - t0 }","to":"      // 反向 R-l3-4：稳定谓词被退回「非空即返回」（半截节点直接交给内容判据）\n      const nodes = JSON.parse(String(await evaluate(COLLECT)))\n      if (nodes.length > 0) return { nodes: nodes, at05: at05, at20: at20, frames: frames, elapsedMs: Date.now() - t0 }"},
  3: {
    name: 'R-l3-3 超预算静默放过（不记时序、不跳过内容）',
    expect: 'F2-b 未就绪被静默放过（时序红应出现而未出现）',
    file: 'scripts/check-empty-state.mjs',
    from: [
      '          const frames = []',
      '          for (let fi = 0; fi < 2; fi++) {',
      "            try { frames.push(Number(await evaluate(\"document.querySelectorAll('.bd-unavailable').length\"))) } catch { frames.push(-1) }",
      '            if (fi === 0) await sleep(250)',
      '          }',
      "          if (!timingSkipped.includes(path)) readinessTimeout.push('COLLECT ' + path + ' 数据未在 ' + READY_BUDGET_MS + 'ms 预算内就绪（就绪闸门；renders=' + frames.length + ' nodes=' + frames.join('/') + '）')",
      '          if (!timingSkipped.includes(path)) timingSkipped.push(path)',
      '          continue',
    ].join('\n'),
    to: '          // 反向 R-l3-3：超预算被静默放过（既不记时序，也不跳过内容判据）',
  },
  5: {
    name: 'R-⑥ BUDGET_OVERRUN 行输出被删（超支不再可见）',
    expect: 'F8 超支行断言失守（rc 仍 1 但 BUDGET_OVERRUN 行消失）',
    file: 'scripts/check-empty-state.mjs',
    from: "  console.log('EMPTY_STATE_BUDGET_OVERRUN: n=' + budgetOverrun.length + stateTag + (budgetOverrun.length ? '  ' + budgetOverrun.map((o) => o.where + ' waited=' + o.waitedMs + 'ms budget=' + o.budgetMs + 'ms ratio=' + o.ratio + '（UNRELIABLE，不得计 PASS）').join(' ｜ ') : '（无超支轮）'))",
    to: "  console.log('（反向 R-⑥：BUDGET_OVERRUN 行输出已删）')",
  },
  6: {
    name: 'R-⑩ env 读取退回硬编码（「读了变量没进判定」的形态）',
    expect: 'F9 stableBudgetMs=1000 断言失守（日志行为不再跟 env）',
    file: 'scripts/check-empty-state.mjs',
    from: "const STABLE_BUDGET_MS = Number(process.env.DSH_EMPTY_STATE_STABLE_BUDGET_MS || 4000)",
    to: "const STABLE_BUDGET_MS = 4000",
  },
  7: {
    name: 'R-⑪ 绿轮三字段被删（avgRoundMs/cdpEstMs 不再输出）',
    expect: 'F1/F3 三字段断言失守（绿轮不可解释复现）',
    file: 'scripts/check-empty-state.mjs',
    from: "' avgRoundMs=' + readyAvg + ' cdpEstMs=' + readyCdp + ' maxPolls='",
    to: "' avgRoundMs=DELETED cdpEstMs=DELETED maxPolls='",
  },
  8: {
    name: 'R-⑬ FAIL_COMPOSITION 单列行被删（分子分母对账不可见）',
    expect: 'F4/F9 的 FAIL_COMPOSITION match 断言失守',
    file: 'scripts/check-empty-state.mjs',
    from: "  console.log('FAIL_COMPOSITION: collect=' + collectFailures.length + ' selftest=' + selftestFailures.length + ' content=' + anyContent + '（⑬：collect/selftest 只进分子不进分母，单列可见）')",
    to: "  console.log('（反向 R-⑬：FAIL_COMPOSITION 行已删）')",
  },
  9: {
    name: 'R-① 跳页独立信号 PAGES_SKIPPED 行被删（静默丢判复现）',
    expect: 'F4/F9 的 PAGES_SKIPPED 断言失守',
    file: 'scripts/check-empty-state.mjs',
    from: "  if (unstableSkipped.length > 0) console.log('EMPTY_STATE_PAGES_SKIPPED: n=' + unstableSkipped.length + stateTag + ' pages=' + unstableSkipped.join(',') + ' 因=unstable（⑩③：跳页独立信号，并入 RED_JUDGED_DROP 观测）')",
    to: "  console.log('（反向 R-①：PAGES_SKIPPED 行已删）')",
  },
  10: {
    name: 'R-② docs 总结行退回裸 PASS（SKIP 后静默复现）',
    expect: 'F11 的 PASS_WITH_SKIPS 断言失守',
    file: 'scripts/check-docs-consistency.mjs',
    from: "    const summary = failures.length > 0 ? 'DOCS_CONSISTENCY: FAIL (' + failures.length + '/' + checks.length + ')'\n    : unverifiedCount > 0 ? 'DOCS_CONSISTENCY: UNVERIFIED (' + checks.length + ' checks, ' + unverifiedCount + ' unverified)'\n    : skippedCount > 0 ? 'DOCS_CONSISTENCY: PASS_WITH_SKIPS (' + checks.length + ' checks, ' + skippedCount + ' skipped)'\n      : 'DOCS_CONSISTENCY: PASS (' + checks.length + ' checks)'\n  console.log(summary)\n  // 反向 R-② 锚（P1 迁移：skippedCount 已前置至 json 段前）",
    to: "  console.log(failures.length === 0 ? 'DOCS_CONSISTENCY: PASS (' + checks.length + ' checks)' : 'DOCS_CONSISTENCY: FAIL (' + failures.length + '/' + checks.length + ')')",
  },
  11: {
    name: 'R-④ CAUSE 链首 skipped 分支被删（归因脱节复现）',
    expect: 'F4/F9 的 CAUSE=skipped 断言失守',
    file: 'scripts/check-empty-state.mjs',
    from: "  const cause0 = collectFailures.length > 0 ? 'skipped'\n    : readinessTimeout.length > 0 ? 'timing'",
    to: "  const cause0 = readinessTimeout.length > 0 ? 'timing'",
  },
  12: {
    name: 'R-⑤ FAIL_DETAIL 无条件打印被删（failures 有项无明细复现）',
    expect: 'F4/F9 的 FAIL_DETAIL 断言失守',
    file: 'scripts/check-empty-state.mjs',
    from: "  if (contentFailures.length + collectFailures.length + selftestFailures.length > 0) {\n    console.log('EMPTY_STATE_FAIL_DETAIL: content=' + JSON.stringify(contentFailures) + ' collect=' + JSON.stringify(collectFailures) + ' selftest=' + JSON.stringify(selftestFailures))\n  }",
    to: "  // （反向 R-⑤：FAIL_DETAIL 无条件打印已删）",
  },
  13: {
    name: 'R-①b 汇总行基线标注被去（judged=/114 对照不可见）',
    expect: 'F4/F9 的 judged 标注断言独自红（逐断言验证，Lead 21:41 要求②）',
    file: 'scripts/check-empty-state.mjs',
    from: "  console.log('EMPTY_STATE: ' + summaryLabel + '  judged=' + checks + '/' + BASELINE_JUDGED + '  preinstall=' + preinstallCount + '  skipped=' + skips.length + '  total=' + (checks + preinstallCount + skips.length))",
    to: "  console.log('EMPTY_STATE: ' + summaryLabel + '  judged=' + checks + '  preinstall=' + preinstallCount + '  skipped=' + skips.length + '  total=' + (checks + preinstallCount + skips.length))",
  },
  14: {
    name: 'R-①c 被判页清单行被删（pages<5 比对无输入）',
    expect: 'F4 的 pages<5 断言独自红（cj=null 路径）',
    file: 'scripts/check-empty-state.mjs',
    from: "  console.log('EMPTY_STATE_CONTENT_JUDGED_PAGES: pages=' + contentJudgedPages.length + '  ' + (contentJudgedPages.length ? contentJudgedPages.join(' ｜ ') : '（none）'))",
    to: "  console.log('（反向 R-①：CONTENT_JUDGED_PAGES 行已删）')",
  },
  15: {
    name: 'R-②b C14b SKIP 场景行被删（场景存在性断言无输入）',
    expect: 'F11 的 SKIP C14b 存在性断言独自红',
    file: 'scripts/check-docs-consistency.mjs',
    from: "    checks.push({ name: c14bName, pass: true, detail: (expectedSkip\n      ? 'SKIP-EXPECTED (缺对象:' + missingObject + '; 白名单 criteria/expected-skips.json 登记)'\n      : 'UNVERIFIED (缺对象:' + missingObject + '; 未登记白名单)') })\n    noteSkip(c14bName, '缺对象:' + missingObject + (expectedSkip ? '（预期跳过·白名单登记）' : '（意外跳过⇒UNVERIFIED rc=2）'))",
    to: "    // （反向 R-②：C14b SKIP 场景已删）",
  },
  16: {
    name: 'R-⑫ --json 的 failures 键被删（取证接口退化复现）',
    expect: 'F12 的 failures 键存在性断言独自红',
    file: 'scripts/check-empty-state.mjs',
    from: "  if (jsonOut) console.log(JSON.stringify({ checks, failures: [...contentFailures, ...collectFailures, ...selftestFailures], contentFailures, collectFailures, selftestFailures, budgetOverrun, unstableSkipped, skips, unverified: unverifiedSkips.length, readinessTimeout,",
    to: "  if (jsonOut) console.log(JSON.stringify({ checks, contentFailures,",
  },
  17: {
    name: 'R-⑦ 空集显式信号块被删（回退误导性红/裸 PASS）',
    expect: 'F13 的 RED UNKNOWN_ONLY 断言独自红',
    file: 'scripts/check-empty-state.mjs',
    from: "  if (checks === 0) {\n    if (only.length > 0) {\n      console.log('FAIL RED UNKNOWN_ONLY=' + onlyRaw + '（⑦：--only 未命中任何已知判据项，checks=0）')\n    } else {\n      console.log('FAIL RED EMPTY_SET (0 checks)（⑦：空集假绿——0 条判据不得当全部通过）')\n    }\n    anyContent = 1\n    contentFailures.push('RED_EMPTY_SET checks=0' + (only.length > 0 ? ' UNKNOWN_ONLY=' + onlyRaw : ''))\n  }",
    to: "  // （反向 R-⑦：空集显式信号块已删）",
  },
  18: {
    name: 'R-③ 双结论对账块被删（SKIP+PASS 同名并存复现）',
    expect: 'F14 的 RED DOUBLE_VERDICT 断言独自红',
    file: 'scripts/check-docs-consistency.mjs',
    from: "  // ③ RED_DOUBLE_VERDICT：同一 check 名既 SKIP 又 PASS = 结论自相矛盾，直接红（按名对账，不看总数）。\n  // SKIP 本身的 checks 项（detail=SKIP (-EXPECTED)/UNVERIFIED (...)）是「跳过」不是「通过」，排除后再对账——否则正常 SKIP 被误伤。\n  for (const c of checks) {\n    if (c.pass && !/^(?:SKIP(?:-EXPECTED)?|UNVERIFIED) \\(/.test(c.detail || '') && skipNames.has(c.name)) {\n      console.log('FAIL RED DOUBLE_VERDICT ' + c.name + '（③：同一 check 名既 SKIP 又 PASS）')\n      failures.push('DOUBLE_VERDICT ' + c.name)\n    }\n  }",
    to: "  // （反向 R-③：双结论对账块已删）",
  },
  20: {
    name: 'R-⑨ 锁 liveness cmdline 校验被删（pid 复用白等超时复现）',
    expect: 'F15 的 CDP_LOCK_TIMEOUT 禁止断言独自红',
    file: 'scripts/check-empty-state.mjs',
    from: "          if (holderCmd && !holderCmd.includes('check-empty-state')) alive = false",
    to: "          // （反向 R-⑨：cmdline liveness 校验已删）",
  },
  21: {
    name: 'R-P4-21 锁三支 stale 清理支被删（死 pid/NaN 白等复现）',
    expect: 'F16 的 stale 快清断言独自红（白等超时形态）',
    file: 'scripts/check-empty-state.mjs',
    from: "      if (h.verdict === 'stale') {",
    to: "      if (false) { // 反向 R-P4-21：stale 清理支已删（死 pid 白等复现）",
  },
  22: {
    name: 'R-P5-22 锁路预算并回总预算（解耦退步）',
    expect: 'F17-a 时序断言独自红（锁窗膨胀到总预算）',
    file: 'scripts/check-empty-state.mjs',
    from: "const releaseLock = await acquireLock(BUDGETS.lockMs)  // P5：锁路预算（F17-a 时序红锚把守）",
    to: "const releaseLock = await acquireLock(WAIT_TIMEOUT)  // 反向 R-P5-22：两路预算并回一个数",
  },
  23: {
    name: 'R-P5-23 端口路预算并回总预算（解耦退步）',
    expect: 'F17-b 静态源断言独自红',
    file: 'scripts/check-empty-state.mjs',
    from: "  while (Date.now() - started < BUDGETS.portMs) {  // P5：端口路预算（F17-b 静态红锚把守）",
    to: "  while (Date.now() - started < WAIT_TIMEOUT) {  // 反向 R-P5-23：两路预算并回一个数",
  },
  24: {
    name: 'R-P6-24 空表比率兜回 0（0.00 装数复现）',
    expect: 'F18 的未采集断言独自红',
    file: 'web/vendor/board2-gap.js',
    from: "    var ratio = N > 0 ? M / N : null",
    to: "    var ratio = N > 0 ? M / N : 0  // 反向 R-P6-24：空表比率兜回 0 装数",
  },
}

function localTmp(prefix) {
  const base = process.env.DSH_TEST_TMP_LOCAL || '/home/xiaoqi/.cache/dsh-test-tmp'
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, prefix))
  tmpDirs.push(dir)
  return dir
}

/** 正向：本树 + 本树脚本。反向：整树复制到外置盘副本、打唯一变异、子进程跑副本里的脚本。 */
function prepareTree() {
  if (reverseMode === '') return { root: ROOT, script: join(ROOT, 'scripts', 'check-empty-state.mjs'), reverse: null }
  const mutation = REVERSE_MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_EMPTY_STATE_READINESS_REVERSE=' + reverseMode + '（支持 1-12）')
  assertExternalDiskMounted(EXT_BASE)
  // 卫生（lead 12:33 缺口③）：上次被 kill 留下的同前缀副本 >1h 就清掉，避免 /media 上累积。
  try {
    for (const name of readdirSync(EXT_BASE)) {
      if (!name.startsWith('agent-lines-c2-reverse-')) continue
      const stale = join(EXT_BASE, name)
      if (Date.now() - statSync(stale).mtimeMs > 3600000) rmSync(stale, { recursive: true, force: true })
    }
  } catch { /* 目录不存在或并发删除：不阻断判据 */ }
  mkdirSync(EXT_BASE, { recursive: true })
  const dir = mkdtempSync(join(EXT_BASE, 'agent-lines-c2-reverse-'))
  tmpDirs.push(dir)
  cpSync(ROOT, dir, {
    recursive: true,
    filter: (src) => !/[/\\\\](node_modules|\.git)([/\\\\]|$)/.test(src),
  })
  const file = join(dir, mutation.file)
  const source = readFileSync(file, 'utf8')
  const hits = source.split(mutation.from).length - 1
  assert.equal(hits, 1, '反向变异点（' + mutation.name + '）必须唯一命中，实际 anchor-hit=' + hits)
  writeFileSync(file, source.replace(mutation.from, () => mutation.to))
  console.log('[meta] mode=' + reverseMode + ' ｜ ' + mutation.name + ' ｜ copy=' + file + ' ｜ anchor-hit=1')
  return { root: dir, script: join(dir, 'scripts', 'check-empty-state.mjs'), reverse: mutation }
}

const { root: TREE_ROOT, script: SCRIPT, reverse: REVERSE } = prepareTree()
const BASELINE = JSON.parse(readFileSync(join(HERE, 'fixtures', 'empty-state-check-baseline.json'), 'utf8'))

test.after(() => {
  for (const dir of tmpDirs) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } }
})

function runCheck(args, env = {}) {
  const childEnv = { ...process.env }
  // node:test 的子进程里带着 NODE_TEST_CONTEXT 会让子测试静默跳过（rc=0 假绿），必须删掉
  delete childEnv.NODE_TEST_CONTEXT
  delete childEnv.DSH_EMPTY_STATE_READINESS_REVERSE
  childEnv.DSH_PLUGIN_HARNESS_TMP = localTmp('agent-lines-c2-child-')
  // Lead 12:42 锁协议：并行跑时允许等更久，别自己撞自己的 chrome 锁（默认 90s，这里抬到 180s）。
  childEnv.DSH_EMPTY_STATE_CDP_LOCK_MS = '180000'
  const child = spawnSync(process.execPath, [SCRIPT, '--repo', TREE_ROOT, ...args], {
    cwd: TREE_ROOT,
    encoding: 'utf8',
    timeout: 300_000,
    env: Object.assign(childEnv, env),
  })
  const output = String(child.stdout || '') + String(child.stderr || '')
  // S11：被信号杀（child.status === null）不得当成「红」，也不得当成绿 —— 显式判不可判。
  if (child.status === null) {
    throw new Error('[不可判] 子进程被信号 ' + (child.signal || 'null') + ' 终止（timeout=300000ms），本轮结论不可用（不是红也不是绿）：' + output.slice(-800))
  }
  return { status: child.status, output, reverse: REVERSE }
}

function parseCounts(output) {
  const m = /EMPTY_STATE_COUNTS: judged=(\d+) preinstall=(\d+) skipped=(\d+) selftest=(\d+)/.exec(output)
  assert.ok(m, '输出里必须有 EMPTY_STATE_COUNTS 分项行（判据要能并列断言，不能靠前缀人肉区分）\n' + output.slice(-1500))
  return { judged: Number(m[1]), preinstall: Number(m[2]), skipped: Number(m[3]), selftest: Number(m[4]) }
}

const passLineCount = (output) => output.split('\n').filter((line) => line.startsWith('PASS ')).length
const failLineCount = (output) => output.split('\n').filter((line) => line.startsWith('FAIL ')).length
// Lead 0.15.1 ②：内容 FAIL 与时序 FAIL-TIMING 分开数（'FAIL-TIMING ' 不以 'FAIL ' 开头，天然不混入内容计数）
const failTimingLineCount = (output) => output.split('\n').filter((line) => line.startsWith('FAIL-TIMING ')).length
const contentFailLines = (output) => output.split('\n').filter((line) => line.startsWith('FAIL '))
// 结构化页清单：被判页 / 时序跳过页（0.15.1 ② 新增；断言按页域取数，不再数全轮 FAIL 行）
function parsePageLines(output) {
  const jm = /EMPTY_STATE_CONTENT_JUDGED_PAGES: pages=(\d+)(?:\s+([^\n]*))?/.exec(output)
  const sm = /EMPTY_STATE_TIMING_SKIPPED_PAGES: pages=(\d+)(?:\s+([^\n]*))?/.exec(output)
  assert.ok(jm, '输出里必须有 EMPTY_STATE_CONTENT_JUDGED_PAGES 结构行\n' + output.slice(-1200))
  return { judged: Number(jm[1]), judgedViews: jm[2] || '', skipped: sm ? Number(sm[1]) : 0, skippedViews: sm ? (sm[2] || '') : '' }
}

test('F1 数据端点慢（2s）但仍在预算内 -> 必须绿，且证明真的等过（polls>=1）', { timeout: 300_000 }, () => {
  const { status, output } = runCheck(['--inject=slow-data', '--delay-ms=2000'])
  assert.equal(status, 0, '慢但在预算内必须绿（慢 != 错）\n' + output.slice(-2000))
  assert.match(output, /INFO inject=slow-data delay-ms=2000/, '必须打印注入参数（否则不知道这轮跑的是什么夹具）')
  const counts = parseCounts(output)
  assert.equal(counts.judged, BASELINE.judged, '注入慢数据不得让判据条数变化（少判=假绿）')
  assert.equal(failLineCount(output), 0, '绿轮不得出现任何 FAIL 行')
  // ⑪：绿轮三字段 polls/avgRoundMs/cdpEstMs 必须存在（删任一即红，mode 7）
  const wait = /EMPTY_STATE_READY_WAIT: calls=(\d+) polls=(\d+) maxWaitMs=(\d+) avgRoundMs=(\d+) cdpEstMs=(\d+) maxPolls=(\d+)/.exec(output)
  assert.ok(wait, '输出里必须有 EMPTY_STATE_READY_WAIT 且带 polls/avgRoundMs/cdpEstMs/maxPolls 六字段（⑪ 绿轮可解释）\n' + output.slice(-1200))
  assert.ok(Number(wait[2]) >= 1, 'polls>=1 才证明这次真的等过；polls=0 说明注入没生效或等待被别处吸收（waited=0 只代表没有超时项）')
  assert.ok(Number(wait[3]) > 0, 'maxWaitMs>0：慢数据注入下必须真的等过（waited 全 0 = 注入被吸收）')
  assert.ok(Number(wait[6]) >= 1, 'maxPolls=ceil(budget/pollMs) 必须 >=1（F2 polls 新口径上限显式输出）')
  assert.match(output, /EMPTY_STATE_READINESS: waited=0/, '预算内不得出现时序未就绪')
  assert.match(output, /EMPTY_STATE_READINESS_CAUSE=none/, '绿轮的归因必须是 none')
})

test('F2 超预算 -> 必须红，且红在时序不红在内容（内容 FAIL 行=0）', { timeout: 300_000 }, () => {
  // lead 12:57 护栏④②：不许「5/5 全跳过还自称红得对」。--slow-only 只延迟 tasks 页依赖的端点，
  // 造出「部分页超时 + 部分页就绪照判」：超时页跳过、就绪页必须照判（同一轮要有真判过的证据）。
  const { status, output } = runCheck(['--inject=slow-data', '--delay-ms=5000', '--slow-only=/api/team-metrics'], { DSH_EMPTY_STATE_READY_BUDGET_MS: '1200' })
  assert.equal(status, 1, '超预算必须红（静默放过 = 把「没等到」藏起来）\n' + output.slice(-2000))
  assert.match(output, /EMPTY_STATE_READINESS_CAUSE=timing/, '超预算的归因必须是 timing')
  // Lead 0.15.1 ②：断言从「全轮 FAIL 行=0」改为「被判页范围内内容 FAIL=0」——时序页的失败行显式 FAIL-TIMING，
  // 不与内容 FAIL 同串计数（负载一上来「慢」混进内容计数，就是 b 日志 not ok 80 那种假红）。
  const pg = parsePageLines(output)
  assert.ok(pg.judged > 0, '必须有页面真的被判过（CONTENT_JUDGED_PAGES>0），否则「跳过」就是遮羞布')
  const cFails = contentFailLines(output)
  assert.equal(cFails.length, 0, '被判页范围内内容 FAIL 必须为 0（此刻出现 FAIL 行 = 把「慢」读成内容违约）：\n' + cFails.join('\n'))
  assert.equal(failTimingLineCount(output), pg.skipped, '跳过页数必须与 FAIL-TIMING 行数一致（一页一行、显式留痕）：FAIL-TIMING=' + failTimingLineCount(output) + ' TIMING_SKIPPED_PAGES=' + pg.skipped + '\n' + output.slice(-600))
  const skipped = output.match(/EMPTY_STATE_TIMING_SKIPPED: pages=(\d+)/)
  assert.ok(skipped, '超预算必须显式写出跳过页数（EMPTY_STATE_TIMING_SKIPPED: pages=n）')
  const skippedPages = Number(skipped[1])
  assert.ok(skippedPages >= 1 && skippedPages < 5, '跳过页数必须在 1..4：全部跳过 = 内容一条没判，不许自称红得对（pages=' + skippedPages + '）')
  // 护栏④②结构断言：有页被跳过时，同一轮必须有页真的被内容判据判过（judged 与跳过页数不能是同一批）
  const counts = parseCounts(output)
  assert.ok(counts.judged > 0, '必须有页面真的被判过（judged>0），否则「跳过」就是遮羞布')
  assert.match(output, /EMPTY_STATE: FAIL-TIMING/, '汇总行必须能与内容 FAIL 区分（FAIL-TIMING）')
  // ⑥：本场景 delay=5000 budget=1200 ⇒ 单轮 waited≈5s 超支 ratio≈4x —— 必须显式 BUDGET_OVERRUN 行（带 ratio 与 polls/maxWaitMs）
  const bo = /EMPTY_STATE_BUDGET_OVERRUN: n=(\d+) polls=(\d+) maxWaitMs=(\d+)/.exec(output)
  assert.ok(bo, '超支必须显式输出 EMPTY_STATE_BUDGET_OVERRUN 行（⑥，带 polls/maxWaitMs 区分 8/30 轮态）\n' + output.slice(-900))
  assert.ok(Number(bo[1]) >= 1, 'BUDGET_OVERRUN n>=1（本场景必有超支轮）')
  // ratio 只从 BO 行内取（页面 data-gap-ratio 的 ratio=0.88 等不得误抓——第一次跑抓到了缺口率）
  const boLine = output.split('\n').find((l) => l.startsWith('EMPTY_STATE_BUDGET_OVERRUN')) || ''
  const ratio = /ratio=(\d+\.\d+)/.exec(boLine)
  assert.ok(ratio && Number(ratio[1]) > 1.0, 'ratio=waited/budget 必须 >1.0（实际 ' + (ratio ? ratio[1] : '缺失') + '；qa 形态 2.7 不得再被吞）')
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
  // ⑪：绿轮三字段（F3 无注入也必须可解释——删 avgRoundMs/cdpEstMs 任一即红，mode 7）
  assert.match(output, /EMPTY_STATE_READY_WAIT: .*avgRoundMs=\d+ cdpEstMs=\d+ maxPolls=\d+/, '绿轮必须输出 polls/avgRoundMs/cdpEstMs/maxPolls（⑪ 绿轮不可解释=今天七版根因的根源）')
  assert.match(output, /EMPTY_STATE_STABLE: stableBudgetMs=\d+ loadavg=/, '⑩：稳定预算与 loadavg 必须同记录（绿轮可解释）')
  // 反遮蔽（lead 12:42 护栏④b）：跳过只能发生在真超时；绿轮若出现 TIMING_SKIPPED 就说明闸门在乱跳过。
  assert.doesNotMatch(output, /EMPTY_STATE_TIMING_SKIPPED/, '绿轮不得出现 TIMING_SKIPPED（否则「未就绪跳过」成了常开遮羞布）')
})
test('F4 取样不稳定 -> 必须红（不得把半截节点交给内容判据），且 red 因写明 renders/nodes', { timeout: 300_000 }, () => {
  // ⑩：STABLE_BUDGET env 可配（默认 4000 保留）——本测试用小预算加速重试轮（每页 3 attempt）
  const { status, output } = runCheck(['--inject=unstable-collect'], { DSH_EMPTY_STATE_STABLE_BUDGET_MS: '1000' })
  assert.equal(status, 1, '不稳定必须红（非空即返回 = 假绿）\n' + output.slice(-2000))
  // ① RED_JUDGED_DROP 三断言（修法 2：置于内容断言之前——少判无信号比一切内容断言优先）
  assert.match(output, /judged=\d+\/119/, '① 汇总行 judged 必须带基线对照标注（92/114 形态；反向 mode9 不删此行）')
  const cj = /EMPTY_STATE_CONTENT_JUDGED_PAGES: pages=(\d+)/.exec(output)
  assert.ok(cj && Number(cj[1]) < 5, '① 页数比对：unstable 轮被判页必 <5（期望页数 5）')
  assert.match(output, /EMPTY_STATE_PAGES_SKIPPED: n=\d+/, '① 跳页必打独立信号（修法 4；反向 mode9 删行后此断言红）')
  assert.match(output, /FAIL COLLECT .* 未稳定（renders=\d+, nodes=[\d\/]+）/, '判定行必须写清 renders 与 nodes 序列，不能只说「未稳定」（⑩ 窗修复后 renders 可为多帧）')
  const collectFails = (output.match(/^FAIL COLLECT .* 未稳定/gm) || []).length
  assert.equal(collectFails, 5, '5 个页面都必须报「未稳定」，不能只报一次就放过')
  // ⑩②：重试日志必须可见（单次抖动不该等于这一页不存在——3 attempt 内重导航）
  const retries = (output.match(/INFO COLLECT .* unstable 重试 attempt=\d+\/3/gm) || []).length
  assert.ok(retries >= 1, 'unstable 必须先重试再判死（INFO attempt 日志 >=1；反向 mode 6 删重试后此断言红）')
  // ⑩③：跳页独立信号 PAGES_SKIPPED（带 polls/maxWaitMs 区分 8/30 轮态）；unstable-collect 的翻转有概然性——
  // 重试 3 次内某次恰好两帧相同则该页稳定照判（⑩②正是这个价值），故 collect 页数不硬断言 5，但必须与 PAGES_SKIPPED 对账
  const collectFails2 = (output.match(/^FAIL COLLECT .* 未稳定/gm) || []).length
  assert.ok(collectFails2 >= 1, 'unstable-collect 下至少 1 页 collect 红')
  const ps = /EMPTY_STATE_PAGES_SKIPPED: n=(\d+) polls=\d+ maxWaitMs=\d+ pages=/.exec(output)
  assert.ok(ps, '跳页必须显式 PAGES_SKIPPED 行（带 polls/maxWaitMs 区分 8/30 轮态）')
  assert.equal(Number(ps[1]), collectFails2, 'PAGES_SKIPPED n 必须与 collect 红页数对账（' + ps[1] + ' vs ' + collectFails2 + '）')
  // ⑬：分子分母拆域——汇总行分子（content 域）不得大于分母 checks（qa 实测 7/4 形态必须消失；反向 mode 8 回退后复现即红）
  assert.match(output, /FAIL_COMPOSITION: collect=\d+ selftest=\d+ content=\d+/, 'FAIL_COMPOSITION 必须把 collect 单列（⑬）')
  const mm = /EMPTY_STATE: FAIL \(content (\d+)\/(\d+)\)/.exec(output)
  if (mm) assert.ok(Number(mm[1]) <= Number(mm[2]), '⑬：分子（content 域）不得大于分母 checks（旧混域形态 qa 的 7/4 必须消失）：' + mm[0])
  assert.doesNotMatch(output, /EMPTY_STATE: FAIL \(\d+\/\d+\)/, '裸 n/m 旧汇总形态必须消失（⑬：分子分母不同域，必须带域标签）')
  const counts = parseCounts(output)
  assert.doesNotMatch(output, /EMPTY_STATE_READINESS_CAUSE=timing/, '不稳定是取样问题，不是时序未就绪（CAUSE 不得写 timing 蒙过去）')
  // ④ CAUSE_GAP：整页未稳定必须优先归因 skipped（反向 mode11 删链首分支后此断言红）
  assert.match(output, /EMPTY_STATE_READINESS_CAUSE=skipped/, '④ CAUSE 必须优先归因 skipped（5 页全跳不得归 content/words）')
  // ⑤ RED_FAIL_WITHOUT_DETAIL：失败轮必须无条件输出三域明细（反向 mode12 删行后此断言红）
  assert.match(output, /EMPTY_STATE_FAIL_DETAIL: content=\[.*collect=\[/, '⑤ 失败时必须无条件打印三域明细（不依赖 --json、不被截断吞）')
  assert.doesNotMatch(output, /EMPTY_STATE: PASS/, '不稳定轮不得出现 PASS 汇总行')
})

test('F5 部分渲染（删 3 个块容器）-> 内容判据必须咬住（按 C2-d 分母报缺块）', { timeout: 300_000 }, () => {
  const { status, output } = runCheck(['--inject=drop-blocks', '--drop-n=3'])
  assert.equal(status, 1, '少 3 个块必须红（nodes.length>0 不等于采全）\n' + output.slice(-2000))
  assert.match(output, /FAIL E3\.0 .* 块容器 data-block 全覆盖.*缺属性=\[/, '必须按块清单报「缺属性」，不能只看节点数>0')
  assert.match(output, /FAIL E3\.3 .* 块数与实际渲染一致/, '块数与渲染一致性必须咬住')
  const counts = parseCounts(output)
  assert.equal(counts.judged, BASELINE.judged, '夹具删节点不该让判据条数变化（少判=假绿）')
  assert.match(output, /EMPTY_STATE_READINESS_CAUSE=content/, '这是内容违约，归因必须是 content（不是 timing）')
})

test('F6 反遮蔽：预算内注入真实内容缺陷 -> 必须红成 content（不许被「未就绪跳过」吞掉）', { timeout: 300_000 }, () => {
  // lead 12:42 护栏④a：F2 的实现是「未就绪 -> 跳过内容判据」，若就绪闸门本身坏了会整体跳过而 F2 仍绿；
  // 这里用预算充足 + 真实内容缺陷（删 3 个块容器）证明：内容违约照样红成 content，且没有任何页面被跳过。
  const { status, output } = runCheck(['--inject=drop-blocks', '--drop-n=3'])
  assert.equal(status, 1, '预算内真实内容缺陷必须红\n' + output.slice(-2000))
  assert.match(output, /EMPTY_STATE_READINESS_CAUSE=content/, '这是内容违约，归因必须是 content（不是 timing）')
  assert.doesNotMatch(output, /EMPTY_STATE_TIMING_SKIPPED/, '预算内不得有任何页面被时序跳过（有就是闸门坏了）')
  assert.match(output, /EMPTY_STATE_READINESS: waited=0/, '预算内 waited 必须是 0')
  const counts = parseCounts(output)
  assert.equal(counts.judged, BASELINE.judged, '内容判据必须照判满（judged 与基线一致）')
  assert.ok(failLineCount(output) > 0, '必须真的有内容 FAIL 行')
})

test('F7 反遮蔽（负载形状）：超预算轮内注入真实内容缺陷 -> 仍红成内容，不被时序跳过吞掉', { timeout: 300_000 }, () => {
  // Lead 0.15.1 ③：降噪不许降灵敏度——超预算轮（部分页红在时序）里，对必然就绪的 member 页注入真实内容违约
  //（--with-defect=/member@1500：到点删末位 1 个 [data-block] 容器）。member 不依赖 team-metrics，不得被时序吞掉，
  // 必须照判且红成内容 FAIL 行；时序跳过页照常存在（证明这就是超预算形状）。
  const { status, output } = runCheck(['--inject=slow-data', '--delay-ms=5000', '--slow-only=/api/team-metrics', '--with-defect=/member@1500'], { DSH_EMPTY_STATE_READY_BUDGET_MS: '1200' })
  assert.equal(status, 1, '真实内容缺陷必须让超预算轮仍红\n' + output.slice(-2000))
  const pg = parsePageLines(output)
  assert.ok(pg.skipped >= 1, '本轮仍是超预算形状（必须有时序跳过页），否则测的不是「时序+违约」并存场景')
  assert.ok(pg.judgedViews.indexOf('member') >= 0, 'member（不依赖 team-metrics、必然就绪）必须在被判页清单里，否则被时序吞了：' + pg.judgedViews)
  assert.ok(pg.skippedViews.indexOf('member') < 0, 'member 不得出现在时序跳过清单里：' + pg.skippedViews)
  const memberFails = contentFailLines(output).filter((l) => l.indexOf('member') >= 0)
  assert.ok(memberFails.length > 0, 'member 的真实内容违约必须红成内容 FAIL 行（红在内容，不止靠时序红）：\n' + contentFailLines(output).join('\n'))
  // ⑪：注入类检查必备 DEFECT-DIAG（armed/skip/fired 三数并存——上一会话 armed:0 正是注入字符串语法断裂）
  const diag = /INFO DEFECT-DIAG member (\{[^\n]+\})/.exec(output)
  assert.ok(diag, '注入类检查必须输出 DEFECT-DIAG 行（⑪ 标准化）\n' + output.slice(-900))
  const dg = JSON.parse(diag[1])
  assert.equal(dg.armed, 1, '注入必须已注册（armed=1）')
  assert.equal(dg.fired, 1, '删除必须已执行（fired=1；归一化修复前 fired=0 是 F7 未咬合根因）')
  // ⑥：超支轮里 BUDGET_OVERRUN 行与 member 内容 FAIL 必须并存（超支归超支，违约归违约，互不吞）
  assert.match(output, /EMPTY_STATE_BUDGET_OVERRUN: n=\d+ polls=\d+ maxWaitMs=\d+/, '⑥ 超支行在负载形状轮必须存在')
})

test('F8 ⑥ 单轮超预算 -> 超支必须显式 BUDGET_OVERRUN（ratio>1.0，UNRELIABLE 不得计 PASS）', { timeout: 300_000 }, () => {
  // qa 19:19 实测形态：budget=1500 下 maxWaitMs=4009（2.7 倍）仍 PASS(114) —— 超支被吞。
  // 修后：budget 调小到比单轮耗时小（1200 < 500ms sleep + 2s 延迟 ⇒ 每轮必然超支），BUDGET_OVERRUN 必须显式，rc 必须 1。
  const { status, output } = runCheck(['--inject=slow-data', '--delay-ms=2000', '--slow-only=/api/team-metrics'], { DSH_EMPTY_STATE_READY_BUDGET_MS: '1200' })
  assert.equal(status, 1, '超支轮 rc 必须 1（UNRELIABLE 整轮不得计 PASS）\n' + output.slice(-2000))
  const bo = /EMPTY_STATE_BUDGET_OVERRUN: n=(\d+) polls=(\d+) maxWaitMs=(\d+)/.exec(output)
  assert.ok(bo, '超支必须显式 EMPTY_STATE_BUDGET_OVERRUN 行（带 polls/maxWaitMs——同一份日志区分 8 轮态 polls≈32 与 30 轮态 polls≈57）\n' + output.slice(-900))
  assert.ok(Number(bo[1]) >= 1, 'BUDGET_OVERRUN n>=1：budget=1200 下 delay=2000 的等待轮必然超支')
  // ratio 只从 BO 行内取（页面 data-gap-ratio 不得误抓）
  const boLine = output.split('\n').find((l) => l.startsWith('EMPTY_STATE_BUDGET_OVERRUN')) || ''
  const ratio = /ratio=(\d+\.\d+)/.exec(boLine)
  assert.ok(ratio && Number(ratio[1]) > 1.0, 'ratio=waited/budget 必须 >1.0（实际 ' + (ratio ? ratio[1] : '缺失') + '；qa 形态 2.7 不得再被吞）')
})

test('F9 ⑩ unstable 重试 + PAGES_SKIPPED + ⑬ 分域汇总（四条独立反向的⑩⑬正向面）', { timeout: 300_000 }, () => {
  const { status, output } = runCheck(['--inject=unstable-collect'], { DSH_EMPTY_STATE_STABLE_BUDGET_MS: '1000' })
  assert.equal(status, 1, '不稳定必须红')
  // ①：judged 基线标注 + 跳页信号（与 F4 同域正向面；置内容断言前）
  assert.match(output, /judged=\d+\/119/, '① 汇总行 judged 必须带基线对照标注')
  assert.match(output, /EMPTY_STATE_PAGES_SKIPPED: n=5 polls=\d+ maxWaitMs=\d+ pages=/, '①/⑩③ 跳页必打独立信号（带 polls/maxWaitMs；反向 mode9 删行后此断言红）')
  // ④：CAUSE=skipped（整页未稳定优先归因；反向 mode11 后此断言红）
  assert.match(output, /EMPTY_STATE_READINESS_CAUSE=skipped/, '④ CAUSE 必须优先归因 skipped')
  // ⑤：失败轮必须输出三域明细（反向 mode12 后此断言红）
  assert.match(output, /EMPTY_STATE_FAIL_DETAIL: content=\[.*collect=\[/, '⑤ 失败时必须无条件打印三域明细')
  // ⑩①：env 可配真实生效（stableBudgetMs 必须等于注入值 1000，不是默认 4000）
  assert.match(output, /EMPTY_STATE_STABLE: stableBudgetMs=1000 loadavg=/, '⑩① env 覆盖必须生效并留痕（stableBudgetMs=1000）')
  const retries = (output.match(/INFO COLLECT .* unstable 重试 attempt=\d+\/3/gm) || []).length
  assert.ok(retries >= 5, '每页都应先重试再判死（attempt 日志 >=5 = 5 页 × 至少 1 次重试；反向 mode 6 后此断言红）')
  assert.match(output, /EMPTY_STATE_PAGES_SKIPPED: n=5 polls=\d+ maxWaitMs=\d+ pages=/, '⑩③ PAGES_SKIPPED 行（带 polls/maxWaitMs）')
})

test('F11 ② 导出树无 .git -> C14b SKIP 场景必须 PASS_WITH_SKIPS（不许裸 PASS）', { timeout: 180_000 }, () => {
  // 验收对象=导出树副本（无 .git，C14b 的 SKIP 前提）；主仓 probes/plugin-line 已入 git，C14b 不触发（Lead 21:00 边界）
  const EXPORT_TREE = process.env.DSH_DOCS_EXPORT_TREE || '/media/xiaoqi/数据/tmp-work/rel-npm-015-mirror'
  const exported = join(EXPORT_TREE, 'scripts', 'check-docs-consistency.mjs')
  // 夹具准备：导出树里的脚本同步为「验收对象」版——正向=主仓修复版；REVERSE=变异副本版
  //（否则 cpSync 主仓原版会覆盖变异，mode10 反向失效——20:47 首跑教训）
  const srcScript = REVERSE ? join(TREE_ROOT, 'scripts', 'check-docs-consistency.mjs') : join(ROOT, 'scripts', 'check-docs-consistency.mjs')
  cpSync(srcScript, exported)
  // B2（2026-12-07）：门禁新增依赖 scripts/lib/npm-truth.mjs（判定纯函数）——镜像必须同拷，否则 import 失败、没有总结行（F11 红根因）
  mkdirSync(join(EXPORT_TREE, 'scripts', 'lib'), { recursive: true })
  cpSync(join(ROOT, 'scripts', 'lib', 'npm-truth.mjs'), join(EXPORT_TREE, 'scripts', 'lib', 'npm-truth.mjs'))
  // 2026-12-08：门禁 C14d 改直连后新增依赖 lib/registry-probe.mjs——镜像同样必须同拷，否则 import 失败（F11/F14 假红根因）
  mkdirSync(join(EXPORT_TREE, 'lib'), { recursive: true })
  cpSync(join(ROOT, 'lib', 'registry-probe.mjs'), join(EXPORT_TREE, 'lib', 'registry-probe.mjs'))
  // P1（B1）：导出树同步补白名单（0.15.1 包镜像无 expected-skips.json；无白名单时 C14b 按未登记 UNVERIFIED rc=2，F11 断言面失守）
  cpSync(join(ROOT, 'criteria', 'expected-skips.json'), join(EXPORT_TREE, 'criteria', 'expected-skips.json'))
  // 0.15.3：C22 新增白名单 criteria/readme-dup-allow.json——镜像必须同拷，否则 C22 判「白名单缺失」直接红
  cpSync(join(ROOT, 'criteria', 'readme-dup-allow.json'), join(EXPORT_TREE, 'criteria', 'readme-dup-allow.json'))
  // P3/P4 连锁：导出树 CHANGELOG 双文是 0.15.0 包原配——不能整拷源仓 0.15.1 版（会与 package=0.15.0 在 C5/C6b 错配），
  // 只做 C20 所需最小同步：0.11.6 zh 行对齐源仓原史（四修 a：原史+映射吸收复合注；旧 patched 态还原）+ 双文头部状态词声明句。
  for (const [f, decl] of [['CHANGELOG.md', '> 中英互为翻译：状态词逐版本一致——已发布 / 待发布 / 未发布（en: released / pending release / unreleased），一侧改动另一侧必须同步（见门禁 C20）。'], ['CHANGELOG.en.md', '> Translated both ways: state words must match per version — 已发布 / 待发布 / 未发布 (en: released / pending release / unreleased); changing one side requires the other to follow (see gate C20).']]) {
    const pe = join(EXPORT_TREE, f)
    let txt = readFileSync(pe, 'utf8')
    if (f === 'CHANGELOG.md') {
      const o = '## 0.11.6 (2026-11-11，未单独发布；内容并入 0.12.0)'
      const patched = '## 0.11.6 (2026-11-11，已发布；未单独发布；内容并入 0.12.0)'
      // 四修 a 连锁：目标态=源仓原史（映射已吸收复合注）；旧 patched 态还原。
      if (txt.includes(patched)) txt = txt.replace(patched, () => o)
      assert.equal(txt.split(o).length - 1, 1, '导出树 zh 0.11.6 锚唯一（原史态）')
      // B2（2026-12-07）：0.15.0 包镜像的 CHANGELOG 头仍写「待发布」，而 README 已声明「当前发布 0.15.0」——
      // 新 C15 口径会把这个自相矛盾判红。镜像代表**已发布的 0.15.0 包**，故把头部状态词规整为「已发布」
      //（与 README 一致）；这是修夹具陈旧态，不是放宽判据。
      // 幂等：镜像可能已是任一态（本用例会重复跑；全链里其他用例共用同一镜像）——只要求「恰为两态之一」再规整
      const z0 = '## 0.15.0 (2026-12-01，待发布)'
      const z1 = '## 0.15.0 (2026-12-01，已发布)'
      assert.equal(txt.split(z0).length + txt.split(z1).length - 2, 1, '导出树 zh 0.15.0 头必须恰为「待发布/已发布」之一（幂等锚）')
      txt = txt.replace(z0, z1)
    }
    if (f === 'CHANGELOG.en.md') {
      const e0 = '## 0.15.0 (2026-12-01, pending release)'
      const e1 = '## 0.15.0 (2026-12-01, released)'
      assert.equal(txt.split(e0).length + txt.split(e1).length - 2, 1, '导出树 en 0.15.0 头必须恰为 pending/released 之一（幂等锚）')
      txt = txt.replace(e0, e1)
    }
    if (!txt.includes('state words') && !txt.includes('状态词逐版本一致')) {
      const nl = txt.indexOf(String.fromCharCode(10))  // 头部首行后插声明句（indexOf 法，无 split 陷阱）
      txt = (nl === -1 ? decl : txt.slice(0, nl + 1) + decl + String.fromCharCode(10) + txt.slice(nl + 1))
    }
    writeFileSync(pe, txt)
  }
  const res = spawnSync('node', [exported, '--npm-truth=off'], { encoding: 'utf8', timeout: 150_000 })  // 2026-12-08：镜像用例不依赖公网/不测 npm 真值（测 C14b SKIP 与双结论），显式 off 让 C14d 确定性跳过
  const line = (res.stdout || '').split('\n').find((l) => l.startsWith('DOCS_CONSISTENCY:'))
  assert.ok(line, '必须有 DOCS_CONSISTENCY 总结行\n' + (res.stdout || '').slice(-600))
  // ②：C14b SKIP（无 git tag available）必然存在 => 结论必须 PASS_WITH_SKIPS（反向 mode10 退回裸 PASS 后此断言红）
  assert.match(res.stdout, /SKIP C14b release claims match tag/, '前提确认：导出树无 .git 时 C14b 必须 SKIP（场景存在性）')
  assert.match(line, /PASS_WITH_SKIPS \(\d+ checks, \d+ skipped\)/, '② 有 SKIP 时必须 PASS_WITH_SKIPS：' + line)
  assert.doesNotMatch(line, /DOCS_CONSISTENCY: PASS \(/, '② 裸 PASS 禁止（SKIP 存在时 PASS 不得作为唯一结论）')
})

test('F12 ⑫ --json 标准取证接口：四件明文 + checks 从基线件读比对', { timeout: 300_000 }, () => {
  const { status, output } = runCheck(['--inject=slow-data', '--delay-ms=2000', '--json'])
  assert.equal(status, 0, '⑫ 慢数据在预算内必须绿\n' + output.slice(-800))
  const jsonLine = output.split('\n').find((l) => l.startsWith('{'))
  assert.ok(jsonLine, '⑫ --json 模式必须输出 JSON 行')
  const json = JSON.parse(jsonLine)
  assert.ok(Array.isArray(json.failures), '⑫ failures 键必须存在（⑬ 拆域后合并视图；反向 mode16 删键后此断言红）')
  assert.equal(json.failures.length, 0, '⑫ failures==[]（慢数据在预算内不得产生失败）')
  assert.ok(Array.isArray(json.readinessTimeout) && json.readinessTimeout.length === 0, '⑫ readinessTimeout==[]')
  assert.ok(Array.isArray(json.skips), '⑫ skips 键必须存在')
  assert.equal(json.checks, BASELINE.judged, '⑫ checks 必须等于基线件值（' + BASELINE.judged + '；按树登记，不写死 114）')
})

test('F13 ⑦ 空集假绿：--only 未命中必须显式 UNKNOWN_ONLY（存在项对照组不得误报）', { timeout: 300_000 }, () => {
  const bad = runCheck(['--only=E9.9'])
  assert.equal(bad.status, 1, '⑦ --only 未命中必须红（qa 单点曾 rc=0 裸 PASS；P0-A ① 兜底后已被堵，⑦ 补显式信号）\n' + bad.output.slice(-600))
  assert.match(bad.output, /FAIL RED UNKNOWN_ONLY=E9\.9/, '⑦ 显式点名（反向 mode17 删块后此断言红）')
  assert.doesNotMatch(bad.output, /EMPTY_STATE: PASS/, '⑦ 空集不得裸 PASS')
  const good = runCheck(['--only=E1.1'])
  assert.equal(good.status, 0, '⑦ 存在项对照组必须正常执行')
  assert.doesNotMatch(good.output, /RED UNKNOWN_ONLY/, '⑦ 存在项不得误报 UNKNOWN_ONLY')
  assert.ok(!/checks=0/.test(good.output), '⑦ 存在项 checks>0')
})

test('F14 ③ 同一 check 名既 SKIP 又 PASS -> RED DOUBLE_VERDICT（Lead 18:48 复现形态）', { timeout: 180_000 }, () => {
  const EXPORT_TREE = process.env.DSH_DOCS_EXPORT_TREE || '/media/xiaoqi/数据/tmp-work/rel-npm-015-mirror'
  const exported = join(EXPORT_TREE, 'scripts', 'check-docs-consistency.mjs')
  const srcScript = REVERSE ? join(TREE_ROOT, 'scripts', 'check-docs-consistency.mjs') : join(ROOT, 'scripts', 'check-docs-consistency.mjs')
  const src = readFileSync(srcScript, 'utf8')
  // 构造双结论（Lead 18:48 形态）：C14b 分支 SKIP 后不再互斥，继续 ok —— 同轮两行结论
  const anchor = "    noteSkip(c14bName, '缺对象:' + missingObject + (expectedSkip ? '（预期跳过·白名单登记）' : '（意外跳过⇒UNVERIFIED rc=2）'))"  // P1 迁移锚
  assert.equal(src.split(anchor).length - 1, 1, '③ 构造锚必须唯一命中')
  const broken = src.replace(anchor, anchor + "\n    ok('C14b release claims match tag')")
  // B2（2026-12-07）：同 F11——门禁依赖 npm-truth.mjs，镜像缺它会 import 失败（F14 红根因）
  mkdirSync(join(EXPORT_TREE, 'scripts', 'lib'), { recursive: true })
  cpSync(join(ROOT, 'scripts', 'lib', 'npm-truth.mjs'), join(EXPORT_TREE, 'scripts', 'lib', 'npm-truth.mjs'))
  // 2026-12-08：门禁 C14d 改直连后新增依赖 lib/registry-probe.mjs——镜像同样必须同拷，否则 import 失败（F11/F14 假红根因）
  mkdirSync(join(EXPORT_TREE, 'lib'), { recursive: true })
  cpSync(join(ROOT, 'lib', 'registry-probe.mjs'), join(EXPORT_TREE, 'lib', 'registry-probe.mjs'))
  writeFileSync(exported, broken)
  try {
    const res = spawnSync('node', [exported, '--npm-truth=off'], { encoding: 'utf8', timeout: 150_000 })  // 2026-12-08：镜像用例不依赖公网/不测 npm 真值（测 C14b SKIP 与双结论），显式 off 让 C14d 确定性跳过
    assert.equal(res.status, 1, '③ 双结论必须红（无对账时 rc=0 双行并存 = A 改前形态）\n' + (res.stdout || '').slice(-500))
    assert.match(res.stdout, /FAIL RED DOUBLE_VERDICT C14b release claims match tag/, '③ 必须点名 C14b（反向 mode18 删对账后此断言红）')
  } finally {
    // 夹具还原：broken 脚本不得留在导出树（否则污染 F11 的验收对象——07:5x 全量 13/14 的教训）
    writeFileSync(exported, src)
  }
})

test('F15 ⑨ 锁 liveness：holder pid 存活但非本判据进程 -> 必须清理，不得白等超时', { timeout: 240_000 }, () => {
  // 构造：锁内容=pid 1（init，存活但 cmdline 不含 check-empty-state）——qa「root 属主僵尸锁」的无 root 等价形态
  // 夹具自清：反向（mode20 删 liveness）时变异版会超时且不清锁 ⇒ finally 必须清，否则残留锁污染后续跑（09:5x 实测踩到）
  writeFileSync(CHROME_LOCK_FILE, '1', { flag: 'wx' })
  try {
    var f15 = runCheck(['--print-check-count'], { DSH_EMPTY_STATE_CDP_LOCK_MS: '15000' })
  } finally {
    try { unlinkSync(CHROME_LOCK_FILE) } catch {}
  }
  const { status, output } = f15
  assert.equal(status, 0, '⑨ pid 存活但 cmdline 非本判据 ⇒ 僵尸清理后正常跑（A 改前实测 CDP_LOCK_TIMEOUT rc=1）\n' + output.slice(-600))
  assert.doesNotMatch(output, /CDP_LOCK_TIMEOUT/, '⑨ 不得白等超时（反向 mode20 删 cmdline 校验后此断言红）')
  assert.match(output, /INFO 清理僵尸 chrome 锁/, '⑨ 清理必须留痕')
})
test('F16 P4 锁三支：死 pid（ESRCH）⇒ 必须快速清理，不得白等超时', { timeout: 240_000 }, () => {
  // 构造：锁内容=999999（裸 pid 串，无此进程——ESRCH）；夹具自清同 F15（反向 mode21 删 stale 支后变异版会白等 ⇒ finally 必须清
  writeFileSync(CHROME_LOCK_FILE, '999999', { flag: 'wx' })
  try {
    var f16 = runCheck(['--print-check-count'], { DSH_EMPTY_STATE_CDP_LOCK_MS: '15000' })
  } finally {
    try { unlinkSync(CHROME_LOCK_FILE) } catch {}
  }
  const { status, output } = f16
  assert.equal(status, 0, 'P4 死 pid ⇒ stale 清理后正常跑（0.15.1 对真死 pid 已清；NaN 形态三支后同堵）\n' + output.slice(-400))
  assert.doesNotMatch(output, /CDP_LOCK_TIMEOUT/, 'P4 不得白等超时（反向 mode21 删 stale 支后此断言红）')
  assert.match(output, /INFO 清理僵尸 chrome 锁（三支判定 stale/, 'P4 三支判定 stale 清理必须留痕')
})

test('F16b P4 锁三支：pid 不可判内容（NaN 形态）⇒ undecidable 诚实红，不白等 91s', { timeout: 60_000 }, () => {
  // 构造：锁内容=非 JSON 且非纯数字（Number(...) 为 NaN）——0.15.1 实测白等 91s + CDP_LOCK_TIMEOUT 不清锁的缺陷形态
  writeFileSync(CHROME_LOCK_FILE, 'garbage-not-a-pid', { flag: 'wx' })
  try {
    var f16b = runCheck(['--print-check-count'], { DSH_EMPTY_STATE_CDP_LOCK_MS: '15000' })
  } finally {
    try { unlinkSync(CHROME_LOCK_FILE) } catch {}
  }
  const { status, output } = f16b
  assert.equal(status, 2, 'P4 NaN 形态 ⇒ undecidable ⇒ UNVERIFIED rc=2（不装绿）；实际=' + status + '；尾=' + output.slice(-300))
  assert.match(output, /EMPTY_STATE_LOCK_UNDECIDABLE: 锁内容 pid 不可判/, 'P4 必须显式点名不可判与缺对象')
  assert.doesNotMatch(output, /CDP_LOCK_TIMEOUT/, 'P4 不可判不得白等（0.15.1 缺陷形态）')
})

test('F17-a P5 预算解耦：不可判锁等待窗走 LOCK_LIVENESS_MS（5s 预算实测快红，不得膨胀到总预算）', { timeout: 240_000 }, () => {
  // 构造：锁内容=不可判 garbage（NaN 形态）；P5 后 undecidable 在 LOCK_LIVENESS_MS 窗内复判、窗满 exit 2（LOCK_LIVENESS_TIMEOUT）
  writeFileSync(CHROME_LOCK_FILE, 'garbage-not-a-pid', { flag: 'wx' })
  try {
    const t0 = Date.now()
    var f17a = runCheck(['--print-check-count'], { DSH_EMPTY_STATE_LOCK_LIVENESS_MS: '5000', DSH_EMPTY_STATE_CDP_PORT_MS: '5000' })
    var dur17a = Date.now() - t0
  } finally {
    try { unlinkSync(CHROME_LOCK_FILE) } catch {}
  }
  const { status, output } = f17a
  assert.equal(status, 2, 'P5 不可判锁 ⇒ 窗满 UNVERIFIED rc=2（不装绿）；实际=' + status + '；尾=' + output.slice(-300))
  assert.match(output, /EMPTY_STATE_LOCK_LIVENESS_TIMEOUT: 不可判锁等待窗/, 'P5 必须 CAUSE=LOCK_LIVENESS_TIMEOUT（与端口路 CDP_PORT_TIMEOUT 不同名）')
  assert.ok(dur17a < 8000, 'P5 锁窗 5s 预算必须快红（实测 ' + dur17a + 'ms；反向 22 并回总预算 10s 后此处红——窗口膨胀）')
})

test('F17-b P5 预算解耦（静态面）：锁路与端口路必须各自引用 BUDGETS，不得回并共用一个数', () => {
  const src = readFileSync(join(TREE_ROOT, 'scripts', 'check-empty-state.mjs'), 'utf8')  // P5 修：静态断言必须对变异树（TREE）生效——读 ROOT 原仓则反向 22/23 永不红
  assert.match(src, /acquireLock\(BUDGETS\.lockMs\)/, '锁路必须引用 BUDGETS.lockMs（反向 22 并回 WAIT_TIMEOUT 后此断言红）')
  assert.match(src, /while \(Date\.now\(\) - started < BUDGETS\.portMs\)/, '端口路必须引用 BUDGETS.portMs（反向 23 并回后此断言红）')
})

test('F17-c P5 双 CAUSE 分流：锁路 LOCK_LIVENESS_TIMEOUT 与端口路 CDP_PORT_TIMEOUT 必须并存且不同名', () => {
  const src = readFileSync(join(TREE_ROOT, 'scripts', 'check-empty-state.mjs'), 'utf8')  // P5 修：静态断言必须对变异树（TREE）生效——读 ROOT 原仓则反向 22/23 永不红
  assert.match(src, /LOCK_LIVENESS_TIMEOUT/, '锁路超时必须具名 LOCK_LIVENESS_TIMEOUT')
  assert.match(src, /CDP_PORT_TIMEOUT/, '端口路超时必须具名 CDP_PORT_TIMEOUT')
  assert.notEqual(String(src.match(/LOCK_LIVENESS_TIMEOUT/g)?.length), 0, 'LOCK_LIVENESS_TIMEOUT 至少出现一次')
})


test('F18 P6 空表不算全绿：比率 null 面（源码静态）+ E3.5 五页运行时全绿；0.00 装数必红', { timeout: 300_000 }, () => {
  // 运行时空表面（total=0）在真实夹具无稳定造法：drop-blocks 大范围会伤结构判据（F6 实测），live503 触发 E5 白名单路径；
  // 故 P6 红锚以静态源断言把守（=24 兜回 0 时必红），运行时空表面留待 QA 板块数据夹具（如实登记，不装绿）。
  const src = readFileSync(join(TREE_ROOT, 'web', 'vendor', 'board2-gap.js'), 'utf8')
  assert.match(src, /\? M \/ N : null/, 'P6 分母 0 ⇒ ratio=null（反向 24 兜回 0 后此断言红）')
  assert.match(src, /ratio === null \? '未采集'/, 'P6 null 渲染必须是「未采集」（P1 words.emptySet 同源）')
  const { status, output } = runCheck([])
  assert.equal(status, 0, '正常树 E 系全绿；实际=' + status + '；尾=' + output.slice(-300))
  const e35 = output.split(String.fromCharCode(10)).filter((l) => /^PASS E3\.5 /.test(l))
  assert.ok(e35.length >= 5, 'E3.5 五页全过（实测 ' + e35.length + ' 条）')
})
