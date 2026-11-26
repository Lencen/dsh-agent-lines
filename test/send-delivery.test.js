import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { raceConcurrentSends } from './helpers/send-race.js'

// W7 / J-W2a + J-W2b：line_send 投递三态（pending / deferred / refused）与发送侧统一（P3-C）。
//
// 正向：node --test test/send-delivery.test.js
// 反向（两条旧行为/错误实现都必须转红）：
//   DSH_SEND_DELIVERY_REVERSE=1 node --test test/send-delivery.test.js   # R-W7-1 delivery 恒写成 'pending'（不看 targetLeaseLive）
//   DSH_SEND_DELIVERY_REVERSE=2 node --test test/send-delivery.test.js   # R-W7-2 去掉 messages.idempotency_key 的 UNIQUE 约束
//
// 口径（工单 W7）：
//   - 入队语义不变：active 线照旧落行 state='queued'；delivery 只是附在返回值上的可判信号。
//   - store.send 的拒绝语义不变（仍抛 LINE_NOT_FOUND / LINE_RETIRED / LINE_HIBERNATING），
//     工具层只把这三码转成 refused 结构化返回（P3-C 的「不可达不再一类抛错一类静默」）。
//   - 判定只读谓词-2（targetLeaseLive）；targetLive 只作对照输出，不参与 delivery。
const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..')
const reverseMode = process.env.DSH_SEND_DELIVERY_REVERSE || ''
const tmpDirs = []

const AGENT = 'agent-w7'
const SELF = 'inst-w7-self'
const LIVE_SESSIONS = ['sess-manager', 'sess-live-foreign']

// 每条反向只改一个文件里唯一的一处锚点，再拿副本跑同一批判据。
const REVERSE_MUTATIONS = {
  1: {
    name: "R-W7-1 delivery 恒写成 'pending'（不看 targetLeaseLive）",
    file: 'lib/tools.js',
    from: "  if (leaseLive === true) return { delivery: 'pending', reason: null }",
    to: "  if (true) return { delivery: 'pending', reason: null }",
  },
  2: {
    name: 'R-W7-2 去掉 messages.idempotency_key 的 UNIQUE 约束',
    file: 'lib/store.js',
    from: '  idempotency_key TEXT NOT NULL UNIQUE,',
    to: '  idempotency_key TEXT NOT NULL,',
  },
}

function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

/**
 * 正常模式：直接用本树。反向模式：把 lib/ + scripts/lib/plugin-harness.mjs 复制到临时目录、
 * 打上变异后从副本导入（父进程与子进程都只认副本，否则 R-W7-2 会被父进程的真 schema 掩盖）。
 */
async function loadTree() {
  if (reverseMode === '') {
    const harnessModule = await import('../scripts/lib/plugin-harness.mjs')
    const storeModule = await import('../lib/store.js')
    return { root: ROOT, createPluginHarness: harnessModule.createPluginHarness, LineStore: storeModule.LineStore }
  }
  const mutation = REVERSE_MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_SEND_DELIVERY_REVERSE=' + reverseMode)
  const dir = mkdtempSync(join(tmpBase(), 'dsh-send-reverse-'))
  tmpDirs.push(dir)
  cpSync(join(ROOT, 'lib'), join(dir, 'lib'), { recursive: true })
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true })
  cpSync(join(ROOT, 'scripts', 'lib', 'plugin-harness.mjs'), join(dir, 'scripts', 'lib', 'plugin-harness.mjs'))
  const file = join(dir, mutation.file)
  const source = readFileSync(file, 'utf8')
  assert.equal(source.split(mutation.from).length - 1, 1, '反向变异点（' + mutation.name + '）未唯一命中')
  writeFileSync(file, source.replace(mutation.from, mutation.to))
  const harnessModule = await import(pathToFileURL(join(dir, 'scripts', 'lib', 'plugin-harness.mjs')).href)
  const storeModule = await import(pathToFileURL(join(dir, 'lib', 'store.js')).href)
  return { root: dir, createPluginHarness: harnessModule.createPluginHarness, LineStore: storeModule.LineStore }
}

const { root: TREE_ROOT, createPluginHarness, LineStore } = await loadTree()

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

/**
 * 夹具：只有 manager 在 config.lines 里（启动时插件自己会 acquire）；
 * 其余目标线只落库、不进 config.lines（created_by 为空 => 启动恢复不会碰它们），
 * 这样租约归属完全由本夹具控制：本实例 / 别的实例 / 已释放。
 */
function seed(dbPath) {
  const store = new LineStore(dbPath)
  const now = Date.now()
  const acquire = (line, sessionId, instanceId) =>
    store.acquire({ agentId: AGENT, line, sessionId, instanceId, ttlMs: 600_000, now })
  try {
    acquire('manager', 'sess-manager', SELF)
    // (i) 可投递：active + 本实例有效租约；Session 不在进程（targetLive=false 也不影响 delivery）
    acquire('to-live-lease', 'sess-to-live-lease', SELF)
    // (ii) 已入队但无有效租约：租约属别的实例 / 已释放
    acquire('to-live-foreign', 'sess-live-foreign', 'other-inst')   // 租约未过期，但不是本实例
    acquire('to-released', 'sess-to-released', 'seed-holder')
    store.release({ agentId: AGENT, line: 'to-released', instanceId: 'seed-holder', now })
    // (iii) 三种真拒
    acquire('to-hibernating', 'sess-to-hibernating', SELF)
    store.setLifecycle({ agentId: AGENT, line: 'to-hibernating', lifecycle: 'hibernating', now })
    acquire('to-retired', 'sess-to-retired', SELF)
    store.setLifecycle({ agentId: AGENT, line: 'to-retired', lifecycle: 'retired', now })
    // to-missing 故意不建行 => not-found
    // (iv) 并发去重的目标线（active，租约属别的实例 => deferred，但行照旧落）
    acquire('race-target', 'sess-race-target', 'inst-race-other')
  } finally {
    store.close()
  }
  return { now }
}

async function boot() {
  const harness = createPluginHarness({
    agentId: AGENT,
    lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
    liveSessions: LIVE_SESSIONS,
    tmpBase: tmpBase(),
  })
  seed(harness.dbPath)
  try {
    await harness.activate({
      transport: 'sqlite',
      dbPath: harness.dbPath,
      instanceId: SELF,
      allowCreate: false,
      allowClaim: false,
      pollMs: 60_000,
      leaseTtlMs: 600_000,
      lines: [{ label: 'manager', sessionId: 'sess-manager', role: '负责人' }],
      createFrom: 'manager',
    })
  } catch (error) {
    await harness.close()
    throw error
  }
  return harness
}

function send(harness, to, text, extra = {}) {
  return harness.tools.invoke('line_send', { to, text, ...extra }, { agent: harness.agentFor('sess-manager') })
}

/** 消息行/事件数与本行状态：一律读表，不只信返回值。 */
function dbView(dbPath, line) {
  const store = new LineStore(dbPath)
  try {
    const messages = Number(store.db.prepare('SELECT COUNT(*) AS n FROM messages').get().n)
    const events = Number(store.db.prepare('SELECT COUNT(*) AS n FROM message_events').get().n)
    const rows = store.db.prepare('SELECT id, state, from_line, to_line, idempotency_key FROM messages WHERE to_agent = ? AND to_line = ? ORDER BY created_at ASC').all(AGENT, line)
    return { messages, events, rows }
  } finally {
    store.close()
  }
}

test('(i) 目标 active + 本实例有效租约 => delivery=pending、targetLeaseLive=true、state=queued、落行 1 行', async () => {
  const harness = await boot()
  try {
    const before = dbView(harness.dbPath, 'to-live-lease')
    const result = await send(harness, 'to-live-lease', 'w7-i')
    assert.equal(result.delivery, 'pending', '本实例持有效租约 => pending')
    assert.equal(result.targetLeaseLive, true, 'targetLeaseLive 必须为 true（谓词-2）')
    assert.equal(result.targetLive, false, '该线 Session 不在本进程：targetLive=false 仍必须 pending（delivery 不读谓词-1）')
    assert.equal(result.state, 'queued', '入队语义不变：state 仍是 queued')
    assert.equal(Object.hasOwn(result, 'reason'), false, 'pending 不带 reason')
    const after = dbView(harness.dbPath, 'to-live-lease')
    assert.equal(after.messages, before.messages + 1, 'pending 必须落行 1 行')
    assert.equal(after.rows.length, 1)
    assert.equal(after.rows[0].state, 'queued', '落库行的 state 必须仍是 queued')
    assert.equal(after.rows[0].id, result.id, '返回值 id 必须指向落库那一行')
  } finally {
    await harness.close()
  }
})

for (const [label, targetLive, why] of [
  ['to-live-foreign', true, '租约属别的实例'],
  ['to-released', false, '租约已释放'],
]) {
  test('(ii) 已入队但目标无有效租约（' + why + '）=> delivery=deferred、reason=not-running，行照旧落', async () => {
    const harness = await boot()
    try {
      const before = dbView(harness.dbPath, label)
      const result = await send(harness, label, 'w7-ii-' + label)
      assert.equal(result.delivery, 'deferred', why + ' => deferred')
      assert.equal(result.targetLeaseLive, false, why + ' => targetLeaseLive=false')
      assert.equal(result.targetLive, targetLive, 'targetLive 只作对照（此夹具=' + targetLive + '）')
      assert.equal(result.reason, 'not-running', 'deferred 必须带 reason=not-running')
      assert.equal(result.state, 'queued', '入队语义不变：state 仍是 queued')
      const after = dbView(harness.dbPath, label)
      assert.equal(after.messages, before.messages + 1, 'deferred 只是信号，行必须照旧落 1 行')
      assert.equal(after.rows.length, 1)
      assert.equal(after.rows[0].state, 'queued')
      assert.equal(after.rows[0].id, result.id)
    } finally {
      await harness.close()
    }
  })
}

test('(ii) targetLive=true 但无本实例租约仍是 deferred（证明 delivery 只读谓词-2）', async () => {
  const harness = await boot()
  try {
    const result = await send(harness, 'to-live-foreign', 'w7-ii-live-foreign')
    assert.equal(result.targetLive, true, '该线 Session 在本进程（谓词-1=true）')
    assert.equal(result.targetLeaseLive, false, '但租约属别的实例（谓词-2=false）')
    assert.equal(result.delivery, 'deferred', '谓词-1=true 不得把 delivery 抬成 pending')
  } finally {
    await harness.close()
  }
})

test('(iii) hibernating / retired / not-found => delivery=refused + 三个不同 reason，且不落行、不写 message_events', async () => {
  const harness = await boot()
  try {
    const cases = [
      ['to-hibernating', 'hibernating'],
      ['to-retired', 'retired'],
      ['to-missing', 'not-found'],
    ]
    const seenReasons = new Set()
    for (const [label, reason] of cases) {
      const before = dbView(harness.dbPath, label)
      let result
      await assert.doesNotReject(async () => { result = await send(harness, label, 'w7-iii-' + label) },
        label + '：工具层必须返回结构化 refused，不再抛 ' + reason)
      assert.equal(result.delivery, 'refused', label + ' => refused')
      assert.equal(result.reason, reason, label + ' => reason=' + reason)
      assert.equal(typeof result.targetLeaseLive, 'boolean', label + '：targetLeaseLive 必须恒为布尔')
      assert.equal(typeof result.targetLive, 'boolean', label + '：targetLive 必须恒为布尔')
      assert.equal(result.id, null, label + '：refused 不得给消息 id')
      assert.equal(result.state, null, label + '：refused 不得报 queued')
      const after = dbView(harness.dbPath, label)
      assert.equal(after.messages, before.messages, label + '：refused 前后 messages 行数必须相等')
      assert.equal(after.events, before.events, label + '：refused 不得写 message_events')
      assert.equal(after.rows.length, 0, label + '：refused 不得在目标线上落行')
      seenReasons.add(result.reason)
    }
    assert.deepEqual([...seenReasons].sort(), ['hibernating', 'not-found', 'retired'], '三种拒绝的 reason 必须各不相同且是冻结枚举')
  } finally {
    await harness.close()
  }
})

test('(iii) hibernating 线即使仍持有效租约也必须 refused（拒绝优先于租约）', async () => {
  const harness = await boot()
  try {
    const result = await send(harness, 'to-hibernating', 'w7-iii-lease')
    assert.equal(result.delivery, 'refused')
    assert.equal(result.reason, 'hibernating')
    assert.equal(result.targetLeaseLive, true, '夹具里该线仍持本实例有效租约（用于证明 refused 优先）')
  } finally {
    await harness.close()
  }
})

// ---------------------------------------------------------------------------
// (iv) 同 idempotencyKey 并发两次：表内只有 1 行
//
// 用真并发子进程（各开一条 sqlite 连接）+ 第三方写锁屏障，见 test/helpers/send-race.js。
// 有 UNIQUE 约束时：一个成功、另一个 deduplicated=true 或抛可识别错误 => 1 行；
// 去掉 UNIQUE（R-W7-2）时：两个都成功、id 不同 => 2 行，本用例必红。
// ---------------------------------------------------------------------------
const RACE_CHILD = [
  "const { writeFileSync } = await import('node:fs')",
  "const { createPluginHarness } = await import(process.env.HARNESS_URL)",
  "const harness = createPluginHarness({ agentId: process.env.RACE_AGENT, lines: [{ label: 'manager', sessionId: 'sess-manager' }], liveSessions: ['sess-manager'] })",
  "const out = (payload) => writeFileSync(process.env.RACE_OUT, JSON.stringify(payload))",
  "try {",
  "  await harness.activate({ transport: 'sqlite', dbPath: process.env.RACE_DB, instanceId: process.env.RACE_INSTANCE, allowCreate: false, allowClaim: false, pollMs: 60000, leaseTtlMs: 600000, lines: [{ label: 'manager', sessionId: 'sess-manager' }], createFrom: 'manager' })",
  "} catch (error) {",
  "  out({ ok: false, phase: 'activate', code: String((error && error.code) || error), message: String((error && error.message) || error) })",
  "  await harness.close()",
  "  process.exit(1)",
  "}",
  "process.stdout.write('READY\\n')",
  "process.stdin.setEncoding('utf8')",
  "process.stdin.once('data', async () => {",
  "  try {",
  "    const result = await harness.tools.invoke('line_send', { to: process.env.RACE_TARGET, text: process.env.RACE_TEXT, idempotencyKey: process.env.RACE_KEY }, { agent: harness.agentFor('sess-manager') })",
  "    out({ ok: true, id: result.id, delivery: result.delivery, state: result.state, deduplicated: result.deduplicated === true })",
  "  } catch (error) {",
  "    out({ ok: false, phase: 'send', code: String((error && error.code) || error), message: String((error && error.message) || error) })",
  "  }",
  "  await harness.close()",
  "  process.exit(0)",
  "})",
  "process.stdin.resume()",
].join('\n')

test('(iv) 同 idempotencyKey 并发两次：表内只有 1 行（第二次 deduplicated 或可识别错误）', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpBase(), 'dsh-send-race-'))
  tmpDirs.push(dir)
  const dbPath = join(dir, 'race.db')
  const seedStore = new LineStore(dbPath)
  try {
    seedStore.acquire({ agentId: AGENT, line: 'race-target', sessionId: 'sess-race-target', instanceId: 'inst-race-other', ttlMs: 600_000 })
  } finally {
    seedStore.close()
  }

  const results = await raceConcurrentSends({
    dir,
    dbPath,
    count: 2,
    childCode: RACE_CHILD,
    env: {
      HARNESS_URL: pathToFileURL(join(TREE_ROOT, 'scripts', 'lib', 'plugin-harness.mjs')).href,
      RACE_AGENT: AGENT,
      RACE_INSTANCE: SELF,
      RACE_TARGET: 'race-target',
      RACE_TEXT: 'w7-race-text',
      RACE_KEY: 'w7-race-key',
    },
  })

  // 子进程本身不得因夹具问题失败（只有「可识别的唯一约束冲突」才允许）
  for (const result of results) {
    assert.notEqual(result.ok, 'NO_MARKER', 'race 子进程 ' + result.index + ' 未写结果：' + String(result.stderr ?? ''))
    assert.notEqual(result.phase, 'activate', 'race 子进程 ' + result.index + ' 激活失败：' + String(result.message ?? ''))
    if (result.ok === false) {
      const message = String(result.message ?? '')
      assert.ok(result.code === 'ERR_SQLITE_ERROR' || result.code === 'SQLITE_CONSTRAINT' || /constraint/i.test(message),
        '第二次并发只允许 deduplicated 或可识别的唯一约束错误，实际：' + JSON.stringify(result))
    }
  }

  // 先钉「表内只有 1 行」：这是判据 (iv) 的主句（R-W7-2 的转红点就在这里）。
  const store = new LineStore(dbPath)
  let landed
  try {
    const rows = store.db.prepare("SELECT id, state, to_line FROM messages WHERE idempotency_key = ?").all('caller:w7-race-key')
    assert.equal(rows.length, 1, '同 idempotencyKey 并发后表内必须只有 1 行，实际 ' + rows.length + ' 行：' + JSON.stringify(results))
    landed = rows[0]
    assert.equal(landed.state, 'queued', '并发去重后仍需是 queued（入队语义不变）')
    assert.equal(landed.to_line, 'race-target')
  } finally {
    store.close()
  }

  const successes = results.filter((result) => result.ok === true)
  assert.ok(successes.length >= 1, '至少有一个并发发送必须成功：' + JSON.stringify(results))
  assert.equal(new Set(successes.map((result) => result.id)).size, 1, '并发的成功发送必须指向同一行（不得出现两个不同 id）：' + JSON.stringify(successes))
  for (const result of successes) {
    assert.equal(result.id, landed.id)
    assert.ok(result.delivery === 'pending' || result.delivery === 'deferred', '成功发送必须带三态之一：' + JSON.stringify(result))
    assert.equal(result.state, 'queued')
  }
})

// ---------------------------------------------------------------------------
// 反向：正常模式下用元判据自动跑两个变异副本，断言 rc!=0 且含 '# fail [1-9]'。
// 子进程 env 必须 delete NODE_TEST_CONTEXT，否则 node:test 会把用例跳过（W6 已踩过）。
// ---------------------------------------------------------------------------
if (reverseMode === '') {
  for (const key of ['1', '2']) {
    test('W7 反向 ' + REVERSE_MUTATIONS[key].name + ' 后判据必须红', () => {
      const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
      const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 240_000,
        env: { ...baseEnv, DSH_SEND_DELIVERY_REVERSE: key },
      })
      const output = String(result.stdout ?? '') + String(result.stderr ?? '')
      assert.notEqual(result.status, 0, REVERSE_MUTATIONS[key].name + ' 竟然全绿 —— 判据对它不敏感，作废重写\n' + output)
      assert.match(output, /# fail [1-9]/, REVERSE_MUTATIONS[key].name + ' 应至少有一条断言失败\n' + output)
    })
  }
}
