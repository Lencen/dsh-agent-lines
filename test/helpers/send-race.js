/**
 * 并发去重夹具（W7/判据 (iv) 与 dedupe 扩充共用）。
 *
 * 为什么需要「第三方写锁屏障」：store.send({idempotencyKey}) 是「先 SELECT 再 INSERT」且不在事务里。
 * 两个进程要真的同时看到「表里还没有这一行」，就必须让两者的 INSERT 都卡在同一把写锁上；
 * 否则先到的进程会在后到者的 SELECT 之前就提交，天然变成顺序去重（实测窗口只有几十微秒，靠自然竞速不可复现）。
 *
 * 做法（真并发，不是人为 sleep 造结果）：
 *   1) 每个子进程先开自己的 sqlite 连接，打印 READY，然后等 stdin 的 go 令；
 *   2) 父进程用一条独立连接 BEGIN IMMEDIATE 持写锁 holdMs（WAL 下子进程的 SELECT 读不受影响）；
 *   3) 父进程发 go；子进程的 SELECT 看到空表，INSERT 排队等写锁；
 *   4) 父进程 COMMIT 释放写锁；两个 INSERT 才依次落地。
 *      -> messages.idempotency_key 有 UNIQUE 时只有一个能成功（另一个报 constraint failed），
 *         去掉 UNIQUE 时两行都会落地（R-W7-2 的转红点）。
 *
 * 子进程代码由调用方传入（工具层 / 存储层两种），env 里会被注入 RACE_DB / RACE_OUT。
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * @param {object} options
 * @param {string} options.dir       结果标记文件目录（调用方的临时目录）
 * @param {string} options.dbPath    sqlite 库路径
 * @param {number} [options.count]   并发子进程数（默认 2）
 * @param {string} options.childCode 子进程代码（`--input-type=module -e` 执行）
 * @param {object} [options.env]     额外环境变量
 * @param {number} [options.holdMs]  写锁持有时间（默认 1200ms）
 * @returns {Promise<Array<object>>} 每个子进程写出的结果（含 index）
 */
export async function raceConcurrentSends({ dir, dbPath, count = 2, childCode, env = {}, holdMs = 1200 }) {
  const jobs = []
  for (let i = 0; i < count; i++) {
    const out = join(dir, 'race-out-' + i + '.json')
    const child = spawn(process.execPath, ['--input-type=module', '-e', childCode], {
      env: { ...process.env, ...env, RACE_DB: dbPath, RACE_OUT: out },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child.stdin.on('error', () => { /* 子进程已退出时写 go 会 EPIPE，忽略 */ })
    let stdout = ''
    let stderr = ''
    let exited = false
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    const done = new Promise((resolve) => child.on('exit', (code) => { exited = true; resolve(code) }))
    jobs.push({ child, out, stdout: () => stdout, stderr: () => stderr, hasExited: () => exited, done })
  }

  let blocker = null
  let released = false
  try {
    // 等所有子进程把连接开好（READY）。开库本身就是写操作，必须早于写锁屏障。
    for (const job of jobs) {
      const deadline = Date.now() + 30_000
      while (!job.stdout().includes('READY')) {
        if (job.hasExited()) {
          const marker = existsSync(job.out) ? readFileSync(job.out, 'utf8') : '(no marker)'
          throw new Error('race 子进程在 READY 之前退出：marker=' + marker + ' stderr=' + job.stderr().slice(0, 2000))
        }
        if (Date.now() > deadline) throw new Error('race 子进程 30s 内未 READY：stdout=' + job.stdout() + ' stderr=' + job.stderr().slice(0, 2000))
        await sleep(5)
      }
    }
    blocker = new DatabaseSync(dbPath)
    blocker.exec('PRAGMA busy_timeout = 5000')
    blocker.exec('BEGIN IMMEDIATE')
    for (const job of jobs) job.child.stdin.write('go\n')
    await sleep(holdMs)
    blocker.exec('COMMIT')
    released = true
  } finally {
    if (blocker !== null) {
      if (!released) { try { blocker.exec('ROLLBACK') } catch { /* best effort */ } }
      try { blocker.close() } catch { /* best effort */ }
    }
    for (const job of jobs) job.child.stdin.end()
  }

  await Promise.all(jobs.map((job) => job.done))
  return jobs.map((job, index) => {
    if (!existsSync(job.out)) return { index, ok: 'NO_MARKER', stderr: job.stderr().slice(0, 2000) }
    return { index, ...JSON.parse(readFileSync(job.out, 'utf8')) }
  })
}
