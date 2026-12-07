import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { LineStore, SCHEMA_VERSION } from '../lib/store.js'

// 0.14.5 V5 —— 迁移只升不降（J-M5 / D30）+ 单事务（J-M6）。
// 正向：node --test test/migrations.test.js
// 判据：
//   M1 新建库 user_version === SCHEMA_VERSION
//   M2 旧库(SCHEMA_VERSION-1) 打开 -> 升到 SCHEMA_VERSION，数据仍在
//   M3 新库(SCHEMA_VERSION+1) 打开 -> user_version 保持 SCHEMA_VERSION+1（重点：旧版不得把新库降级）
//   J-M6 迁移中途失败 -> ROLLBACK：user_version 与建表/加列全部回退，不留半成品
const tmpDirs = []

function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

function tmpDir(label) {
  const dir = mkdtempSync(join(tmpBase(), 'dsh-migrations-' + label + '-'))
  tmpDirs.push(dir)
  return dir
}

const openRaw = (dbPath) => new DatabaseSync(dbPath)
const userVersion = (dbPath) => {
  const db = openRaw(dbPath)
  try { return Number(db.prepare('PRAGMA user_version').get().user_version) } finally { db.close() }
}
const setUserVersion = (dbPath, value) => {
  const db = openRaw(dbPath)
  try { db.exec('PRAGMA user_version = ' + value) } finally { db.close() }
}
const columnsOf = (dbPath, table) => {
  const db = openRaw(dbPath)
  try { return db.prepare('PRAGMA table_info(' + table + ')').all().map(column => column.name) } finally { db.close() }
}
const tableExists = (dbPath, table) => {
  const db = openRaw(dbPath)
  try { return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined } finally { db.close() }
}

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

test('M1 新建库 user_version === SCHEMA_VERSION', () => {
  const dir = tmpDir('m1')
  const dbPath = join(dir, 'fresh.db')
  const store = new LineStore(dbPath)
  try {
    assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION,
      'M1：新建库必须直接落在 SCHEMA_VERSION=' + SCHEMA_VERSION)
    assert.equal(store.db.prepare('PRAGMA user_version').get().user_version, 16, 'M1：B2 G12（D1013）SCHEMA_VERSION 升 16——prio 列 additive（NULL=NORMAL 不回填）')
  } finally { store.close() }
  assert.equal(userVersion(dbPath), SCHEMA_VERSION, 'M1：关闭后重读 user_version 仍应是 SCHEMA_VERSION')
})

test('M2 旧库(SCHEMA_VERSION-1) 打开后升到 SCHEMA_VERSION 且数据仍在', () => {
  const dir = tmpDir('m2')
  const dbPath = join(dir, 'old.db')
  const legacyVersion = SCHEMA_VERSION - 1
  {
    const store = new LineStore(dbPath)
    try { store.acquire({ agentId: 'agent-m2', line: 'manager', sessionId: 'sess-m2', instanceId: 'inst-m2', ttlMs: 60_000 }) } finally { store.close() }
    setUserVersion(dbPath, legacyVersion)
    assert.equal(userVersion(dbPath), legacyVersion, 'M2：夹具前置——库内版本必须先降到 ' + legacyVersion)
  }
  const reopened = new LineStore(dbPath)
  try {
    assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION,
      'M2：旧库打开后必须升到 SCHEMA_VERSION=' + SCHEMA_VERSION)
    assert.equal(reopened.getLine('agent-m2', 'manager')?.label, 'manager', 'M2：迁移不得丢数据')
  } finally { reopened.close() }
})

test('M3 新库(SCHEMA_VERSION+1) 打开后 user_version 保持 SCHEMA_VERSION+1（只升不降）', () => {
  const dir = tmpDir('m3')
  const dbPath = join(dir, 'newer.db')
  const newerVersion = SCHEMA_VERSION + 1
  {
    const store = new LineStore(dbPath)
    store.close()
  }
  // 夹具：把库伪装成"更新的代码写的"，并拆掉一张迁移必建的表。
  // 如果旧逻辑无条件迁移，这张表会被重建、user_version 会被写回 15。
  {
    const db = openRaw(dbPath)
    try {
      db.exec('DROP TABLE line_events')
      db.exec('PRAGMA user_version = ' + newerVersion)
    } finally { db.close() }
  }
  const reopened = new LineStore(dbPath) // 不得抛错
  try {
    assert.equal(reopened.db.prepare('PRAGMA user_version').get().user_version, newerVersion,
      'M3：库比代码新时不得写回 ' + SCHEMA_VERSION + '（被降级写入=违反 D30 only-up）')
  } finally { reopened.close() }
  assert.equal(userVersion(dbPath), newerVersion, 'M3：关闭后重读仍应是 ' + newerVersion)
  assert.equal(tableExists(dbPath, 'line_events'), false,
    'M3：版本比代码新时必须整体跳过迁移（line_events 不应被迁移重建）')
})

test('J-M6 迁移中途失败 -> ROLLBACK，user_version 与建表/加列都不留半成品', () => {
  const dir = tmpDir('m6')
  const dbPath = join(dir, 'half.db')
  const legacyVersion = SCHEMA_VERSION - 1
  // 手工造旧库：lines/messages 缺后续列；message 里放一条待回填的 window 键；
  // 一个 BEFORE UPDATE 触发器让"回填 dedupe_digest"这一步必定失败——失败点在全部 ALTER 之后，
  // 因此能证明加列也随 ROLLBACK 一起回退，而不只是没跑到。
  {
    const db = openRaw(dbPath)
    try {
      db.exec(`
        CREATE TABLE lines (
          line_id TEXT PRIMARY KEY,
          agent_id TEXT NOT NULL,
          label TEXT NOT NULL,
          session_id TEXT NOT NULL,
          instance_id TEXT,
          status TEXT NOT NULL DEFAULT 'offline',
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
          state TEXT NOT NULL,
          next_attempt_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TRIGGER j_m6_block_backfill BEFORE UPDATE ON messages
        BEGIN SELECT RAISE(ABORT, 'J-M6 injected backfill failure'); END;
      `)
      db.prepare(`INSERT INTO messages(id, idempotency_key, from_agent, from_line, from_session, to_agent, to_line, body, created_at, state)
        VALUES('m1', ?, 'agent-m6', 'manager', 'sess-m6', 'agent-m6', 'worker', 'legacy', 1, 'queued')`)
        .run('window:' + 'a'.repeat(64) + ':legacy')
      db.exec('PRAGMA user_version = ' + legacyVersion)
    } finally { db.close() }
  }

  assert.throws(() => new LineStore(dbPath), /J-M6 injected backfill failure/,
    'J-M6：迁移失败必须把原始异常抛出来（不得吞掉）')
  assert.equal(userVersion(dbPath), legacyVersion, 'J-M6：失败后 user_version 必须回退到 ' + legacyVersion)
  assert.equal(tableExists(dbPath, 'leases'), false, 'J-M6：事务内新建的 leases 表必须随 ROLLBACK 消失')
  assert.equal(columnsOf(dbPath, 'lines').includes('role'), false, 'J-M6：事务内新增的 lines.role 列必须随 ROLLBACK 消失')
  assert.equal(columnsOf(dbPath, 'messages').includes('root_message_id'), false, 'J-M6：事务内新增的 messages.root_message_id 列必须随 ROLLBACK 消失')
  assert.equal(columnsOf(dbPath, 'messages').includes('dedupe_digest'), false, 'J-M6：回填依赖的 messages.dedupe_digest 也必须回退')
  // 回滚后原库仍可被打开（故障点解除即可正常迁移）。
  {
    const db = openRaw(dbPath)
    try { db.exec('DROP TRIGGER j_m6_block_backfill') } finally { db.close() }
  }
  const repaired = new LineStore(dbPath)
  try {
    assert.equal(repaired.db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION, 'J-M6：故障解除后应能正常迁移到 SCHEMA_VERSION')
  } finally { repaired.close() }
})
