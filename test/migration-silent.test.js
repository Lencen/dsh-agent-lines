import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// W9 / m-migration（J-M1~M5）—— 0.14.4「零迁移口径」：不加列、不改 messages 表结构、不改 schema 指纹。
//
// 正向：node --test test/migration-silent.test.js
// 反向（全部在临时副本上改实现，仓库 lib/ 零改动）：
//   DSH_MIGRATION_REVERSE=1 node --test test/migration-silent.test.js
//     R-1 迁移块去掉 user_version 递增（保留 ALTER）-> (i) 与 (ii) 必红。
//   DSH_MIGRATION_REVERSE=3 node --test test/migration-silent.test.js
//     R-3 打开旧库时把 NULL 回填成 0 -> (iii) 必红。
//
// 工作单 W9-(ii) 要求「半迁移（ALTER 成功但 user_version 没增）可识别」。本仓 npm test 里没有这个探针；
// 唯一验收器 plugin-team/tools/verify-migrations.mjs 的 M3 属 Lead 工具，不在本仓。故 (ii) 只做
// 「静默证据」用例（证明打开即补戳、无事件），不冒充判据；该条如实登记为 0.14.4 不可满足，建议归
// 0.14.5 V5/M3。详见文件末的反向注册与本文件上方注释。
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const reverseMode = process.env.DSH_MIGRATION_REVERSE || ''
const tmpDirs = []

const AGENT = 'agent-mig'
const LEGACY_LINE = 'legacy-line'
const LEGACY_LINE_ID = AGENT + '#' + LEGACY_LINE

const REVERSE_MUTATIONS = {
  1: {
    name: 'R-1 迁移块去掉 user_version 递增（保留 ALTER）',
    from: "    this.db.exec('PRAGMA user_version = ' + SCHEMA_VERSION + ';')",
    to: '    // R-1 变异：user_version 递增被删除，ALTER 保留',
  },
  3: {
    name: 'R-3 打开旧库时把 NULL 回填成 0',
    from: "    this.db.exec('PRAGMA user_version = ' + SCHEMA_VERSION + ';')",
    to: "    this.db.exec('PRAGMA user_version = ' + SCHEMA_VERSION + ';')\n"
      + "    // R-3 变异：把 NULL 回填成 0（J-M3 的旧行为）\n"
      + "    this.db.exec('UPDATE lines SET last_seen = 0 WHERE last_seen IS NULL')\n"
      + "    this.db.exec('UPDATE messages SET attempts = 0 WHERE attempts IS NULL')",
  },
}

function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

function newDir() {
  const dir = mkdtempSync(join(tmpBase(), 'dsh-migration-'))
  tmpDirs.push(dir)
  return dir
}

async function loadStore() {
  if (reverseMode === '') return (await import('../lib/store.js')).LineStore
  const mutation = REVERSE_MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_MIGRATION_REVERSE=' + reverseMode)
  const dir = newDir()
  cpSync(join(root, 'lib'), join(dir, 'lib'), { recursive: true })
  const file = join(dir, 'lib', 'store.js')
  const source = readFileSync(file, 'utf8')
  assert.equal(source.split(mutation.from).length - 1, 1, '反向变异点（' + mutation.name + '）未唯一命中')
  writeFileSync(file, source.replace(mutation.from, mutation.to))
  return (await import(pathToFileURL(file).href)).LineStore
}

const LineStore = await loadStore()

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

/** v0.8.1 的真实旧库 schema（user_version=13，messages 没有 dedupe_digest / protocol_version）。 */
const SCHEMA_V13 = `
CREATE TABLE lines (
  line_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  label TEXT NOT NULL,
  role TEXT,
  title TEXT,
  created_by TEXT,
  session_id TEXT NOT NULL,
  instance_id TEXT,
  status TEXT NOT NULL DEFAULT 'offline',
  lifecycle TEXT NOT NULL DEFAULT 'active',
  generation INTEGER NOT NULL DEFAULT 1,
  rebind_at INTEGER,
  rebind_from TEXT,
  last_seen INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(agent_id, label)
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  from_agent TEXT NOT NULL,
  from_line TEXT NOT NULL,
  from_session TEXT NOT NULL,
  to_agent TEXT NOT NULL,
  to_line TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  reply_to TEXT,
  root_message_id TEXT,
  hop INTEGER NOT NULL DEFAULT 0,
  no_reply INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'info',
  cc_manager INTEGER NOT NULL DEFAULT 0,
  approval_state TEXT,
  task_ref TEXT,
  parent_task_ref TEXT,
  task_scope TEXT,
  subteam_policy TEXT,
  max_members INTEGER,
  approved_by TEXT,
  approved_at INTEGER,
  state TEXT NOT NULL,
  claimed_by TEXT,
  claimed_at INTEGER,
  delivered_at INTEGER,
  acked_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS messages_to_state ON messages(to_agent, to_line, state, next_attempt_at, created_at);
CREATE INDEX IF NOT EXISTS messages_from ON messages(from_line, created_at);
`

/**
 * 生成真实形态的旧库（v13）：1 条 line 行 + 2 条 message 行。
 * halfMigration=true 时先手工执行「ALTER 成功」的两列，再把 user_version 留在 13，
 * 用来模拟「列已加、版本没增」的半迁移。
 */
function createLegacyV13(dir, { halfMigration = false } = {}) {
  const dbPath = join(dir, halfMigration ? 'half-migrated.db' : 'legacy-v13.db')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(SCHEMA_V13)
    if (halfMigration) {
      db.exec('ALTER TABLE messages ADD COLUMN dedupe_digest TEXT')
      db.exec("ALTER TABLE messages ADD COLUMN protocol_version TEXT NOT NULL DEFAULT '0.3'")
    }
    db.exec('PRAGMA user_version = 13;')
    const now = 1_700_000_000_000
    db.prepare(`INSERT INTO lines(line_id, agent_id, label, role, session_id, instance_id, status, lifecycle, generation, last_seen, created_at)
      VALUES(?, ?, ?, ?, ?, ?, 'online', 'active', 1, ?, ?)`)
      .run(LEGACY_LINE_ID, AGENT, LEGACY_LINE, '执行', 'sess-legacy', 'inst-old', 0, now)
    const insert = db.prepare(`INSERT INTO messages(id, idempotency_key, from_agent, from_line, from_session, to_agent, to_line, body, created_at, state, attempts, next_attempt_at)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, 0)`)
    insert.run('msg_legacy_0000000000000000000000000001', 'caller:legacy:1', AGENT, 'manager', 'sess-manager', AGENT, LEGACY_LINE, 'old message one', now)
    insert.run('msg_legacy_0000000000000000000000000002', 'caller:legacy:2', AGENT, 'manager', 'sess-manager', AGENT, LEGACY_LINE, 'old message two', now + 1)
  } finally {
    db.close()
  }
  return { dbPath }
}

/** 打开一个只读连接拍快照：user_version、两表 table_info、sqlite_master、行数。 */
function snapshot(dbPath) {
  const db = new DatabaseSync(dbPath)
  try {
    return {
      userVersion: Number(db.prepare('PRAGMA user_version').get().user_version),
      linesColumns: db.prepare('PRAGMA table_info(lines)').all(),
      messagesColumns: db.prepare('PRAGMA table_info(messages)').all(),
      schemaSql: db.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').all(),
      lineRows: Number(db.prepare('SELECT COUNT(*) AS n FROM lines').get().n),
      messageRows: Number(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n),
    }
  } finally {
    db.close()
  }
}

/** 在构造 LineStore 时记录所有 exec SQL，用来数「这一次打开执行了几条 ALTER」。 */
function withExecLog(fn) {
  const native = DatabaseSync.prototype.exec
  const log = []
  DatabaseSync.prototype.exec = function patchedExec(sql, ...rest) {
    log.push(String(sql))
    return native.call(this, sql, ...rest)
  }
  try {
    return { value: fn(), log }
  } finally {
    DatabaseSync.prototype.exec = native
  }
}

function altersIn(log) {
  return log.filter(sql => /^s*ALTER TABLE/.test(sql))
}

/** 从当前实现导出 lines / messages 建表语句，再把两个字段改成可空，用于造 NULL 与 0 两行。 */
function nullableSchema() {
  const store = new LineStore(':memory:')
  try {
    return store.db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name IN ('lines', 'messages', 'leases')").all()
  } finally {
    store.close()
  }
}

function createNullZeroFixture(dir) {
  const dbPath = join(dir, 'null-zero.db')
  const db = new DatabaseSync(dbPath)
  try {
    for (const row of nullableSchema()) {
      let sql = row.sql
      if (row.name === 'lines') {
        assert.equal(sql.includes('last_seen INTEGER NOT NULL DEFAULT 0'), true, 'lines.last_seen 的 NOT NULL 定义未命中')
        sql = sql.replace('last_seen INTEGER NOT NULL DEFAULT 0', 'last_seen INTEGER')
      }
      if (row.name === 'messages') {
        assert.equal(sql.includes('attempts INTEGER NOT NULL DEFAULT 0'), true, 'messages.attempts 的 NOT NULL 定义未命中')
        sql = sql.replace('attempts INTEGER NOT NULL DEFAULT 0', 'attempts INTEGER')
      }
      db.exec(sql)
    }
    db.exec('PRAGMA user_version = 15;')
    const now = 1_700_000_100_000
    const insertLine = db.prepare(`INSERT INTO lines(line_id, agent_id, label, session_id, instance_id, status, lifecycle, generation, last_seen, created_at)
      VALUES(?, ?, ?, ?, ?, 'online', 'active', 1, ?, ?)`)
    insertLine.run(AGENT + '#null-line', AGENT, 'null-line', 'sess-null', 'inst-null', null, now)
    insertLine.run(AGENT + '#zero-line', AGENT, 'zero-line', 'sess-zero', 'inst-zero', 0, now)
    const insertMessage = db.prepare(`INSERT INTO messages(id, idempotency_key, from_agent, from_line, from_session, to_agent, to_line, body, created_at, state, attempts, next_attempt_at)
      VALUES(?, ?, ?, 'manager', 'sess-manager', ?, ?, ?, ?, 'queued', ?, 0)`)
    insertMessage.run('msg_null_000000000000000000000000000001', 'caller:nullzero:1', AGENT, AGENT, 'null-line', 'null attempts row', now, null)
    insertMessage.run('msg_zero_000000000000000000000000000001', 'caller:nullzero:2', AGENT, AGENT, 'zero-line', 'zero attempts row', now, 0)
  } finally {
    db.close()
  }
  return { dbPath }
}

test('(i) 旧库(v13)首次打开：ALTER 补齐 3 列且 user_version 13→16，旧行不丢', () => {
  const dir = newDir()
  const { dbPath } = createLegacyV13(dir)
  const before = snapshot(dbPath)
  assert.equal(before.userVersion, 13, '夹具必须是旧版本 13')
  assert.equal(before.lineRows, 1, '夹具必须有 1 条旧 line 行')
  assert.equal(before.messageRows, 2, '夹具必须有 2 条旧 message 行')
  assert.equal(before.messagesColumns.some(column => column.name === 'dedupe_digest'), false, '旧库夹具不得预先带 dedupe_digest')
  assert.equal(before.messagesColumns.some(column => column.name === 'protocol_version'), false, '旧库夹具不得预先带 protocol_version')

  const run = withExecLog(() => new LineStore(dbPath))
  const store = run.value
  try {
    const alters = altersIn(run.log)
    // B2（0.15.2 G12）：v13→v16 需补 3 列——dedupe_digest、prio（additive，NULL=NORMAL）、protocol_version（顺序即迁移块书写顺序）。
    assert.equal(alters.length, 3, '首次打开必须恰好执行 3 条 ALTER（dedupe_digest / prio / protocol_version），实际=' + JSON.stringify(alters.map(sql => sql.trim())))
    assert.match(alters[0], /ADD COLUMN dedupe_digest TEXT/, '第一条 ALTER 必须是 dedupe_digest')
    assert.match(alters[1], /ADD COLUMN prio TEXT/, '第二条 ALTER 必须是 prio（G12 additive，不带 NOT NULL、不回填）')  // B2 0.15.2
    assert.match(alters[2], /ADD COLUMN protocol_version TEXT NOT NULL DEFAULT '0.3'/, '第三条 ALTER 必须是 protocol_version')

    const after = snapshot(dbPath)
    assert.equal(after.userVersion, 16, '迁移后 user_version 必须为 16（B2 G12 SCHEMA_VERSION），实际=' + after.userVersion)
    assert.equal(after.messagesColumns.some(column => column.name === 'dedupe_digest'), true, '迁移后必须补上 dedupe_digest')
    assert.equal(after.messagesColumns.some(column => column.name === 'protocol_version'), true, '迁移后必须补上 protocol_version')
    assert.equal(after.messagesColumns.some(column => column.name === 'prio'), true, '迁移后必须补上 prio（G12）')
    assert.equal(after.lineRows, before.lineRows, '迁移不得丢 line 行')
    assert.equal(after.messageRows, before.messageRows, '迁移不得丢 message 行')

    const line = store.getLine(AGENT, LEGACY_LINE)
    assert.ok(line, '旧 line 行仍必须可读')
    assert.equal(line.session_id, 'sess-legacy', '旧 line 的 session_id 必须保留')
    const first = store.messageById('msg_legacy_0000000000000000000000000001')
    assert.equal(first.body, 'old message one', '旧 message 的 body 必须保留')
    assert.equal(first.protocol_version, '0.3', '补上的 protocol_version 必须回落到默认 0.3，不得伪造新版本')
  } finally {
    store.close()
  }
})

test('(i) 同一 db 再打开一次：0 条 ALTER、table_info/sqlite_master 快照不变、user_version 仍 16、行数不变', () => {
  const dir = newDir()
  const { dbPath } = createLegacyV13(dir)
  const first = new LineStore(dbPath)
  first.close()

  const migrated = snapshot(dbPath)
  assert.equal(migrated.userVersion, 16, '首次迁移后 user_version 必须为 16（B2 G12）')
  assert.equal(new Set(migrated.linesColumns.map(column => column.name)).size, migrated.linesColumns.length, 'lines 列名不得重复')
  assert.equal(new Set(migrated.messagesColumns.map(column => column.name)).size, migrated.messagesColumns.length, 'messages 列名不得重复')

  const run = withExecLog(() => new LineStore(dbPath))
  const second = run.value
  try {
    const reopened = snapshot(dbPath)
    assert.equal(altersIn(run.log).length, 0, '第二次打开不得再执行任何 ALTER，实际=' + JSON.stringify(altersIn(run.log).map(sql => sql.trim())))
    assert.equal(reopened.userVersion, 16, '第二次打开后 user_version 仍必须为 16，实际=' + reopened.userVersion)
    assert.deepEqual(reopened.linesColumns, migrated.linesColumns, '第二次打开后 lines table_info 快照必须不变')
    assert.deepEqual(reopened.messagesColumns, migrated.messagesColumns, '第二次打开后 messages table_info 快照必须不变')
    assert.deepEqual(reopened.schemaSql, migrated.schemaSql, '第二次打开后 sqlite_master 快照必须不变（ALTER 会改写建表 SQL）')
    assert.equal(reopened.lineRows, migrated.lineRows, '第二次打开后 line 行数必须不变')
    assert.equal(reopened.messageRows, migrated.messageRows, '第二次打开后 message 行数必须不变')
  } finally {
    second.close()
  }
})

test('(ii) 半迁移（ALTER 成功但 user_version 未增）在 0.14.4 仓内没有可跑探针（不可满足，归 0.14.5 V5/M3）', () => {
  const dir = newDir()
  const { dbPath } = createLegacyV13(dir, { halfMigration: true })
  const before = snapshot(dbPath)
  assert.equal(before.userVersion, 13, '半迁移夹具的版本必须停在 13')
  assert.equal(before.messagesColumns.some(column => column.name === 'dedupe_digest'), true, '半迁移夹具必须有「ALTER 已成功」的 dedupe_digest')
  assert.equal(before.messagesColumns.some(column => column.name === 'protocol_version'), true, '半迁移夹具必须有「ALTER 已成功」的 protocol_version')

  const store = new LineStore(dbPath)
  try {
    const after = snapshot(dbPath)
    // 现状证据：0.14.4 的迁移块只认「列在不在」，随后无条件写 15，缺口被直接抹平。
    assert.equal(after.userVersion, 16, '现状证据：打开即无条件补戳到 16，半迁移不会被报出来')
    const events = store.lineEvents({ agentId: AGENT, line: LEGACY_LINE, limit: 50 })
    assert.equal(events.length, 0, '现状证据：半迁移不产生任何 line_events（也没有 schema_migration）')
  } finally {
    store.close()
  }

  // 唯一能判 M3 的是 Lead 的 publish 外工具，不在本仓 npm test；这里只验证它确实不在本仓测试入口。
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.equal(String(pkg.scripts.test).includes('verify-migrations'), false, 'verify-migrations.mjs 不属于本仓 npm test（属 Lead 工具）')
})

test('(iii) last_seen/attempts 的 NULL 与 0 在读出与聚合里都不混同', () => {
  const dir = newDir()
  const { dbPath } = createNullZeroFixture(dir)
  const store = new LineStore(dbPath)
  try {
    const lines = store.listLines()
    const nullLine = lines.find(line => line.label === 'null-line')
    const zeroLine = lines.find(line => line.label === 'zero-line')
    assert.ok(nullLine, '缺少 null-line 夹具行')
    assert.ok(zeroLine, '缺少 zero-line 夹具行')
    assert.equal(nullLine.last_seen, null, 'last_seen 为 NULL 的行必须读成 null，不得被读成 0')
    assert.equal(zeroLine.last_seen, 0, 'last_seen 为 0 的行必须读成 0')
    assert.notStrictEqual(nullLine.last_seen, zeroLine.last_seen, 'NULL 与 0 不得被混同')
    assert.equal(Number(nullLine.pending), 1, 'NULL 行仍有 pending 消息，计数据此不得丢行')
    assert.equal(Number(zeroLine.pending), 1, '0 行仍有 pending 消息')

    const nullMessage = store.messagesForLine({ agentId: AGENT, line: 'null-line', limit: 10 })[0]
    const zeroMessage = store.messagesForLine({ agentId: AGENT, line: 'zero-line', limit: 10 })[0]
    assert.ok(nullMessage, '缺少 null attempts 的 message')
    assert.ok(zeroMessage, '缺少 zero attempts 的 message')
    assert.equal(nullMessage.attempts, null, 'attempts 为 NULL 的消息必须读成 null')
    assert.equal(zeroMessage.attempts, 0, 'attempts 为 0 的消息必须读成 0')
    assert.notStrictEqual(nullMessage.attempts, zeroMessage.attempts, 'NULL 与 0 的消息不得被混同')

    // 聚合口径：同一 SQL 聚合下，NULL 组的 SUM/MAX 是 NULL，0 组是 0，二者不得被合并成同一值。
    const messageAggregate = (line) => store.db.prepare(
      'SELECT SUM(attempts) AS total, MAX(attempts) AS max, COUNT(*) AS n FROM messages WHERE to_agent = ? AND to_line = ?',
    ).get(AGENT, line)
    const nullAgg = messageAggregate('null-line')
    const zeroAgg = messageAggregate('zero-line')
    assert.equal(nullAgg.total, null, 'NULL 组的 SUM(attempts) 必须是 NULL')
    assert.equal(zeroAgg.total, 0, '0 组的 SUM(attempts) 必须是 0')
    assert.equal(nullAgg.max, null, 'NULL 组的 MAX(attempts) 必须是 NULL')
    assert.equal(zeroAgg.max, 0, '0 组的 MAX(attempts) 必须是 0')
    assert.equal(Number(nullAgg.n), 1, 'COUNT(*) 必须把 NULL 行算进来')
    assert.equal(Number(zeroAgg.n), 1, 'COUNT(*) 必须把 0 行算进来')

    const lineAggregate = (label) => store.db.prepare(
      'SELECT SUM(last_seen) AS total, MAX(last_seen) AS max FROM lines WHERE label = ?',
    ).get(label)
    assert.equal(lineAggregate('null-line').total, null, 'NULL 组的 SUM(last_seen) 必须是 NULL')
    assert.equal(lineAggregate('zero-line').total, 0, '0 组的 SUM(last_seen) 必须是 0')

    const stats = store.messageStats({ agentId: AGENT })
    assert.equal(stats.total, 2, '消息计数必须把 NULL 与 0 两条都算进来（不丢行、不混算）')
  } finally {
    store.close()
  }
})

if (reverseMode === '') {
  for (const key of ['1', '3']) {
    test('W9 反向 ' + REVERSE_MUTATIONS[key].name + ' 后判据必须红', () => {
      const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
      const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
        cwd: root,
        encoding: 'utf8',
        timeout: 120_000,
        env: { ...baseEnv, DSH_MIGRATION_REVERSE: key },
      })
      const output = String(result.stdout ?? '') + String(result.stderr ?? '')
      assert.notEqual(result.status, 0, REVERSE_MUTATIONS[key].name + ' 竟然全绿 —— 判据对它不敏感，作废重写 ' + output)
      assert.match(output, /# fail [1-9]/, REVERSE_MUTATIONS[key].name + ' 应至少有一条断言失败 ' + output)
    })
  }
}
