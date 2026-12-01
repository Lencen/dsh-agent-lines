import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// ============================================================================
// P3-B-c1（0.14.4）判据：restart 的「预约」窗口与孤儿处置。
//   缺陷：restartLine 在 create 与 rebindLine 之间没有锁 —— 并发进来会各建一个 Session，
//         败者留下的会话没有任何登记（失败可见、代价不可见）。
//   判据：C3-a 并发只造 1 个会话 ｜ C3-a2 窗口内 line_rebind 必被拒 ｜
//         C3-b 已建会话必须登记（restart_orphan + detail.disposal）｜ C3-c 锁必须释放。
//
// 反向开关内置在本文件（同 test/send-delivery.test.js 形态，不靠外部手工变异）：
//   DSH_RESTART_CONCURRENCY_REVERSE=1 node --test test/restart-concurrency.test.js  # 删掉 restarting.add
//   DSH_RESTART_CONCURRENCY_REVERSE=2 …   # 删掉孤儿登记
//   DSH_RESTART_CONCURRENCY_REVERSE=3 …   # 把预约挪到 create 之后
//   DSH_RESTART_CONCURRENCY_REVERSE=4 …   # 删掉 finally 释放
// 每模式只改一处唯一锚点：断言 anchor-hit===1 并打印 [meta] mode=<n> ｜ copy=<副本路径>；未知模式直接失败。
// 与 test/restart.test.js 分开：那边是顺序语义（wake/restart/hibernate 的边界），
// 这边是并发/失败路径；混在一起会让「顺序用例红了」和「并发用例红了」分不清。
// ============================================================================

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
// 副本一律落外置盘（org 纪律：禁止整树落 /tmp；未挂载就失败，不回落系统盘）
const EXT_BASE = process.env.DSH_REVERSE_BASE || '/media/xiaoqi/数据/tmp-work'
const reverseMode = process.env.DSH_RESTART_CONCURRENCY_REVERSE || ''
const AGENT = 'agent-restart-c3'
const SELF = 'inst-c3-self'
const OTHER = 'inst-c3-other'
const NEW = 'sess-c3-new'
const GHOST = 'sess-c3-ghost'
const LIVE = ['sess-manager', NEW]
const tmpDirs = []

// 每条反向只改一个文件里唯一的一处锚点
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
    console.error('       拒绝把副本写到系统盘，fail-closed 退出（先 . scripts/lib/ext-disk-guard.sh）')
    process.exit(1)
  }
}

const REVERSE_MUTATIONS = {
  1: {
    name: 'R-c1 删掉 restart 预约（restarting.add）',
    expect: 'C3 并发双调用：两路都进 create（预约失效必红）',
    file: 'lib/index.js',
    from: '    restarting.add(label)\n',
    to: '    // 反向 R-c1：预约被人为删除 —— 并发两路都会走到 create\n',
  },
  2: {
    name: 'R-c2 删掉孤儿登记（stampRestartOrphan 调用）',
    expect: 'C3 孤儿登记：restart_orphan 事件缺失必红',
    file: 'lib/index.js',
    from: '      if (createdSessionId !== null) await stampRestartOrphan({ label, sessionId: createdSessionId, actor, reason, error })',
    to: '      // 反向 R-c2：孤儿登记被人为删除 —— 已建会话静默留下',
  },
  3: {
    name: 'R-c3 把预约挪到 create 之后（孤儿窗口重新打开）',
    expect: 'C3 孤儿窗口：并发下出现第二个会话/孤儿必红',
    file: 'lib/index.js',
    from: [
      '    restarting.add(label)',
      '    let createdSessionId = null',
      '    try {',
      "      const created = await ctx.sessionController.create(text === '' ? { agentPreset: config.childPreset } : { cwd: text, agentPreset: config.childPreset })",
      '      createdSessionId = String(created.sessionId)',
    ].join('\n'),
    to: [
      '    let createdSessionId = null',
      '    try {',
      "      const created = await ctx.sessionController.create(text === '' ? { agentPreset: config.childPreset } : { cwd: text, agentPreset: config.childPreset })",
      '      createdSessionId = String(created.sessionId)',
      '      restarting.add(label)',
      '      // 反向 R-c3：预约被人为挪到 create 之后',
    ].join('\n'),
  },
  4: {
    name: 'R-c4 删掉 finally 里的释放（失败一次就锁死）',
    expect: 'C3 释放：失败后第二次 restart 被锁死必红',
    file: 'lib/index.js',
    from: ['    } finally {', '      restarting.delete(label)', '    }'].join('\n'),
    to: ['    } finally {', '      // 反向 R-c4：释放被人为删除', '    }'].join('\n'),
  },
}

/**
 * 正向：用本树。反向：把 lib/+scripts/ 复制到外置盘副本、打上唯一变异、从副本动态导入。
 * 父进程也只用副本（否则真 schema/真实现会掩盖变异）。
 */
async function loadTree() {
  if (reverseMode === '') {
    const harnessModule = await import('../scripts/lib/plugin-harness.mjs')
    const storeModule = await import('../lib/store.js')
    return { root: ROOT, createPluginHarness: harnessModule.createPluginHarness, LineStore: storeModule.LineStore }
  }
  const mutation = REVERSE_MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_RESTART_CONCURRENCY_REVERSE=' + reverseMode + '（支持 1|2|3|4）')
  assertExternalDiskMounted(EXT_BASE)
  // 卫生（lead 12:33 缺口③）：上次被 kill 留下的同前缀副本 >1h 就清掉，避免 /media 上累积。
  try {
    for (const name of readdirSync(EXT_BASE)) {
      if (!name.startsWith('agent-lines-c3-reverse-')) continue
      const stale = join(EXT_BASE, name)
      if (Date.now() - statSync(stale).mtimeMs > 3600000) rmSync(stale, { recursive: true, force: true })
    }
  } catch { /* 目录不存在或并发删除：不阻断判据 */ }
  mkdirSync(EXT_BASE, { recursive: true })
  const dir = mkdtempSync(join(EXT_BASE, 'agent-lines-c3-reverse-'))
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
  return { root: dir, createPluginHarness: harnessModule.createPluginHarness, LineStore: storeModule.LineStore }
}

const { root: TREE_ROOT, createPluginHarness, LineStore } = await loadTree()

function tmpBase(prefix = 'agent-lines-c3-') {
  // DB 必须落本地 ext4（FUSE 上 store 会报 LINE_NETWORK_FILESYSTEM），所以 DB 临时目录走 .cache。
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
  // 夹具：Session 不在本进程 + 租约在别的实例 => restart 必须重建（不是 already 短路）
  store.acquire({ agentId: AGENT, line: 'stale', sessionId: 'sess-stale', instanceId: OTHER, ttlMs: 600_000, now })
  store.setLifecycle({ agentId: AGENT, line: 'stale', lifecycle: 'active', now })
  store.close()
  return now
}

async function boot({ create } = {}) {
  const created = []
  const renames = []
  const harness = createPluginHarness({
    agentId: AGENT,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    liveSessions: LIVE,
    tmpBase: tmpBase(),
    sessionController: {
      async create(args) {
        created.push(args)
        return create === undefined ? { sessionId: NEW } : await create(args)
      },
      async prompt() { return { ok: true } },
      async rename(args) { renames.push(args); return { ok: true } },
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
  return { harness, created, renames }
}

const call = (harness, name, args) => harness.tools.invoke(name, args, { agent: harness.agentFor('sess-manager') })

const orphanEvents = (harness, line) => {
  const store = new LineStore(harness.dbPath)
  try {
    return store.lineEvents({ agentId: AGENT, line }).filter((event) => event.action === 'restart_orphan')
  } finally { store.close() }
}

test('C3-a 并发两个 restart：恰好 1 路成功、1 路被拒，且只创建 1 个会话', async () => {
  const { harness, created } = await boot()
  try {
    const results = await Promise.allSettled([
      call(harness, 'line_restart', { line: 'stale', reason: 'C3-a 并发 1' }),
      call(harness, 'line_restart', { line: 'stale', reason: 'C3-a 并发 2' }),
    ])
    const fulfilled = results.filter((item) => item.status === 'fulfilled')
    const rejected = results.filter((item) => item.status === 'rejected')
    assert.equal(fulfilled.length, 1, '并发两路必须恰好 1 路成功（另一路不许也建会话）')
    assert.equal(rejected.length, 1, '另一路必须显式被拒，不许静默成功')
    assert.equal(rejected[0].reason.code, 'LINE_REBIND_BUSY', '被拒那路的错误码必须是 LINE_REBIND_BUSY')
    assert.equal(created.length, 1, 'create 只允许调用 1 次；>1 说明预约没挡在 create 之前（孤儿窗口还在）')
    assert.equal(fulfilled[0].value.action, 'restarted')
    const orphans = orphanEvents(harness, 'stale')
    assert.equal(orphans.length, 0, '成功路径不得留下 restart_orphan 事件')
    const store = new LineStore(harness.dbPath)
    const row = store.getLineRow(AGENT, 'stale')
    assert.equal(row.session_id, NEW, '成功那路必须真的完成绑定')
    store.close()
  } finally { await harness.close() }
})

test('C3-a2 restart 窗口内的 line_rebind 必须被拒（守卫覆盖 rebind 路径，不只挡 restart 自己）', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { harness } = await boot({ create: async () => { await gate; return { sessionId: NEW } } })
  try {
    const inFlight = call(harness, 'line_restart', { line: 'stale', reason: 'C3-a2 restart 在飞' })
    await new Promise((resolve) => setTimeout(resolve, 30))
    await assert.rejects(
      () => call(harness, 'line_rebind', { line: 'stale', sessionId: 'sess-manager' }),
      (error) => error.code === 'LINE_REBIND_BUSY',
      'restart 窗口内 rebind 同一线必须 LINE_REBIND_BUSY（否则两条切换路径会互相踩）',
    )
    release()
    const res = await inFlight
    assert.equal(res.action, 'restarted', '窗口结束后 restart 自己必须能正常完成（token 例外只给内部调用）')
  } finally { await harness.close() }
})

test('C3-b 失败路径已建 Session 必须登记（restart_orphan + detail 里 sessionId/reasonCode/disposal）', async () => {
  // create 返回一个不在本进程的 Session => restartLine 在建出会话之后失败（孤儿路径）
  const { harness } = await boot({ create: async () => ({ sessionId: GHOST }) })
  try {
    await assert.rejects(
      () => call(harness, 'line_restart', { line: 'stale', reason: 'C3-b 失败路径' }),
      (error) => error.code === 'LINE_SESSION_NOT_FOUND',
      '建出但不可用的 Session 必须让 restart 失败（不许当成功）',
    )
    const orphans = orphanEvents(harness, 'stale')
    assert.equal(orphans.length, 1, '已建出的 Session 必须留下恰好 1 条 restart_orphan 事件（只断言「会话存在」不算）')
    const detail = JSON.parse(orphans[0].detail)
    assert.equal(detail.sessionId, GHOST, 'detail.sessionId 必须指向那个已建出的 Session')
    assert.equal(detail.reasonCode, 'LINE_SESSION_NOT_FOUND', 'detail.reasonCode 必须可机读（归因，不是人读文案）')
    assert.ok(['stamped', 'reclaim-failed'].includes(detail.disposal), 'disposal 必须是 stamped 或 reclaim-failed')
    assert.equal(detail.disposal, 'stamped', 'rename 可用时必须成功打上【退役-孤儿】标')
  } finally { await harness.close() }
})

test('C3-b2 rename 不可用时仍必须登记（disposal=reclaim-failed，回收失败也要计数可见）', async () => {
  const { harness } = await boot({ create: async () => ({ sessionId: GHOST }) })
  try {
    harness.ctx.sessionController.rename = async () => { throw new Error('rename unavailable') }
    await assert.rejects(() => call(harness, 'line_restart', { line: 'stale' }), (error) => error.code === 'LINE_SESSION_NOT_FOUND')
    const orphans = orphanEvents(harness, 'stale')
    assert.equal(orphans.length, 1, '打标失败也必须登记（否则「回收失败」不可见）')
    assert.equal(JSON.parse(orphans[0].detail).disposal, 'reclaim-failed')
  } finally { await harness.close() }
})

test('C3-c 预约在失败/抛错后必须释放（漏释放 = 该线永久 LINE_REBIND_BUSY）', async () => {
  let calls = 0
  const { harness } = await boot({
    create: async () => {
      calls += 1
      if (calls === 1) throw Object.assign(new Error('create boom'), { code: 'CREATE_FAILED' })
      return { sessionId: NEW }
    },
  })
  try {
    await assert.rejects(() => call(harness, 'line_restart', { line: 'stale', reason: 'C3-c 第一次失败' }),
      (error) => error.code === 'CREATE_FAILED')
    const res = await call(harness, 'line_restart', { line: 'stale', reason: 'C3-c 重试' })
    assert.equal(res.action, 'restarted', '第一次失败后锁必须已释放；否则第二次会 LINE_REBIND_BUSY（永久锁死）')
    assert.equal(calls, 2, '两次 restart 各创建 1 次；第一次抛错不得留下任何已建会话')
  } finally { await harness.close() }
})
