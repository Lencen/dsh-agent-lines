import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LineStore } from '../lib/store.js'

// B2（D573）：LineStore 构造位透传 SQLite 选项 —— 四条约束各一测：
//   a) 默认行为不变（77 个现网调用点不带 opts）
//   b) 未知键 ⇒ SQLITE_OPTION_KEY_UNKNOWN（消息带 allowed=[readOnly]），且**不建库文件**
//   c) readOnly 真实生效：写入必须抛错（反向，不是「没报错就是只读」）
//   d) readOnly + 库不存在 ⇒ LINE_DB_MISSING_READONLY（自己抛，不靠引擎）且 created=false

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-opts-'))
  return { dir, db: join(dir, 'lines.db'), cleanup() { rmSync(dir, { recursive: true, force: true }) } }
}

test('a) 不带 opts：默认行为不变（可写、文件被创建）', () => {
  const t = tempDir()
  try {
    const store = new LineStore(t.db)
    try {
      assert.equal(store.readOnly, false)
      assert.equal(existsSync(t.db), true)
      // 真写一次，确认默认路径仍是可写的
      store.acquire({ agentId: 'agent-demo', line: 'frontend', sessionId: 's-1', instanceId: 'i-1', ttlMs: 30000 })
    } finally { store.close() }
  } finally { t.cleanup() }
})

test('b) 未知键：抛 SQLITE_OPTION_KEY_UNKNOWN 且不创建库文件（先校验后建库）', () => {
  const t = tempDir()
  try {
    assert.throws(
      () => new LineStore(t.db, { readOnly: true, bogus: 1 }),
      (err) => {
        assert.equal(err.code, 'SQLITE_OPTION_KEY_UNKNOWN')
        assert.match(err.message, /allowed=\[readOnly\]/)
        assert.deepEqual(err.detail.allowed, ['readOnly'])
        return true
      },
    )
    assert.equal(existsSync(t.db), false, '校验失败不得留下 db 文件')
  } finally { t.cleanup() }
})

test('c) readOnly 真实生效：写入抛错（反向证明只读）', () => {
  const t = tempDir()
  try {
    const writable = new LineStore(t.db)
    writable.close()
    const ro = new LineStore(t.db, { readOnly: true })
    try {
      assert.equal(ro.readOnly, true)
      // 读可以（只读连接上真实执行一次查询）
      assert.deepEqual(ro.countsByState({ agentId: 'agent-demo', line: 'frontend' }), {})
      // 写必须抛（引擎层 SQLITE_READONLY）
      assert.throws(() => ro.acquire({ agentId: 'agent-demo', line: 'frontend', sessionId: 's-2', instanceId: 'i-2', ttlMs: 30000 }))
    } finally { ro.close() }
  } finally { t.cleanup() }
})

test('d) readOnly + 库不存在：抛 LINE_DB_MISSING_READONLY，且不创建文件', () => {
  const t = tempDir()
  try {
    const missing = join(t.dir, 'nope', 'lines.db')
    assert.throws(
      () => new LineStore(missing, { readOnly: true }),
      (err) => {
        assert.equal(err.code, 'LINE_DB_MISSING_READONLY')
        assert.equal(err.detail.dbPath, missing)
        return true
      },
    )
    assert.equal(existsSync(missing), false, '只读打开不存在的库不得创建文件')
  } finally { t.cleanup() }
})

// e) 对齐 b1-copy 的第 5 例（D599 建议「两处各有一套测试」收编为一套）：
//    副本当年选了「自抛 SQLITE_READONLY_IN_MEMORY」，实测 node:sqlite 引擎层**自己就拒绝写入**
//    ⇒ 不需要新错误码（也不需要动错误码表 / D1 门禁），只需把「不静默降级为可写」钉成断言。
test('e) readOnly + :memory:：可打开，但写入必须抛错（引擎层拒绝，不静默降级为可写）', () => {
  const store = new LineStore(':memory:', { readOnly: true })
  try {
    assert.equal(store.readOnly, true)
    assert.throws(() => store.acquire({ agentId: 'agent-demo', line: 'frontend', sessionId: 's-3', instanceId: 'i-3', ttlMs: 30000 }))
  } finally { store.close() }
})
