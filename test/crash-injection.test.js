import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { LineStore } from '../lib/store.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ITERATIONS = Number(process.env.CRASH_ITERATIONS ?? 100)

// 判据硬化（负载无关）：默认上界取实测冷启动 1.6-2.0s 的 7.5 倍；可用 CRASH_WAIT_MS 覆盖
const WAIT_MS = Number(process.env.CRASH_WAIT_MS ?? 15000)
const load1 = () => Number(readFileSync('/proc/loadavg', 'utf8').split(' ')[0])

async function waitFor(fn, timeoutMs = WAIT_MS) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true
    await new Promise(r => setTimeout(r, 3))
  }
  return false
}

test('kill -9 during delivery converges; no unexplained messages', { timeout: 180000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-crash-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  const childCode = [
    "const { LineStore } = await import('" + join(ROOT, 'lib/store.js').replace(/\\/g, '/') + "');",
    "import { writeFileSync } from 'node:fs';",
    "const s = new LineStore(process.env.CRASH_DB);",
    "const rows = s.claim({ agentId: 'agent-demo', line: 'backend', instanceId: 'i-b', limit: 1, claimTimeoutMs: 0 });",
    "writeFileSync(process.env.CRASH_MARKER, JSON.stringify(rows.map(r => r.id)));",
    "setTimeout(() => process.exit(0), 10000);",
  ].join('\n')

  try {
    store.acquire({ agentId: 'agent-demo', line: 'frontend', sessionId: 's-f', instanceId: 'i-f', ttlMs: 600000 })
    store.acquire({ agentId: 'agent-demo', line: 'backend', sessionId: 's-b', instanceId: 'i-b', ttlMs: 600000 })
    for (let i = 0; i < ITERATIONS; i++) {
      store.send({ agentId: 'agent-demo', fromLine: 'frontend', to: 'backend', text: 'crash-' + i })
    }

    for (let i = 0; i < ITERATIONS; i++) {
      const marker = join(dir, 'claim-' + i + '.json')
      const child = spawn(process.execPath, ['--input-type=module', '-e', childCode], {
        env: { ...process.env, CRASH_DB: dbPath, CRASH_MARKER: marker },
        stdio: 'ignore',
      })
      const exited = new Promise(resolveExit => child.on('exit', resolveExit))
      const claimed = await waitFor(() => existsSync(marker))
      child.kill('SIGKILL')
      await exited
      assert.ok(claimed, 'child ' + i + ' never claimed a message（等待上界 ' + WAIT_MS + 'ms 用尽；当次 load1=' + load1() + '）')
      // 模拟重启：下次 claim 会把超时的 claimed 重新排队
      store.claim({ agentId: 'agent-demo', line: 'backend', instanceId: 'i-b', limit: 1, claimTimeoutMs: 0 })
    }

    // 收尾：把剩余排队消息全部投递并 ack
    for (let guard = 0; guard < ITERATIONS * 3; guard++) {
      const rows = store.claim({ agentId: 'agent-demo', line: 'backend', instanceId: 'i-b', limit: 10, claimTimeoutMs: 0 })
      if (rows.length === 0) break
      for (const row of rows) {
        store.markDelivered(row.id, 'i-b')
        store.markAck({ agentId: 'agent-demo', line: 'backend', messageId: row.id })
      }
    }

    const all = store.messagesForLine({ agentId: 'agent-demo', line: 'backend', limit: ITERATIONS * 2 })
    assert.equal(all.length, ITERATIONS, 'messages lost or duplicated')
    const known = new Set(['queued', 'claimed', 'delivered', 'acked', 'failed', 'expired', 'pending_approval'])
    let unexplained = 0
    for (const row of all) {
      if (!known.has(row.state)) unexplained++
      const events = store.eventsForMessage(row.id)
      if (events.length === 0) unexplained++
    }
    assert.equal(unexplained, 0, 'unexplained messages: ' + unexplained)
    const remaining = all.filter(r => r.state !== 'acked')
    assert.equal(remaining.length, 0, 'not fully converged: ' + remaining.map(r => r.state).join(','))
    const counts = store.countsByState({ agentId: 'agent-demo', line: 'backend' })
    assert.equal(counts.acked, ITERATIONS)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
// ============================================================================
// W3 租约与 claim 互斥（J-C1 / J-C3）：进程级真并发
//
// 与 claim-tool.test.js 的分工：
//   claim-tool.test.js  两个实例（租约接管）/ 两个连接（worker_threads 同刻开跑）
//   本文件              两个子进程（各开一个 sqlite 连接）经 stdin 发令同刻开跑
//
// 线程/进程都用同一个 instanceId（同一逻辑实例的两个连接），因此都能通过 claim 里的
// 租约检查；抢的是 claim 事务本身 —— 只有 BEGIN IMMEDIATE + UPDATE ... WHERE state='queued'
// 同时成立，才能保证同一条消息只被取一次。断言一律落到表内行（attempts/claimed_by/事件），
// 不只断言返回值。
// ============================================================================

test('两个进程并发 claim 同一条消息只取一次，行数与状态计数守恒', { timeout: 120000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-lines-claim-race-'))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  const AGENT = 'agent-race'
  const LINE = 'backend'
  const INSTANCE = 'inst-race'
  const N = 60
  const t0 = Date.now()
  try {
    store.acquire({ agentId: AGENT, line: 'frontend', sessionId: 's-front', instanceId: 'inst-sender', ttlMs: 600000, now: t0 })
    store.acquire({ agentId: AGENT, line: LINE, sessionId: 's-race', instanceId: INSTANCE, ttlMs: 600000, now: t0 })
    const ids = []
    for (let i = 0; i < N; i++) ids.push(store.send({ agentId: AGENT, fromLine: 'frontend', to: LINE, text: 'race-' + i, now: t0 }).id)

    const countRows = () => Number(store.db.prepare('SELECT COUNT(*) AS n FROM messages').get().n)
    const countStates = () => {
      const counts = {}
      for (const row of store.db.prepare('SELECT state, COUNT(*) AS n FROM messages GROUP BY state').all()) counts[row.state] = Number(row.n)
      return counts
    }
    const sumCounts = (counts) => Object.values(counts).reduce((sum, n) => sum + n, 0)
    const beforeCounts = countStates()
    assert.deepEqual(beforeCounts, { queued: N }, '并发前必须全部 queued')
    assert.equal(countRows(), N)

    const storeUrl = pathToFileURL(join(ROOT, 'lib', 'store.js')).href
    // 子进程：等 stdin 的 go 令后，用 limit=1 反复 claim 直到取空；结果写 JSON 标记文件。
    // 循环上界用于让「重复认领」这类缺陷快速失败而不是挂死（正常上界远大于 N）。
    const childCode = [
      "const { writeFileSync } = await import('node:fs')",
      'const { LineStore } = await import(process.env.RACE_STORE)',
      'const store = new LineStore(process.env.RACE_DB)',
      'const got = []',
      'const finish = (payload, code) => { writeFileSync(process.env.RACE_OUT, JSON.stringify(payload)); store.close(); process.exit(code) }',
      "process.stdin.setEncoding('utf8')",
      "process.stdin.once('data', () => {",
      '  try {',
      '    for (;;) {',
      '      const rows = store.claim({ agentId: process.env.RACE_AGENT, line: process.env.RACE_LINE, instanceId: process.env.RACE_INSTANCE, limit: 1 })',
      '      if (rows.length === 0) break',
      "      for (const row of rows) got.push({ id: row.id, attempts: Number(row.attempts), claimedBy: row.claimed_by })",
      "      if (got.length > 200) throw new Error('claim 循环超过上界（疑似重复认领）')",
      '    }',
      '    finish({ ok: true, got }, 0)',
      '  } catch (error) {',
      "    finish({ ok: false, error: String((error && error.code) || error), got }, 1)",
      '  }',
      '})',
      'process.stdin.resume()',
    ].join('\n')

    const jobs = []
    for (let i = 0; i < 2; i++) {
      const marker = join(dir, 'race-' + i + '.json')
      const child = spawn(process.execPath, ['--input-type=module', '-e', childCode], {
        env: { ...process.env, RACE_DB: dbPath, RACE_OUT: marker, RACE_STORE: storeUrl, RACE_AGENT: AGENT, RACE_LINE: LINE, RACE_INSTANCE: INSTANCE },
        stdio: ['pipe', 'ignore', 'pipe'],
      })
      let stderr = ''
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => { stderr += chunk })
      const exited = new Promise((resolveExit) => child.on('exit', (code) => resolveExit({ code, stderr })))
      jobs.push({ child, marker, exited })
    }
    // 发令：两个子进程都已 spawn，同时往两条 stdin 写 go（管道会缓冲，子进程读到才开跑）
    for (const job of jobs) job.child.stdin.write('go\n')
    const outcomes = []
    for (const job of jobs) outcomes.push(await job.exited)

    const claims = []
    for (let i = 0; i < jobs.length; i++) {
      const outcome = outcomes[i]
      assert.equal(outcome.code, 0, '子进程 ' + i + ' 必须正常退出，stderr=' + outcome.stderr)
      assert.ok(existsSync(jobs[i].marker), '子进程 ' + i + ' 未写结果标记')
      const payload = JSON.parse(readFileSync(jobs[i].marker, 'utf8'))
      assert.equal(payload.ok, true, '子进程 ' + i + ' 的 claim 不得报错：' + (payload.error ?? ''))
      claims.push(...payload.got)
    }

    // (i) 返回值侧：同一条消息只出现一次
    assert.equal(claims.length, N, '两个进程取到的消息总数必须等于消息数（不丢不重）')
    assert.equal(new Set(claims.map(item => item.id)).size, N, '同一条消息不得被两个进程各取一次')
    assert.deepEqual(claims.map(item => item.id).sort(), ids.slice().sort())
    for (const item of claims) {
      assert.equal(item.claimedBy, INSTANCE)
      assert.equal(item.attempts, 1, '返回值 attempts 必须为 1：' + item.id)
    }

    // (ii) 表内行数 + 状态计数守恒
    const afterCounts = countStates()
    assert.equal(countRows(), N, '并发前后 messages 行数必须一致（不丢不重）')
    assert.deepEqual(afterCounts, { claimed: N }, '并发后必须全部且只迁移到 claimed')
    assert.equal(sumCounts(afterCounts), sumCounts(beforeCounts), 'queued+claimed+delivered+failed+expired 等状态计数合计必须守恒')

    const rows = store.messagesForLine({ agentId: AGENT, line: LINE, limit: N * 2 })
    assert.equal(rows.length, N)
    for (const row of rows) {
      assert.equal(row.state, 'claimed')
      assert.equal(row.claimed_by, INSTANCE, '表内 claimed_by 必须唯一：' + row.id)
      assert.equal(Number(row.attempts), 1, '并发下 attempts 必须仍为 1（重复认领会 >1）：' + row.id)
      const claimedEvents = store.eventsForMessage(row.id).filter(event => event.state === 'claimed')
      assert.equal(claimedEvents.length, 1, '并发下每条消息只允许一条 claimed 事件：' + row.id)
    }
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
