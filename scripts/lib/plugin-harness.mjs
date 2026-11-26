/**
 * plugin-harness.mjs — dsh-agent-lines 的「假 ctx」夹具（0.14.4 第 0 件）
 *
 * 目的：在不启动 DSH 宿主、不碰真实 ~/.dsh 数据的前提下，离线激活 lib/index.js 的
 * apply(ctx, rawConfig)，并拿到插件注册的模型工具（如 line_list）按名调用。
 *
 * 与真实契约对齐的三处（签名均从源码读出，不猜）：
 *   1) lib/index.js:123  export async function apply(ctx, rawConfig)
 *   2) lib/tools.js:277   live: agent.ctx.agents.get(line.session_id) !== undefined
 *   3) lib/tools.js:40-46 materializationOf: ctx.get('sessionProjections').snapshot(agent.session, ['sessionListMetadata'])
 *      -> { values: { sessionListMetadata: { blank: boolean } } }
 *      lib/tools.js:49-54 activityOf: snapshot(agent.session, ['sessionStats','tokenUsage'])
 *
 * 存储：transport 固定默认 'memory'（lib/store.js 的 in-memory SQLite），dbPath 只落在
 * 本夹具创建的临时目录里，绝不触碰 ~/.dsh/agent-lines/lines.db。
 *
 * 0.14.4 第 0 件的两个注入面（夹具侧，默认关闭；lib/ 源码零改动）：
 *
 *   ① 投递观测 —— 内存传输也能看见「投递一次且只一次」
 *      deliveries: Array<{messageId, sessionId, at, attempt, ok?, error?}>
 *      deliveryCount(messageId)                 已成功交付给 Session 的次数
 *      waitForDelivery(messageId, opts)         等到至少一次交付（超时 throw）
 *      assertDeliveredExactlyOnce(messageId)    不恰好一次即 throw（含 DB 侧交叉核对）
 *      dbDeliveryCount(messageId)               仅 transport='sqlite' 时可读 DB 的 delivered 事件；memory 返回 null
 *      观测点选在「插件调用了什么」：lib/delivery.js:88 ctx.sessionController.prompt({
 *      requestId: row.id, sessionId, mode: 'steer', ... })，requestId 就是 store.send 返回行的 id，
 *      因此一条消息可唯一定位（messageId 即 messages.id）。
 *
 *   ② 启动恢复注入（W4 用）
 *      createPluginHarness({ failAcquireFor: { line?, code?, times? } })
 *      在 apply() 的启动恢复 acquire 上抛指定错误（code 默认 'LINE_LEASE_LOST'，times 默认 Infinity）。
 *      只覆盖「恢复路径」：仅 activate() 窗口内生效，且只命中不在 config.lines 里的线
 *      （配置里的线走的是正常启动绑定路径，失败会让 activate 直接抛，不是 restore_failed）。
 *      times 控制注入次数；用尽后下一次 acquire 正常成功（可用于「先失败后自愈」）。
 *      实现：只在进程内临时包一层 node:sqlite 的 DatabaseSync.prototype.prepare，拦截 acquire 专用的
 *      leases upsert 语句，close() 复原；不改 lib/ 任何源码，默认关闭时连这层都不装。
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { format } from 'node:util'
import { apply as applyPlugin } from '../../lib/index.js'
import { lineId } from '../../lib/protocol.js'
import { LineStore } from '../../lib/store.js'

/**
 * 启动恢复注入的进程内接缝（只在某个夹具声明了 failAcquireFor 时安装，close() 复原）。
 *
 * 为什么选 node:sqlite 的 prepare：lib/index.js 的恢复路径直接用 store.acquire()，夹具拿不到 store
 * 实例；唯一不改生产源码、又能「只对恢复路径的 acquire」生效的缝，是 acquire 内部那条唯一的
 * leases upsert 语句（store.js:306，第一个参数就是 lineId）。抛错发生在事务里，#tx 会 ROLLBACK，
 * 不会留下半行数据（已实测）。
 */
const ACQUIRE_LEASE_WRITE = /INSERT INTO leases\(line_id, instance_id, expires_at, updated_at\)/
const ACQUIRE_SEAM = { injectors: new Set(), installed: false, nativePrepare: null }

function installAcquireSeam() {
  if (ACQUIRE_SEAM.installed) return
  ACQUIRE_SEAM.nativePrepare = DatabaseSync.prototype.prepare
  const nativePrepare = ACQUIRE_SEAM.nativePrepare
  DatabaseSync.prototype.prepare = function patchedPrepare(sql, ...rest) {
    const statement = nativePrepare.call(this, sql, ...rest)
    if (ACQUIRE_SEAM.injectors.size === 0 || typeof sql !== 'string' || !ACQUIRE_LEASE_WRITE.test(sql)) {
      return statement
    }
    return new Proxy(statement, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target)
        if (typeof value !== 'function') return value
        if (prop !== 'run') return value.bind(target)
        return (...args) => {
          for (const injector of ACQUIRE_SEAM.injectors) {
            const error = injector.intercept(args)
            if (error !== null) throw error
          }
          return value.apply(target, args)
        }
      },
    })
  }
  ACQUIRE_SEAM.installed = true
}

function removeAcquireSeamIfIdle() {
  if (!ACQUIRE_SEAM.installed || ACQUIRE_SEAM.injectors.size > 0) return
  DatabaseSync.prototype.prepare = ACQUIRE_SEAM.nativePrepare
  ACQUIRE_SEAM.nativePrepare = null
  ACQUIRE_SEAM.installed = false
}

const DEFAULT_LINES = Object.freeze([
  { label: 'manager', sessionId: 'sess-manager', role: '负责人' },
  { label: 'worker', sessionId: 'sess-worker', role: '执行' },
])

function plainLogger(sink) {
  const write = (level) => (...args) => {
    sink.push({ level, text: format(...args) })
  }
  return {
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    // Cordis logger 常见字段；插件只调用方法，补上形状即可。
    level: 'debug',
  }
}

/**
 * 构造「启动恢复 acquire 失败」注入器（见文件头 ②）。
 * 只命中 activate() 窗口内、不在 config.lines 里的线的 acquire —— 即 lib/index.js:823 的动态线恢复路径。
 */
function createAcquireInjector(spec, sink) {
  const settings = spec === true ? {} : spec
  if (settings === null || typeof settings !== 'object') {
    throw new TypeError('failAcquireFor must be an object: { line?, code?, times? }')
  }
  const code = String(settings.code ?? 'LINE_LEASE_LOST')
  const rawTimes = settings.times === undefined || settings.times === null ? Infinity : Number(settings.times)
  if (!(rawTimes === Infinity || (Number.isFinite(rawTimes) && rawTimes >= 0))) {
    throw new TypeError('failAcquireFor.times must be a non-negative number or Infinity, got ' + JSON.stringify(settings.times))
  }
  const wanted = settings.line === undefined || settings.line === null ? null : String(settings.line)
  return {
    armed: false,
    instanceId: null,
    targetLineId: null,
    excluded: new Set(),
    remaining: rawTimes,
    arm(merged) {
      this.instanceId = merged.instanceId
      this.excluded = new Set((merged.lines ?? []).map(line => lineId(merged.agentId, line.label)))
      this.targetLineId = wanted === null ? null : (wanted.includes('#') ? wanted : lineId(merged.agentId, wanted))
      this.armed = true
    },
    disarm() {
      this.armed = false
    },
    intercept(args) {
      if (!this.armed || this.remaining <= 0) return null
      const lineIdValue = String(args[0] ?? '')
      const instanceIdValue = String(args[1] ?? '')
      if (this.instanceId !== null && instanceIdValue !== this.instanceId) return null
      if (this.targetLineId !== null && lineIdValue !== this.targetLineId) return null
      if (this.excluded.has(lineIdValue)) return null
      if (this.remaining !== Infinity) this.remaining -= 1
      const error = new Error('harness: injected acquire failure for ' + lineIdValue)
      error.name = 'LineError'
      error.code = code
      error.detail = {
        line: lineIdValue,
        instanceId: instanceIdValue,
        holder: 'harness-injected',
        expiresAt: Number(args[2]) || null,
        injectedBy: 'plugin-harness.failAcquireFor',
      }
      sink.push({ lineId: lineIdValue, code, at: Date.now() })
      return error
    },
  }
}

/**
 * 创建一个假 ctx（未 activate 前只是空壳；apply 后由插件填充）。
 * @param {object} [options]
 * @param {Array<{label:string,sessionId:string,role?:string,title?:string}>} [options.lines]
 * @param {string[]} [options.liveSessions] 默认只有第一条线的 Session 在本进程活着
 * @param {'live'|'dead'|'always'|Function} [options.agentsGet]
 *        'live'   = 只有 liveSessions 里的 id 返回 agent（默认；其余返回 undefined）
 *        'dead'   = 恒返回 undefined（模拟会话都不在本进程）
 *        'always' = 恒返回一个假 agent（反向夹具：让 live 永远为 true）
 *        Function = 自定义 (sessionId) => agent | undefined
 * @param {string} [options.tmpBase] 临时目录父目录；默认 env.DSH_PLUGIN_HARNESS_TMP 或 os.tmpdir()
 * @param {object} [options.projections] 覆盖默认的 sessionProjections 假实现
 * @param {object} [options.sessionController] 覆盖默认 sessionController（其 prompt 会被观测层包一层，返回值不变）
 * @param {false|{line?:string,code?:string,times?:number|Infinity}} [options.failAcquireFor]
 *        启动恢复注入面（默认关闭）。见文件头 ②：只影响 activate() 窗口内、不在 config.lines 里的线的 acquire。
 */
export function createPluginHarness(options = {}) {
  const lines = Array.isArray(options.lines) && options.lines.length > 0
    ? options.lines.map((line) => ({ ...line }))
    : DEFAULT_LINES.map((line) => ({ ...line }))
  const primarySessionId = lines[0].sessionId
  const liveSessions = new Set(options.liveSessions ?? [primarySessionId])
  const agentsGetMode = options.agentsGet ?? 'live'
  const tmpBase = options.tmpBase || process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
  mkdirSync(tmpBase, { recursive: true })
  const tmpDir = mkdtempSync(join(tmpBase, 'dsh-agent-lines-harness-'))
  const dbPath = join(tmpDir, 'lines.db')

  const logEntries = []
  const logger = plainLogger(logEntries)
  const agentsGetCalls = []
  const snapshotCalls = []
  const promptCalls = []
  const renameCalls = []
  const createCalls = []
  // 注入面 ①：投递观测（插件调用 sessionController.prompt 的行为，不依赖 DB）
  const deliveries = []
  const deliveryAttempts = new Map()
  // 注入面 ②：启动恢复 acquire 的注入记录
  const restoreAcquireFailures = []
  const events = new Map()
  const effectDisposers = []
  const toolDefs = new Map()
  const proposers = new Map()

  let closed = false

  const ctx = {
    logger,
    // Cordis 的 ctx.get(name, fallback?)：按名取服务，缺省返回 fallback。
    get(name, fallback) {
      if (name === 'sessionProjections') return projections
      if (name === 'sessionPersistence') return options.sessionPersistence
      if (name === 'workspaceRegistry') return options.workspaceRegistry
      if (name === 'agentTeams') return options.agentTeams ?? fallback
      if (name === 'tools') return tools
      if (name === 'agents') return agents
      return fallback
    },
    on(event, listener) {
      if (!events.has(event)) events.set(event, new Set())
      const set = events.get(event)
      set.add(listener)
      return () => set.delete(listener)
    },
    effect(fn) {
      if (typeof fn !== 'function') throw new TypeError('ctx.effect requires a function')
      const disposer = fn()
      if (typeof disposer === 'function') effectDisposers.push(disposer)
      return disposer
    },
    emit(event, payload) {
      const set = events.get(event)
      if (set === undefined) return
      for (const listener of [...set]) listener(payload)
    },
  }

  const agents = {
    get(sessionId) {
      const id = String(sessionId ?? '')
      agentsGetCalls.push(id)
      if (typeof agentsGetMode === 'function') return agentsGetMode(id, agentFor)
      if (agentsGetMode === 'dead') return undefined
      if (agentsGetMode === 'always') return agentFor(id)
      return liveSessions.has(id) ? agentFor(id) : undefined
    },
    list() {
      return [...liveSessions].map((id) => agentFor(id))
    },
    roots() {
      return [...liveSessions].map((id) => agentFor(id))
    },
  }

  const agentCache = new Map()
  function agentFor(sessionId) {
    const id = String(sessionId)
    if (!agentCache.has(id)) {
      agentCache.set(id, {
        id,
        session: { id, header: { cwd: process.cwd() } },
        ctx,
      })
    }
    return agentCache.get(id)
  }

  const projections = options.projections ?? {
    snapshot(session, keys = []) {
      snapshotCalls.push({ sessionId: session?.id, keys: [...keys] })
      const values = {}
      for (const key of keys) {
        if (key === 'sessionListMetadata') values[key] = { blank: false, title: 'harness-' + String(session?.id) }
        else if (key === 'sessionStats') values[key] = { turns: 1, steps: 2, decodeTokens: 42 }
        else if (key === 'tokenUsage') values[key] = { outputTokens: 42, uncachedInputTokens: 7, cacheReadTokens: 3, cacheWriteTokens: 0 }
        else values[key] = {}
      }
      return { values }
    },
  }

  const sessionController = options.sessionController ?? {
    async prompt(request, signal) {
      promptCalls.push({ request, signal })
      return { ok: true }
    },
    async rename(args) {
      renameCalls.push(args)
      return { ok: true }
    },
    async create(args) {
      createCalls.push(args)
      const sessionId = 'created-' + (createCalls.length + 1)
      liveSessions.add(sessionId)
      return { sessionId }
    },
  }

  // 注入面 ①：观测「插件把哪条消息投给了哪个 Session」。
  // 缝在 lib/delivery.js:88 的 ctx.sessionController.prompt({requestId, sessionId, ...}) —— requestId 即消息 id。
  let deliveryObservationAvailable = false
  if (typeof sessionController.prompt === 'function') {
    const promptImpl = sessionController.prompt
    try {
      sessionController.prompt = async function instrumentedPrompt(request, signal) {
        const at = Date.now()
        const messageId = request?.requestId === undefined || request?.requestId === null ? null : String(request.requestId)
        const sessionId = request?.sessionId === undefined || request?.sessionId === null ? null : String(request.sessionId)
        const attempt = (deliveryAttempts.get(messageId) ?? 0) + 1
        deliveryAttempts.set(messageId, attempt)
        try {
          const value = await promptImpl.call(this, request, signal)
          deliveries.push({ messageId, sessionId, at, attempt })
          return value
        } catch (error) {
          deliveries.push({ messageId, sessionId, at, attempt, ok: false, error: String(error?.code ?? error?.message ?? error) })
          throw error
        }
      }
      deliveryObservationAvailable = true
    } catch (error) {
      // 不可写就明说：投递观测不可用必须让判据红，而不是静默恒 0。
      logEntries.push({ level: 'warn', text: 'harness: cannot instrument sessionController.prompt: ' + String(error) })
    }
  }

  // 注入面 ②：启动恢复 acquire 注入（默认关闭；只在声明了 failAcquireFor 时才安装进程内接缝）
  const acquireInjector = options.failAcquireFor === undefined || options.failAcquireFor === null || options.failAcquireFor === false
    ? null
    : createAcquireInjector(options.failAcquireFor, restoreAcquireFailures)
  if (acquireInjector !== null) {
    ACQUIRE_SEAM.injectors.add(acquireInjector)
    installAcquireSeam()
  }

  const tools = {
    /**
     * 收集工具定义。真实插件传的是 { name, description, parameters, output, execute }；
     * 对外同时暴露 inputSchema / handler 两个别名，方便断言与调用。
     */
    register(def) {
      if (def === null || typeof def !== 'object') throw new TypeError('tools.register requires an object')
      if (typeof def.name !== 'string' || def.name.length === 0) throw new TypeError('tools.register requires a non-empty name')
      const entry = {
        name: def.name,
        description: def.description ?? '',
        inputSchema: def.inputSchema ?? def.parameters ?? { type: 'object' },
        parameters: def.parameters ?? def.inputSchema ?? { type: 'object' },
        handler: def.execute ?? def.handler,
        execute: def.execute ?? def.handler,
        raw: def,
      }
      if (typeof entry.handler !== 'function') throw new TypeError('tool ' + def.name + ' has no execute/handler')
      toolDefs.set(entry.name, entry)
      return () => {
        if (toolDefs.get(entry.name) === entry) toolDefs.delete(entry.name)
      }
    },
    get(name) {
      return toolDefs.get(name)
    },
    has(name) {
      return toolDefs.has(name)
    },
    names() {
      return [...toolDefs.keys()]
    },
    list() {
      return [...toolDefs.values()]
    },
    /** 按名调用 handler；exec 默认是第一条线（manager）的假 agent。 */
    async invoke(name, args = {}, exec) {
      const entry = toolDefs.get(name)
      if (entry === undefined) throw new Error('tool not registered: ' + name)
      return await entry.handler(args, exec ?? { agent: agentFor(primarySessionId) })
    },
  }

  ctx.tools = tools
  ctx.agents = agents
  ctx.sessionController = sessionController

  const resolvedConfigs = []
  let activated = false

  /**
   * 调 lib/index.js 的 apply(ctx, rawConfig) 激活插件。
   * @param {object} [rawConfig] 覆盖默认配置（agentId/lines/... 会做浅合并）
   */
  async function activate(rawConfig = {}) {
    if (closed) throw new Error('harness is closed')
    const merged = {
      agentId: options.agentId ?? 'harness',
      transport: 'memory',
      dbPath,
      lines,
      createFrom: lines[0].label,
      allowCreate: false,
      allowClaim: false,
      pollMs: 60_000,
      tokenSampleMs: 600_000,
      ...rawConfig,
    }
    // 注入面 ②：只在 apply() 的启动窗口内武装；窗口外的 acquire（心跳 / line_create / 恢复重试）不受影响。
    acquireInjector?.arm(merged)
    try {
      // 0.14.3 冻结面：只调用公开导出 apply，不 import 任何内部私有符号。
      await applyPlugin(ctx, merged)
    } finally {
      acquireInjector?.disarm()
    }
    activated = true
    resolvedConfigs.push(merged)
    return api
  }

  async function close() {
    if (closed) return
    closed = true
    for (const disposer of effectDisposers.reverse()) {
      try { await disposer() } catch (error) { logger.warn('harness: effect cleanup failed: %s', String(error)) }
    }
    effectDisposers.length = 0
    if (acquireInjector !== null) {
      acquireInjector.disarm()
      ACQUIRE_SEAM.injectors.delete(acquireInjector)
      removeAcquireSeamIfIdle()
    }
    try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* best effort */ }
  }

  // ---- 注入面 ① 的断言工具 ----

  /** 同一 messageId 已成功交付给 Session 的次数（失败尝试不计入）。 */
  function deliveryCount(messageId) {
    const id = String(messageId)
    return deliveries.filter((entry) => entry.messageId === id && entry.ok !== false).length
  }

  /** 该 messageId 的 prompt 尝试次数（含失败），用于区分「没投」与「投了但报错」。 */
  function deliveryAttemptCount(messageId) {
    return deliveryAttempts.get(String(messageId)) ?? 0
  }

  /** 等到至少一次成功交付；超时 throw（带尝试次数，便于定位「循环没跑」还是「投递报错」）。 */
  async function waitForDelivery(messageId, { timeoutMs = 5_000, intervalMs = 25 } = {}) {
    const id = String(messageId)
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (deliveryCount(id) > 0) return deliveries.filter((entry) => entry.messageId === id)
      if (Date.now() >= deadline) {
        throw new Error('harness: timed out after ' + timeoutMs + 'ms waiting for delivery of ' + id
          + ' (prompt attempts=' + deliveryAttemptCount(id) + ')')
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
  }

  /** DB 侧投递证据（仅 transport='sqlite' 且库文件存在时可用；memory 传输返回 null）。 */
  function dbDeliveryCount(messageId) {
    const config = resolvedConfigs.at(-1)
    if (config === undefined || config.transport !== 'sqlite') return null
    const path = String(config.dbPath ?? '')
    if (path === '' || path === ':memory:' || !existsSync(path)) return null
    let store
    try {
      store = new LineStore(path)
      return store.eventsForMessage(String(messageId))
        .filter((event) => String(event.state) === 'delivered').length
    } finally {
      try { store?.close() } catch { /* best effort */ }
    }
  }

  /**
   * 「投递一次且只一次」：先等首次交付，再等 settleMs（覆盖后续轮询窗口）复核仍然只有 1 次；
   * 同时在 DB 可读时交叉核对 delivered 事件数。任何不满足即 throw。
   */
  async function assertDeliveredExactlyOnce(messageId, { timeoutMs = 5_000, settleMs = 250 } = {}) {
    const id = String(messageId)
    await waitForDelivery(id, { timeoutMs })
    if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs))
    const observed = deliveryCount(id)
    if (observed !== 1) {
      throw new Error('harness: message ' + id + ' was delivered ' + observed + ' time(s), expected exactly 1 ('
        + JSON.stringify(deliveries.filter((entry) => entry.messageId === id)) + ')')
    }
    const dbDelivered = dbDeliveryCount(id)
    if (dbDelivered !== null && dbDelivered !== 1) {
      throw new Error('harness: DB records ' + dbDelivered + ' delivered event(s) for ' + id + ', expected exactly 1')
    }
    return { messageId: id, deliveries: observed, dbDelivered }
  }

  const api = {
    ctx,
    tools,
    agents,
    projections,
    logger,
    logEntries,
    dbPath,
    tmpDir,
    lines,
    primarySessionId,
    agentFor,
    activate,
    close,
    dispose: close,
    get activated() { return activated },
    get closed() { return closed },
    agentsGetCalls,
    snapshotCalls,
    promptCalls,
    renameCalls,
    createCalls,
    // 注入面 ①：投递观测
    deliveries,
    deliveryCount,
    deliveryAttemptCount,
    waitForDelivery,
    assertDeliveredExactlyOnce,
    dbDeliveryCount,
    get deliveryObservationAvailable() { return deliveryObservationAvailable },
    // 注入面 ②：启动恢复 acquire 注入
    restoreAcquireFailures,
    failAcquireFor: options.failAcquireFor ?? null,
    get acquireInjectionRemaining() { return acquireInjector === null ? null : acquireInjector.remaining },
    get config() { return resolvedConfigs.at(-1) },
  }
  return api
}

export default createPluginHarness
