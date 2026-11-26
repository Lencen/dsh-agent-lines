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
 */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { format } from 'node:util'
import { apply as applyPlugin } from '../../lib/index.js'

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
 * @param {object} [options.sessionController] 覆盖默认 sessionController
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
    // 0.14.3 冻结面：只调用公开导出 apply，不 import 任何内部私有符号。
    await applyPlugin(ctx, merged)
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
    try { rmSync(tmpDir, { recursive: true, force: true }) } catch { /* best effort */ }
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
    get config() { return resolvedConfigs.at(-1) },
  }
  return api
}

export default createPluginHarness
