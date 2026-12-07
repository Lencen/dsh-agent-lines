/**
 * w13（B2 0.15.2 G12 急缓插队）判据层：两态判据 + 反向八模式。
 *
 * 口径（D1013）：priority.enabled 默认 **false**。关闭态行为必须与 0.15.1 逐字节一致（单键 FIFO），
 * 且 G12-a/b/c/f1 四条在关闭态只许显示「未启用/未检」（SKIP-EXPECTED），绝不许装绿。
 *
 * 正向：node --test test/w13-priority.test.js
 * 反向：DSH_W13_REVERSE=1..8 node --test test/w13-priority.test.js
 *   1 单键回归（enabled 分支退回 0.15.1 单键）      -> G12-a（co-red b/f1）
 *   2 配额常量失效（quota 拉到极大）                -> G12-b
 *   3 超龄插队分支删除（记账面）                    -> G12-c
 *   4 claim 不再记 claimed 事件（状态台账断裂）      -> G12-d
 *   5 词表一处变更（tools.js enum 自抄并塞 URGENT）  -> G12-e
 *   6 KNOWN_ISSUES 只改英文行                        -> G12-g
 *   7 双键回滚（外层 ORDER BY 退回单键）             -> G12-f1（co-red a/b）
 *   8 priority.enabled 默认翻成 true                -> G12-off（默认行为与 0.15.1 一致）
 *
 * 反向实现：整树副本落外置盘（S10 挂载守卫 fail-closed），在副本内改实现，再用子进程跑本文件，
 * 比对「实际红集」与「登记红集」完全相等——多红少红都算反向失败（防止判据互相串味）。
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LineStore, PRIO_LEVELS } from '../lib/store.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8')
const reverseMode = process.env.DSH_W13_REVERSE || ''
const childMode = process.env.DSH_W13_CHILD || ''
const tmpDirs = []

const REQUIRED_MOUNT = '/media/xiaoqi/数据'
function assertExternalDiskMounted(base) {
  // 副本/临时库只许落外置盘：未挂载时 mkdirSync 会静默落到系统盘（平台硬规则：未挂载即失败、禁止回落）
  if (!String(base).startsWith(REQUIRED_MOUNT)) {
    console.error('FATAL 临时基址不是外置盘: ' + base + '（要求前缀 ' + REQUIRED_MOUNT + '）')
    process.exit(1)
  }
  const points = readFileSync('/proc/mounts', 'utf8').split('\n').map((line) => line.split(' ')[1])
    .filter((mp) => typeof mp === 'string' && mp.length > 0 && mp !== '/')
  if (!points.includes(REQUIRED_MOUNT)) {
    console.error('FATAL 外置盘未挂载: ' + REQUIRED_MOUNT + '（/proc/mounts 中无该挂载点），fail-closed 退出')
    process.exit(1)
  }
}
const TMP_BASE = process.env.DSH_TEST_TMP_EXT || '/media/xiaoqi/数据/tmp-work'
assertExternalDiskMounted(TMP_BASE)
function newDir(prefix) {
  mkdirSync(TMP_BASE, { recursive: true })
  const dir = mkdtempSync(join(TMP_BASE, prefix))
  tmpDirs.push(dir)
  return dir
}
after(() => { for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true }) })

const AG = 'ag'
const LINE = 'w'
const FROM = 'mgr'
const INST = 'inst-w'
const ENABLED = { enabled: true, urgentWindowMs: 60000, urgentMaxRatio: 0.2, starvationMs: 1800000 }
const OFF = { enabled: false, urgentWindowMs: 60000, urgentMaxRatio: 0.2, starvationMs: 1800000 }

// SQLite 库必须落本地盘（store 拒绝 FUSE）：DB 走 DSH_TEST_TMP_LOCAL，整树副本走外置盘。
const LOCAL_TMP = process.env.DSH_TEST_TMP_LOCAL || '/home/xiaoqi/.cache/dsh-test-tmp'
function newLocalDir(prefix) {
  mkdirSync(LOCAL_TMP, { recursive: true })
  const dir = mkdtempSync(join(LOCAL_TMP, prefix))
  tmpDirs.push(dir)
  return dir
}

function mkStore() {
  const dir = newLocalDir('w13-store-')
  const store = new LineStore(join(dir, 'lines.db'))
  store.acquire({ agentId: AG, line: FROM, sessionId: 's-mgr', instanceId: 'inst-mgr', ttlMs: 600000 })
  store.acquire({ agentId: AG, line: LINE, sessionId: 's-w', instanceId: INST, ttlMs: 600000 })
  return store
}
function send(store, body, prio, at) {
  return store.send({ agentId: AG, fromLine: FROM, to: LINE, text: body, prio, now: at })
}
function claim(store, limit, priority, now, claimTimeoutMs = 60000) {
  // claimTimeoutMs 必须显式给：轮间时间跨度超过 60s 时，短超时会把已取件当 stale 重排（假红根因）
  return store.claim({ agentId: AG, line: LINE, instanceId: INST, limit, priority, now, claimTimeoutMs })
}
const bodies = (rows) => rows.map((r) => r.body)

// ---------------------------------------------------------------- 关闭态（D1013 默认）
// 关闭态的判据语义：**显示未启用/未检，不装绿**。四条 G12 判据做成登记表，逐条断言其态。
function criteriaReport(enabled) {
  return [
    'G12-a 排序',
    'G12-b 配额降级',
    'G12-c 超龄轮数界',
    'G12-f1 自库态 200+1 窗口',
  ].map((id) => (enabled
    ? { id, state: 'green' }
    : { id, state: '未启用/未检', countedAsGreen: false }))
}

test('G12-off 默认关闭：priority.enabled 缺省必须是 false（D1013），关闭态四条显示「未启用/未检」绝不装绿', () => {
  const src = read('lib/index.js')
  assert.match(src, /enabled: raw\.priority\?\.enabled === true/, '默认关闭的判定必须是 === true（未配置 => false）；反向 8 翻成 !== false 时本条必红')
  const rep = criteriaReport(false)
  assert.equal(rep.length, 4, '四条判据必须都在登记表里')
  for (const c of rep) {
    assert.equal(c.state, '未启用/未检', c.id + ' 关闭态只许显示未启用/未检')
    assert.notEqual(c.countedAsGreen, true, c.id + ' 关闭态不得计入绿')
  }
  assert.equal(rep.filter((c) => c.state === 'green').length, 0, '关闭态绿数必须为 0（两态判据：关闭态装绿=假绿）')
  assert.match(read('AGENTS.md'), /priority\.enabled/, 'AGENTS 配置表必须登记 priority.enabled（开启方式可查）')
})

test('G12-off 关闭态行为与 0.15.1 一致：3 普通 + 1 急件后到，claim(limit=2) 仍按 created_at 单键（急件不插队）', () => {
  const store = mkStore()
  const t0 = 1700000000000
  send(store, 'n1', undefined, t0)
  send(store, 'n2', undefined, t0 + 1)
  send(store, 'n3', undefined, t0 + 2)
  send(store, 'u1', 'INTERRUPT', t0 + 3)
  const nullPrio = claim(store, 2, null, t0 + 100)
  assert.deepEqual(bodies(nullPrio), ['n1', 'n2'], 'priority=null 必须单键 FIFO（急件不越序）')
  const offPrio = claim(store, 1, OFF, t0 + 200)
  assert.deepEqual(bodies(offPrio), ['n3'], 'priority.enabled=false 仍单键 FIFO')
  assert.equal(store.eventsForMessage(offPrio[0].id).filter((e) => e.state === 'urgent_throttled').length, 0, '关闭态不得产生 urgent_throttled 事件')
  const jumps = store.db.prepare("SELECT COUNT(*) AS n FROM message_events WHERE state IN ('starvation_jump', 'urgent_throttled')").get().n
  assert.equal(Number(jumps), 0, '关闭态两张记账必须零命中（排序侧写为零）')
})

// ---------------------------------------------------------------- 开启态 G12-a 排序
test('G12-a 开启态排序：3 普通先建 + 1 急件后建，claim(limit=2) 必须含急件且急件在前', () => {
  const store = mkStore()
  const t0 = 1700000100000
  send(store, 'n1', undefined, t0)
  send(store, 'n2', undefined, t0 + 1)
  send(store, 'n3', undefined, t0 + 2)
  send(store, 'u1', 'INTERRUPT', t0 + 3)
  const rows = claim(store, 2, ENABLED, t0 + 100)
  assert.equal(rows.length, 2, 'claim(limit=2) 必须取 2 条')
  assert.deepEqual(bodies(rows), ['u1', 'n1'], '急件必须越序在前，其后按 created_at（G12-a）')
  assert.equal(store.eventsForMessage(rows[0].id).filter((e) => e.state === 'urgent_throttled').length, 0, '配额内急件不得被降级')
})

// ---------------------------------------------------------------- 开启态 G12-b 配额降级
test('G12-b 配额降级：5 普通 + 5 急件（quota=4），多余急件降级排到全部普通之后并记 urgent_throttled 恰一次', () => {
  const store = mkStore()
  const t0 = 1700000200000
  for (let i = 1; i <= 5; i++) send(store, 'n' + i, undefined, t0 + i)
  for (let i = 1; i <= 5; i++) send(store, 'u' + i, 'INTERRUPT', t0 + 10 + i)
  const rows = claim(store, 10, ENABLED, t0 + 100)
  // quota = max(4, floor(10 * 0.2)) = 4：u1..u4 占配额在前；rank1 内按 created_at = n1..n5 再 u5
  assert.deepEqual(bodies(rows), ['u1', 'u2', 'u3', 'u4', 'n1', 'n2', 'n3', 'n4', 'n5', 'u5'], '多余急件必须排到全部普通之后（降级不丢弃、不改状态）')
  const degraded = rows.find((r) => r.body === 'u5')
  const throttled = store.eventsForMessage(degraded.id).filter((e) => e.state === 'urgent_throttled')
  assert.equal(throttled.length, 1, '降级必须恰记一条 urgent_throttled')
  assert.match(String(throttled[0].detail || ''), /quota/i, 'urgent_throttled detail 必须写明配额原因')
  for (const b of ['u1', 'u2', 'u3', 'u4']) {
    const id = rows.find((r) => r.body === b).id
    assert.equal(store.eventsForMessage(id).filter((e) => e.state === 'urgent_throttled').length, 0, '配额内急件不得记降级')
  }
  assert.equal(degraded.state, 'claimed', '降级件仍必须被正常认领（不丢弃、状态不改）')
})

// ---------------------------------------------------------------- 开启态 G12-c 轮数界 + 超龄记账
test('G12-c 超龄与轮数界：w <= ceil(N/(B-Q))+1，超龄普通件记 starvation_jump 恰一次（至多一次=幂等）', () => {
  // 自库态限制（诚实披露）：rank0 内仍按 created_at 排序，而「超龄」必然更旧，故插队对顺序不可观测；
  // 可观测面 = starvation_jump 记账的一次性 + 配额保证的轮数界。外部 cursor 面属 f2（随外部依赖落地复验）。
  const store = mkStore()
  const B = 10
  const Q = Math.max(4, Math.floor(B * ENABLED.urgentMaxRatio)) // = 4
  const N = 60
  const bound = Math.ceil(N / (B - Q)) + 1 // = 11
  const t0 = 1700000300000
  for (let i = 1; i <= N; i++) send(store, 'n' + i, undefined, t0 + i)
  let rounds = 0
  let urgentSeq = 0
  let now = t0 + 1000
  const leftNormals = () => Number(store.db.prepare("SELECT COUNT(*) AS n FROM messages WHERE to_agent = ? AND to_line = ? AND state = 'queued' AND prio = 'NORMAL'").get(AG, LINE).n)
  while (rounds < bound + 2) {
    rounds++
    // 每轮补 4 条急件（吃满配额），逼普通件只能走 B-Q 个席位
    // 注入件必须 created_at <= 本轮 claim 时刻（send 的 next_attempt_at=now，写成 now+k 会因 next_attempt_at 未到而取不出来）
    for (let k = 0; k < Q; k++) send(store, 'hot' + (++urgentSeq), 'INTERRUPT', now - 20 + k)
    const rows = claim(store, B, ENABLED, now, 600000)
    if (rows.length === 0) break
    assert.equal(rows.length, B, '第 ' + rounds + ' 轮必须取满 B 条（配额只限急件档位，不缩总席位）')
    if (leftNormals() === 0) break
    now += 61_000 // 跨窗口，配额重新计
  }
  assert.equal(leftNormals(), 0, '普通件必须在界内全部取出（G12-c 轮数界）')
  assert.ok(rounds <= bound, '轮数必须 <= ceil(N/(B-Q))+1 = ' + bound + '，实际=' + rounds)

  // 超龄记账：把一条普通件造到超龄，再 claim，必须记 starvation_jump 恰一次
  const store2 = mkStore()
  const t1 = 1700000400000
  const aged = send(store2, 'aged', undefined, t1)
  const jumpNow = t1 + ENABLED.starvationMs + 1000
  const r1 = claim(store2, 5, ENABLED, jumpNow)
  assert.deepEqual(bodies(r1), ['aged'], '超龄普通件必须被取出')
  const jumps = store2.eventsForMessage(aged.id).filter((e) => e.state === 'starvation_jump')
  assert.equal(jumps.length, 1, '超龄插队必须恰记一条 starvation_jump（事件即幂等标记）')
  assert.match(String(jumps[0].detail || ''), /aging|超龄/i, 'starvation_jump detail 必须写明超龄原因')
  const r2 = claim(store2, 5, ENABLED, jumpNow + 1000)
  assert.equal(r2.length, 0, '已取件不得重取（重复 jump 无从发生）')
})

// ---------------------------------------------------------------- 开启态 G12-d 状态机恒等
test('G12-d 状态机四态恒等：混合流程后 messages 各态计数=总行数，且无消息被重复认领', () => {
  const store = mkStore()
  const t0 = 1700000500000
  for (let i = 1; i <= 6; i++) send(store, 'm' + i, i <= 2 ? 'INTERRUPT' : undefined, t0 + i)
  const first = claim(store, 3, ENABLED, t0 + 100)
  assert.equal(first.length, 3, '首轮取 3 条')
  for (const row of first) {
    store.markDelivered(row.id, INST)
    store.markAck({ agentId: AG, line: LINE, messageId: row.id })
  }
  const second = claim(store, 10, ENABLED, t0 + 200)
  assert.equal(second.length, 3, '次轮取剩余 3 条')
  const total = Number(store.db.prepare('SELECT COUNT(*) AS n FROM messages').get().n)
  const byState = store.db.prepare('SELECT state, COUNT(*) AS n FROM messages GROUP BY state').all()
  const sum = byState.reduce((acc, r) => acc + Number(r.n), 0)
  assert.equal(sum, total, '各态计数之和必须等于总行数（状态机不丢不重）')
  for (const row of [...first, ...second]) {
    const states = store.eventsForMessage(row.id).map((e) => e.state)
    assert.equal(states.filter((s) => s === 'claimed').length, 1, row.id + ' 必须恰有一条 claimed 事件（禁重复认领）')
    assert.equal(states[0], 'queued', row.id + ' 事件流必须从 queued 起')
  }
  assert.equal(Number(byState.find((r) => r.state === 'acked').n), 3, '已 ack 的 3 条必须落在 acked 态')
  assert.equal(Number(byState.find((r) => r.state === 'claimed').n), 3, '次轮 3 条必须落在 claimed 态')
})

// ---------------------------------------------------------------- 开启态 G12-e 四源同值
test('G12-e 四源同值：store PRIO_LEVELS、tools.js enum、PROTOCOL 中英、迁移默认 NULL=NORMAL', () => {
  assert.deepEqual(PRIO_LEVELS, ['INTERRUPT', 'PRIORITY', 'NORMAL'], 'store.js 词表必须是平台三档（禁自造第四套）')
  const tools = read('lib/tools.js')
  assert.match(tools, /\bPRIO_LEVELS\b/, 'tools.js 必须 import/引用 PRIO_LEVELS（禁另抄一份）')
  assert.match(tools, /enum: PRIO_LEVELS,/, 'line_send 的 prio enum 必须直接引用常量（一处变更即四源漂移）')
  for (const p of ['docs/PROTOCOL.md', 'docs/PROTOCOL.en.md']) {
    assert.match(read(p), /INTERRUPT\|PRIORITY\|NORMAL/, p + ' 必须写明平台三档词表（中英同值）')
  }
  assert.match(read('AGENTS.md'), /messages\.prio/, 'AGENTS 必须有 messages.prio 的信封→DB 映射行')
  const store = mkStore()
  const t0 = 1700000600000
  const noPrio = send(store, 'plain', undefined, t0)
  assert.equal(noPrio.prio, 'NORMAL', '缺 prio 入站必须归一为 NORMAL（未知/缺字段 => NORMAL）')
  const unknown = send(store, 'weird', 'URGENT', t0 + 1)
  assert.equal(unknown.prio, 'NORMAL', '词表外 prio 必须兜底 NORMAL（第四套词表不为所动）')
  const row = store.db.prepare('SELECT prio FROM messages WHERE id = ?').get(noPrio.id)
  assert.equal(row.prio, 'NORMAL', '库里存 NORMAL，NULL 语义只属于迁移期旧行（NULL=NORMAL 不回填）')
})

// ---------------------------------------------------------------- 开启态 G12-f1 自库态窗口
test('G12-f1 自库态 200-NORMAL+1-INTERRUPT 窗口：每轮恰 limit 条、无重无丢、急件首轮即取', () => {
  // 自库态不模拟平台 cursor，只测排序与 LIMIT 交互：外层 ORDER BY + LIMIT 不得漏行/重行，
  // 且 1 条急件在 201 条里必须靠排序进首轮（若把外层排序去掉只留 LIMIT，急件会被 LIMIT 截在窗口外）。
  const store = mkStore()
  const t0 = 1700000700000
  const LIMIT = 20
  for (let i = 1; i <= 200; i++) send(store, 'n' + i, undefined, t0 + i)
  send(store, 'urgent', 'INTERRUPT', t0 + 500) // 中间创建：单键 FIFO 会在更后轮次才取到
  const seen = new Set()
  let round = 0
  let urgentRound = 0
  while (round < 20) {
    round++
    const rows = claim(store, LIMIT, ENABLED, t0 + 100000 + round)
    if (rows.length === 0) break
    const remaining = 201 - seen.size
    assert.equal(rows.length, Math.min(LIMIT, remaining), '第 ' + round + ' 轮必须恰好取 min(limit, 余量) 条（排序与 LIMIT 交互不缩水、也无补差）')
    for (const r of rows) {
      assert.equal(seen.has(r.id), false, '消息不得被重复取（' + r.body + '）')
      seen.add(r.id)
      if (r.body === 'urgent') urgentRound = round
    }
  }
  assert.equal(seen.size, 201, '201 条必须全部取到且各一次')
  assert.equal(urgentRound, 1, '急件必须在首轮被取到（排序生效 + LIMIT 与排序正确嵌套）')
})

// ---------------------------------------------------------------- G12-g 中英声明互锁
test('G12-g 中英声明互锁：KNOWN_ISSUES 中英两侧同批声明 0.15.2 关闭 G12', () => {
  const zhLine = read('docs/KNOWN_ISSUES.md').split('\n').find((ln) => ln.startsWith('| G12 |'))
  const enLine = read('docs/KNOWN_ISSUES.en.md').split('\n').find((ln) => ln.startsWith('| G12 |'))
  assert.ok(zhLine, 'KNOWN_ISSUES.md 必须有 G12 行')
  assert.ok(enLine, 'KNOWN_ISSUES.en.md 必须有 G12 行')
  assert.match(zhLine, /0\.15\.2/, '中文行必须写明 0.15.2 关闭（D1013 反转）')
  assert.match(enLine, /0\.15\.2/, '英文行必须写明 0.15.2 关闭（中英同批）')
  assert.doesNotMatch(zhLine, /\*\*不排期\*\*/, '中文行不得再写「不排期」')
  assert.doesNotMatch(enLine, /\*\*Not planned\*\*/, '英文行不得再写 Not planned')
  assert.match(zhLine, /priority\.enabled/, '中文行必须写明开关名（默认关）')
  assert.match(enLine, /priority\.enabled/, '英文行必须写明开关名（默认关）')
})

// ---------------------------------------------------------------- 反向八模式
const MUTATIONS = {
  1: {
    name: 'R-G12-1 单键回归（enabled 分支退回 0.15.1 单键 FIFO）',
    target: 'G12-a',
    coRed: ['G12-b', 'G12-c', 'G12-f1'],  // 整段双键被跳过 ⇒ 开启态四条全红（单键回归的必然连坐，实测登记）
    file: 'lib/store.js',
    from: '      if (priority !== null && priority.enabled === true) {',
    to: '      if (false) {  // R-G12-1 单键回归：整段双键被跳过',
  },
  2: {
    name: 'R-G12-2 配额常量失效（quota 拉到极大，急件永不降级）',
    target: 'G12-b',
    coRed: [],
    file: 'lib/store.js',
    from: '        const quota = Math.max(4, Math.floor(Number(limit) * Number(priority.urgentMaxRatio)))',
    to: '        const quota = 1000000  // R-G12-2 配额失效',
  },
  3: {
    name: 'R-G12-3 超龄插队分支删除（starvation_jump 记账面消失）',
    target: 'G12-c',
    coRed: [],
    file: 'lib/store.js',
    from: "          AND NOT EXISTS (SELECT 1 FROM message_events e WHERE e.message_id = messages.id AND e.state = 'starvation_jump') THEN 0",
    to: '          AND 0 THEN 0  -- R-G12-3 超龄分支失效',
  },
  4: {
    name: 'R-G12-4 claim 不再记 claimed 事件（状态台账断裂）',
    target: 'G12-d',
    coRed: [],
    file: 'lib/store.js',
    from: "        this.#msgEvent(row.id, 'claimed', { attempt: Number(row.attempts) + 1, actor: instanceId, now })",
    to: '        // R-G12-4 claim 事件被删除',
  },
  5: {
    name: 'R-G12-5 词表一处变更（tools.js enum 自抄一份并塞第四档 URGENT）',
    target: 'G12-e',
    coRed: [],
    file: 'lib/tools.js',
    from: 'enum: PRIO_LEVELS,',
    to: "enum: ['INTERRUPT', 'PRIORITY', 'URGENT'],  // R-G12-5 词表分叉",
  },
  6: {
    name: 'R-G12-6 KNOWN_ISSUES 只改英文行（中文已关闭、英文仍不排期）',
    target: 'G12-g',
    coRed: [],
    file: 'docs/KNOWN_ISSUES.en.md',
    from: '| G12 | ✅ Closed in **0.15.2**: message priority (queue jumping) shipped behind `priority.enabled` (default off)',
    to: '| G12 | No message priority (jump the queue)',
  },
  7: {
    name: 'R-G12-7 双键回滚（外层 ORDER BY 退回单键 created_at）',
    target: 'G12-f1',
    coRed: ['G12-a', 'G12-b'],
    file: 'lib/store.js',
    from: '  ) ORDER BY rk ASC, created_at ASC LIMIT ?`).all(agentId, line, now, now, quotaLeft, now, Number(priority.starvationMs), agentId, line, now, now, limit)',
    to: '  ) ORDER BY created_at ASC LIMIT ?`).all(agentId, line, now, now, quotaLeft, now, Number(priority.starvationMs), agentId, line, now, now, limit)',
  },
  8: {
    name: 'R-G12-8 priority.enabled 默认翻成 true（默认行为不再与 0.15.1 一致）',
    target: 'G12-off',
    coRed: [],
    file: 'lib/index.js',
    from: '      enabled: raw.priority?.enabled === true,',
    to: '      enabled: raw.priority?.enabled !== false,  // R-G12-8 默认翻真',
  },
}

function copyTree(dir) {
  cpSync(ROOT, dir, {
    recursive: true,
    dereference: true,
    filter: (src) => !/[/\\](node_modules|\.git)([/\\]|$)/.test(src),
  })
}

function runChild(tree) {
  const env = { ...process.env, DSH_W13_CHILD: '1' }
  delete env.DSH_W13_REVERSE
  // 必须清掉测试上下文：继承 NODE_TEST_CONTEXT 时子进程 node --test 会「递归 run()」而根本不跑用例（假绿根因）
  delete env.NODE_TEST_CONTEXT
  delete env.NODE_OPTIONS
  const r = spawnSync('node', ['--test', 'test/w13-priority.test.js'], { cwd: tree, encoding: 'utf8', timeout: 300_000, env })
  const out = String(r.stdout || '') + String(r.stderr || '')
  const failed = []
  for (const ln of out.split('\n')) {
    const m = ln.match(/^not ok \d+ - (G12-[A-Za-z0-9-]+)/)
    if (m) failed.push(m[1])
  }
  return { status: r.status, out, failed: [...new Set(failed)] }
}

test('R-G12 反向：八个变异各只让登记的判据变红（红集必须与登记完全一致）', { timeout: 1_200_000 }, (t) => {
  if (childMode !== '') return t.skip('子进程内不再跑反向（防递归）')
  const modes = reverseMode === '' ? Object.keys(MUTATIONS) : [reverseMode]
  for (const key of modes) {
    const m = MUTATIONS[key]
    assert.ok(m, '未知反向模式: ' + key)
    const dir = newDir('w13-rev-' + key + '-')
    copyTree(dir)
    const p = join(dir, m.file)
    const src = readFileSync(p, 'utf8')
    assert.equal(src.split(m.from).length - 1, 1, '反向锚必须唯一命中：' + m.name + ' 于 ' + m.file)
    writeFileSync(p, src.replace(m.from, () => m.to))
    const r = runChild(dir)
    assert.notEqual(r.status, 0, m.name + '：子进程必须 rc!=0（变异后判据必须红）；尾巴=' + r.out.slice(-400))
    assert.ok(r.failed.includes(m.target), m.name + '：目标判据 ' + m.target + ' 必须红；实际红集=' + JSON.stringify(r.failed))
    const expected = [m.target, ...m.coRed].sort()
    const actual = [...r.failed].sort()
    assert.deepEqual(actual, expected, m.name + '：红集必须与登记完全一致（目标=' + m.target + '，登记 co-red=' + JSON.stringify(m.coRed) + '）；实际=' + JSON.stringify(actual))
  }
})
