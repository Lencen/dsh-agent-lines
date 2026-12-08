/**
 * Owner-process delivery loop.
 *
 * Only the DSH process that owns `config.sessionId` consumes its queue. The
 * loop never resolves another process's Session, which keeps DSH's per-Session
 * writer lock intact.
 */
import { formatEnvelope } from './protocol.js'

const RETRYABLE = new Set([
  'session/agent-busy',
  'session/conflict',
  'LINE_LEASE_LOST',
  'SQLITE_BUSY',
])

function errorCode(error) {
  return String(error?.code ?? error?.remoteCode ?? error?.name ?? '')
}

// P5：退避分档——session/agent-busy 走短退避（cap 默认 5000，config.busyBackoffMs 可覆盖），其余保持指数退避（cap 60000）。
function backoffMs(attempts, cap = 60_000) {
  return Math.min(cap, 1_000 * 2 ** Math.max(0, attempts - 1))
}

export class DeliveryLoop {
  #busySince = new Map()
  #lastHeartbeatOkAt = 0
  #heartbeatLastFailed = false
  #heartbeatSkipped = 0
  #g12ThrottleAlarmAt = 0
  constructor({ ctx, config, store, logger = ctx.logger }) {
    this.ctx = ctx
    this.config = config
    this.store = store
    this.logger = logger
    this.instanceId = config.instanceId
    this.timer = undefined
    this.current = Promise.resolve()
    this.stopping = false
    this.started = false
  }

  start() {
    if (this.started) return
    this.started = true
    this.stopping = false
    this.timer = setInterval(() => {
      this.current = this.current.then(() => this.tick()).catch(error => {
        this.logger?.warn?.('agent-lines: delivery tick failed: %s', String(error))
      })
    }, this.config.pollMs)
    this.timer.unref?.()
    this.current = this.tick().catch(error => {
      this.logger?.warn?.('agent-lines: initial delivery tick failed: %s', String(error))
    })
  }

  async stop() {
    if (!this.started) return
    this.stopping = true
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    await this.current.catch(() => {})
    try {
      this.store.release({ agentId: this.config.agentId, line: this.config.line, instanceId: this.instanceId })
    } catch (error) {
      this.logger?.warn?.('agent-lines: release lease failed: %s', String(error))
    }
    this.started = false
  }

  async tick() {
    if (this.stopping) return
    const { agentId, line, instanceId, leaseTtlMs, maxAttempts } = this.config
    // P6 心跳节流：距上次成功续约 < leaseTtlMs/3 ⇒ 跳过本 tick 心跳（计数出口）；
    // 失败必须每 tick 重试——节流不许吞错误（heartbeatLastFailed 时不节流）。
    const hbNow = Date.now()
    if (!this.#heartbeatLastFailed && hbNow - this.#lastHeartbeatOkAt < leaseTtlMs / 3) {
      this.#heartbeatSkipped++
      if (this.#heartbeatSkipped === 1 || this.#heartbeatSkipped % 20 === 0) this.logger?.info?.('agent-lines: heartbeat throttled (skipped=%d, leaseTtlMs=%d)', this.#heartbeatSkipped, leaseTtlMs)
    } else {
      try {
        this.store.heartbeat({ agentId, line, instanceId, ttlMs: leaseTtlMs })
        this.#lastHeartbeatOkAt = Date.now()
        this.#heartbeatLastFailed = false
      } catch (error) {
        this.#heartbeatLastFailed = true
        throw error
      }
    }
    const rows = this.store.claim({
      agentId,
      line,
      instanceId,
      limit: this.config.claimBatch,
      claimTimeoutMs: this.config.claimTimeoutMs,
      priority: this.config.priority ?? null,  // G12（B2 0.15.2 D1013）：null/未启用 ⇒ store 走 0.15.1 单键 FIFO 分支
    })
    // G12（§5.3③）：连续 ≥3 个 urgentWindowMs 窗口均有 urgent_throttled ⇒ 报一次警（每 line 每 leaseTtlMs 至多一条，同 index.js recordRestoreFailure 去重口径）。
    if (this.config.priority?.enabled === true) {
      const cw = this.store.urgentThrottledWindows({ agentId, line, windows: 3, urgentWindowMs: this.config.priority.urgentWindowMs })
      const alarmNow = Date.now()
      if (cw >= 3 && alarmNow - this.#g12ThrottleAlarmAt >= leaseTtlMs) {
        this.#g12ThrottleAlarmAt = alarmNow
        this.logger?.warn?.('agent-lines: G12 urgent quota throttled in %d consecutive windows (line=%s, urgentWindowMs=%d)', cw, line, this.config.priority.urgentWindowMs)
      }
    }
    for (const row of rows) {
      if (this.stopping) break
      await this.deliver(row, { agentId, line, instanceId, maxAttempts })
    }
  }

  async deliver(row, { agentId, line, instanceId, maxAttempts }) {
    const text = formatEnvelope(row)
    try {
      const signal = AbortSignal.timeout(this.config.deliveryTimeoutMs)
      await this.ctx.sessionController.prompt({
        requestId: row.id,
        sessionId: this.config.sessionId,
        mode: 'steer',
        content: [{ type: 'text', text }],
      }, signal)
      this.store.markDelivered(row.id, instanceId)
      this.#busySince.delete(row.id)
      this.logger?.info?.('agent-lines: delivered %s from %s#%s', row.id, row.from_agent, row.from_line)
    } catch (error) {
      const code = errorCode(error)
      const permanent = code === 'session/not-found' || code === 'LINE_NOT_FOUND'
      // P5：agent-busy 短退避（config.busyBackoffMs 默认 5000）+ 时间预算（config.busyRetryBudgetMs 默认 120000）。
      // 预算防负优化：短退避下 8 次重试 ≈27s 就 failed 比现状更易丢消息；预算内不得 terminal（P5-3）。
      const busyCap = Number(this.config.busyBackoffMs ?? 5_000)
      const busyBudget = Number(this.config.busyRetryBudgetMs ?? 120_000)
      if (code === 'session/agent-busy') {
        if (!this.#busySince.has(row.id)) this.#busySince.set(row.id, Date.now())
      } else {
        this.#busySince.delete(row.id)
      }
      const busyElapsed = code === 'session/agent-busy' ? Date.now() - (this.#busySince.get(row.id) ?? Date.now()) : 0
      const terminal = permanent || (code === 'session/agent-busy' && busyElapsed >= busyBudget) || row.attempts >= maxAttempts
      const nextAttemptAt = terminal ? undefined : Date.now() + backoffMs(row.attempts, code === 'session/agent-busy' ? busyCap : 60_000)
      this.store.markError(row.id, instanceId, `${code || 'error'}: ${error?.message ?? String(error)}`, {
        nextAttemptAt,
        maxAttempts,
      })
      this.logger?.warn?.('agent-lines: delivery %s failed (%s, attempt %d/%d)%s',
        row.id, code || 'error', row.attempts, maxAttempts, terminal ? ' terminal' : '')
    }
  }
}

export { backoffMs, errorCode, RETRYABLE }
