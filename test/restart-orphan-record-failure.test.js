// ============================================================================
// P3-B-c1 缺口②（lead 12:33）判据：孤儿登记失败必须可观测（E2 闭合，QA 14:51/15:00 要的那条）
//
// 被测行为：lib/index.js stampRestartOrphan() 里 store.recordEvent 抛错时
//   ① restart 抛出的仍是**原始错误**（登记失败不得改变/吞掉原错误码）
//   ② 必须打一条结构化错误（六字段 JSON：action/line/sessionId/reason/disposal/error）
//   ③ 必须走 logger.error（不是静默、不是只 warn）
//
// 反向开关内置在本文件（同 test/send-delivery.test.js 形态）：
//   DSH_RESTART_ORPHAN_REVERSE=1 node --test test/restart-orphan-record-failure.test.js
//     -> 把 catch(recordError) 段改成空实现（吞掉结构化错误输出），本判据必须红
// 每模式只改一处唯一锚点：断言 anchor-hit===1 并打印 [meta]；未知模式直接失败（fail-closed）。
// ============================================================================

import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
// 副本一律落外置盘（org 纪律：禁止整树落 /tmp；未挂载就失败，不回落系统盘）
const EXT_BASE = process.env.DSH_REVERSE_BASE || '/media/xiaoqi/数据/tmp-work'
const reverseMode = process.env.DSH_RESTART_ORPHAN_REVERSE || ''
const AGENT = 'agent-restart-orphan-rec'
const SELF = 'inst-orphan-self'
const GHOST = 'sess-orphan-ghost'
const LIVE = ['sess-manager']
const tmpDirs = []

// S10 挂载守卫（fail-closed）：副本只能落外置盘；未挂载时 mkdirSync 会静默落到系统盘。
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

// 每条反向只改一处唯一锚点
const REVERSE_MUTATIONS = {
  1: {
    name: 'R-orphan-1 把 recordEvent 失败的结构化输出整段删掉（失败变哑）',
    expect: 'C3-orphan-rec 孤儿登记失败必须可观测（结构化错误 + logger.error）',
    file: 'lib/index.js',
    from: [
      '    } catch (recordError) {',
      '      // P3-B-c1（lead 12:33 缺口②）：登记失败不能只 warn 到日志里没有归属字段。',
      '      // 这里只加结构化错误输出（action/line/sessionId/reason/error），不新增列、不改 schema、不加工具。',
      '      const fields = JSON.stringify({',
      "        action: 'restart_orphan',",
      "        line: String(label),",
      '        sessionId: String(sessionId),',
      '        reason: String(detail.reasonCode),',
      '        disposal: String(disposal),',
      "        error: String(recordError?.code ?? recordError?.message ?? recordError),",
      '      })',
      "      const message = 'agent-lines: record restart orphan failed ' + fields",
      "      if (typeof ctx.logger?.error === 'function') ctx.logger.error(message)",
      "      else if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(message)",
      '      else console.error(message)',
    ].join('\n'),
    to: [
      '    } catch (recordError) {',
      '      // 反向 R-orphan-1：把结构化错误输出整段删掉（登记失败变哑 —— 本判据必须红）',
    ].join('\n'),
  },
}

async function loadTree() {
  if (reverseMode === '') {
    const harnessModule = await import('../scripts/lib/plugin-harness.mjs')
    const storeModule = await import('../lib/store.js')
    return { createPluginHarness: harnessModule.createPluginHarness, LineStore: storeModule.LineStore }
  }
  const mutation = REVERSE_MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_RESTART_ORPHAN_REVERSE=' + reverseMode + '（本文件只认 1）')
  assertExternalDiskMounted(EXT_BASE)
  // 卫生（lead 12:33 缺口③）：上次被 kill 留下的同前缀副本 >1h 就清掉。
  try {
    for (const name of readdirSync(EXT_BASE)) {
      if (!name.startsWith('agent-lines-orphan-rec-reverse-')) continue
      const stale = join(EXT_BASE, name)
      if (Date.now() - statSync(stale).mtimeMs > 3600000) rmSync(stale, { recursive: true, force: true })
    }
  } catch { /* 目录不存在或并发删除：不阻断判据 */ }
  mkdirSync(EXT_BASE, { recursive: true })
  const dir = mkdtempSync(join(EXT_BASE, 'agent-lines-orphan-rec-reverse-'))
  tmpDirs.push(dir)
  cpSync(join(ROOT, 'lib'), join(dir, 'lib'), { recursive: true })
  cpSync(join(ROOT, 'scripts'), join(dir, 'scripts'), { recursive: true })
  const file = join(dir, mutation.file)
  const source = readFileSync(file, 'utf8')
  const hits = source.split(mutation.from).length - 1
  assert.equal(hits, 1, '反向变异点（' + mutation.name + '）必须唯一命中，实际 anchor-hit=' + hits)
  writeFileSync(file, source.replace(mutation.from, () => mutation.to))
  console.log('[meta] mode=' + reverseMode + ' ｜ ' + mutation.name + ' ｜ copy=' + file + ' ｜ anchor-hit=1')
  const harnessModule = await import(pathToFileURL(join(dir, 'scripts', 'lib', 'plugin-harness.mjs')).href)
  const storeModule = await import(pathToFileURL(join(dir, 'lib', 'store.js')).href)
  return { createPluginHarness: harnessModule.createPluginHarness, LineStore: storeModule.LineStore }
}

const { createPluginHarness, LineStore } = await loadTree()

function tmpBase(prefix = 'agent-lines-orphan-rec-') {
  // DB 必须落本地 ext4（FUSE 上 store 会报 LINE_NETWORK_FILESYSTEM）
  const base = process.env.DSH_TEST_TMP_LOCAL || '/home/xiaoqi/.cache/dsh-test-tmp'
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, prefix))
  tmpDirs.push(dir)
  return dir
}

test.after(() => {
  for (const dir of tmpDirs) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } }
})

function seeded(dbPath, now = Date.now()) {
  const store = new LineStore(dbPath)
  // Session 不在本进程 + 租约在别的实例 => restart 必须重建（不是 already 短路）
  store.acquire({ agentId: AGENT, line: 'stale', sessionId: 'sess-stale', instanceId: 'inst-orphan-other', ttlMs: 600_000, now })
  store.setLifecycle({ agentId: AGENT, line: 'stale', lifecycle: 'active', now })
  store.close()
}

async function boot() {
  const harness = createPluginHarness({
    agentId: AGENT,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    liveSessions: LIVE,
    tmpBase: tmpBase(),
    sessionController: {
      // create 返回一个不在本进程的 Session => restartLine 在建出会话之后失败（孤儿路径）
      async create() { return { sessionId: GHOST } },
      async prompt() { return { ok: true } },
      async rename() { return { ok: true } },
    },
  })
  await harness.activate({
    transport: 'sqlite',
    instanceId: SELF,
    allowCreate: true,
    allowClaim: false,
    pollMs: 60_000,
    leaseTtlMs: 60_000,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    createFrom: 'manager',
  })
  seeded(harness.dbPath)
  return harness
}

const call = (harness, name, args) => harness.tools.invoke(name, args, { agent: harness.agentFor('sess-manager') })

test('C3-orphan-rec 孤儿登记失败必须可观测（原始错误保留 + 六字段结构化 + logger.error）', async () => {
  const original = LineStore.prototype.recordEvent
  // 只让「孤儿登记」这条事件失败；其它事件（restart 自身的旧事件）照常，避免把判据测成别的路径。
  LineStore.prototype.recordEvent = function (opts) {
    if (opts && opts.action === 'restart_orphan') {
      throw Object.assign(new Error('stub: recordEvent 写盘失败'), { code: 'STUB_RECORD_FAIL' })
    }
    return original.call(this, opts)
  }
  let harness
  try {
    harness = await boot()
    // ① 登记失败不得改变对外错误：仍是孤儿路径的原始错误码，不是 stub 的错
    await assert.rejects(
      () => call(harness, 'line_restart', { line: 'stale', reason: 'C3-orphan-rec' }),
      (error) => error.code === 'LINE_SESSION_NOT_FOUND',
      'recordEvent 抛错不得吞掉/替换原始错误（必须是 LINE_SESSION_NOT_FOUND，不是 STUB_RECORD_FAIL）',
    )
    // ② 必须留下一条结构化错误输出（六字段 JSON，可机读，不靠人读文案）
    const line = harness.logEntries.find((e) => String(e.text).includes('record restart orphan failed'))
    assert.ok(line, '登记失败必须留下可观测输出（不许静默）：logEntries=' + JSON.stringify(harness.logEntries.map((e) => e.level + ':' + String(e.text).slice(0, 60))))
    // ③ 必须走 logger.error（warn 兜底不合格：错误级别要能区分「失败」与「提示」）
    assert.equal(line.level, 'error', '登记失败必须走 logger.error，实测级别=' + line.level)
    const jsonText = String(line.text).slice(String(line.text).indexOf('{'))
    const fields = JSON.parse(jsonText)
    for (const key of ['action', 'line', 'sessionId', 'reason', 'disposal', 'error']) {
      assert.ok(Object.prototype.hasOwnProperty.call(fields, key), '结构化输出缺少字段 ' + key + '：' + jsonText)
    }
    assert.equal(fields.action, 'restart_orphan')
    assert.equal(fields.line, 'stale')
    assert.equal(fields.sessionId, GHOST)
    assert.equal(fields.reason, 'LINE_SESSION_NOT_FOUND', 'reason 必须是错误码（机读归因）')
    assert.ok(['stamped', 'reclaim-failed'].includes(fields.disposal))
    assert.equal(fields.error, 'STUB_RECORD_FAIL', 'error 字段必须带出 recordEvent 的失败码')
  } finally {
    LineStore.prototype.recordEvent = original
    if (harness) await harness.close()
  }
})
