/**
 * dsh-agent-lines host plugin.
 *
 * A DSH process can host one or more lines. Each line is bound to an ordinary
 * DSH Session; only this process writes that Session. A manager line with
 * `allowCreate: true` can create additional lines at runtime with line_create.
 */
import { randomUUID } from 'node:crypto'
import { basename, join, resolve } from 'node:path'
import { DeliveryLoop } from './delivery.js'
import { initTeamWorkspace } from './team-init.js'
import { defaultDbPath, expandHome } from './store.js'
import { createTransport, TRANSPORTS } from './transport.js'
import { bindAgentPrompt } from './prompt.js'
import { activityOf, registerClaimTool, registerStatusTool, registerToolsForAgent } from './tools.js'
import { LineError, lineId, validateAgentId, validateLineLabel } from './protocol.js'
import { probeCapabilities, requireCapability } from './capabilities.js'
// B2（2026-12-07 审计⑥）：priority 默认值单源——配置解析与看板都引用 lib/priority-config.mjs，禁止各处写死/读 env
import { DEFAULT_PRIORITY } from './priority-config.mjs'

export const name = 'agent-lines'
export const inject = ['tools', 'sessionController', 'agents']

function integer(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value === undefined || value === null) return fallback
  const number = Number(value)
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new LineError('LINE_INVALID_CONFIG', `Expected an integer from ${min} to ${max}, got ${JSON.stringify(value)}`)
  }
  return number
}

function ratio(value, fallback, { min = 0.01, max = 0.99 } = {}) {
  if (value === undefined || value === null) return fallback
  const number = Number(value)
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new LineError('LINE_INVALID_CONFIG', 'Expected a ratio from ' + min + ' to ' + max + ', got ' + JSON.stringify(value))
  }
  return number
}

function normalizeLine(entry, agentId, index) {
  if (entry === null || typeof entry !== 'object') {
    throw new LineError('LINE_INVALID_CONFIG', `lines[${index}] must be an object`)
  }
  const label = validateLineLabel(entry.label)
  const sessionId = String(entry.sessionId ?? '').trim()
  if (sessionId.length === 0) throw new LineError('LINE_INVALID_CONFIG', `lines[${index}].sessionId is required`)
  const role = entry.role === undefined || entry.role === null ? null : String(entry.role).trim() || null
  const title = entry.title === undefined || entry.title === null ? null : String(entry.title).trim() || null
  return { agentId, label, sessionId, lineId: lineId(agentId, label), role, title }
}

/** Validate and normalize plugin config. Exported for tests and the CLI. */
export function normalizeConfig(raw = {}) {
  if (raw === null || typeof raw !== 'object') throw new LineError('LINE_INVALID_CONFIG', 'Plugin config must be an object')
  const legacy = raw.line !== undefined && raw.sessionId !== undefined
    ? [{ label: raw.line, sessionId: raw.sessionId }]
    : []
  const rawLines = Array.isArray(raw.lines) ? raw.lines : legacy
  const zeroConfig = rawLines.length === 0 && raw.lines === undefined && raw.line === undefined
  const agentId = raw.agentId === undefined && zeroConfig
    ? 'agent-lines'
    : validateAgentId(raw.agentId)
  if (rawLines.length === 0 && !zeroConfig) throw new LineError('LINE_INVALID_CONFIG', 'At least one line is required (lines[] or line/sessionId)')
  const lines = zeroConfig
    ? [{ agentId, label: 'manager', sessionId: '', lineId: lineId(agentId, 'manager'), role: '负责人' }]
    : rawLines.map((entry, index) => normalizeLine(entry, agentId, index))
  const labels = new Set()
  const sessions = new Set()
  for (const line of lines) {
    if (labels.has(line.label)) throw new LineError('LINE_INVALID_CONFIG', `Duplicate line label: ${line.label}`)
    if (line.sessionId !== '' && sessions.has(line.sessionId)) throw new LineError('LINE_INVALID_CONFIG', `Duplicate sessionId: ${line.sessionId}`)
    labels.add(line.label)
    if (line.sessionId !== '') sessions.add(line.sessionId)
  }
  const createFrom = raw.createFrom === undefined ? lines[0].label : validateLineLabel(raw.createFrom)
  if (!labels.has(createFrom)) throw new LineError('LINE_INVALID_CONFIG', `createFrom must name a configured line: ${createFrom}`)
  const transport = raw.transport === undefined ? 'sqlite' : String(raw.transport)
  if (!TRANSPORTS.includes(transport)) throw new LineError('LINE_INVALID_CONFIG', `Unsupported transport: ${transport}`, { transports: TRANSPORTS })
  const dbPath = expandHome(raw.dbPath ?? process.env.DSH_AGENT_LINES_DB ?? defaultDbPath())
  return {
    agentId,
    dbPath,
    transport,
    lines,
    createFrom,
    maxLines: integer(raw.maxLines, 16, { min: Math.max(1, lines.length), max: 256 }),
    allowCreate: raw.allowCreate === undefined ? zeroConfig : raw.allowCreate === true,
    allowClaim: raw.allowClaim === undefined ? zeroConfig : raw.allowClaim === true,
    bootstrapOnCreate: raw.bootstrapOnCreate === undefined ? true : raw.bootstrapOnCreate === true,
    allowSelfSend: raw.allowSelfSend === true,
    dedupeWindowMs: integer(raw.dedupeWindowMs ?? (process.env.DSH_AGENT_LINES_DEDUPE_WINDOW_MS === undefined ? undefined : process.env.DSH_AGENT_LINES_DEDUPE_WINDOW_MS), 5_000, { min: 0, max: 3_600_000 }),
    maxReplyDepth: integer(raw.maxReplyDepth, 8, { min: 1, max: 100 }),
    childPreset: String(raw.childPreset ?? 'standard'),
    pollMs: integer(raw.pollMs, 500, { min: 100, max: 60_000 }),
    leaseTtlMs: integer(raw.leaseTtlMs, 30_000, { min: 3_000, max: 3_600_000 }),
    // W5 / 冻结件 §4：停摆阈值只在这里定义一次（缺省 300000ms=5 分钟）；
    // lib/tools.js 判定时只读 config.stalledThresholdMs，不得再写死字面量。
    stalledThresholdMs: integer(raw.stalledThresholdMs, 300_000, { min: 0, max: 86_400_000 }),
    claimBatch: integer(raw.claimBatch, 20, { min: 1, max: 100 }),
    // G12（B2 0.15.2 D1013）：急缓插队默认关闭——false=claim 仍单键 FIFO（与 0.15.1 逐字节一致）；true=双键+配额降级+超龄插队一次。
    // urgentMaxRatio 上界 0.9 保证 P1（Q<B，配额给 NORMAL 留席位）；starvationMs 默认对齐既有 defer 阈值口径（30min）。
    priority: {
      enabled: raw.priority?.enabled === true,
      urgentWindowMs: integer(raw.priority?.urgentWindowMs, DEFAULT_PRIORITY.urgentWindowMs, { min: 1_000, max: 600_000 }),
      urgentMaxRatio: ratio(raw.priority?.urgentMaxRatio, DEFAULT_PRIORITY.urgentMaxRatio, { min: 0.05, max: 0.9 }),
      starvationMs: integer(raw.priority?.starvationMs, DEFAULT_PRIORITY.starvationMs, { min: 1_000, max: 86_400_000 }),
    },
    claimTimeoutMs: integer(raw.claimTimeoutMs, 30_000, { min: 5_000, max: 3_600_000 }),
    deliveryTimeoutMs: integer(raw.deliveryTimeoutMs, 30_000, { min: 1_000, max: 300_000 }),
    ackTimeoutMs: integer(raw.ackTimeoutMs, 600_000, { min: 60_000, max: 86_400_000 }),
    tokenSampleMs: integer(raw.tokenSampleMs, 60_000, { min: 5_000, max: 3_600_000 }),
    tokenRetentionDays: integer(raw.tokenRetentionDays, 30, { min: 1, max: 365 }),
    teamRoot: (() => { const value = raw.teamRoot !== undefined ? raw.teamRoot : process.env.DSH_AGENT_LINES_TEAM_ROOT; return value === undefined || value === null || String(value).trim() === '' ? null : expandHome(String(value).trim()) })(),
    maxAttempts: integer(raw.maxAttempts, 8, { min: 1, max: 100 }),
    maxMessageBytes: integer(raw.maxMessageBytes, 65_536, { min: 256, max: 1_048_576 }),
    instanceId: String(raw.instanceId ?? process.env.DSH_AGENT_LINES_INSTANCE ?? randomUUID()),
  }
}

function loopConfig(config, def) {
  return {
    agentId: config.agentId,
    line: def.label,
    lineId: def.lineId,
    sessionId: def.sessionId,
    role: def.role,
    instanceId: config.instanceId,
    pollMs: config.pollMs,
    leaseTtlMs: config.leaseTtlMs,
    claimBatch: config.claimBatch,
    claimTimeoutMs: config.claimTimeoutMs,
    priority: config.priority,
    deliveryTimeoutMs: config.deliveryTimeoutMs,
    maxAttempts: config.maxAttempts,
    maxMessageBytes: config.maxMessageBytes,
  }
}

/**
 * Cordis plugin entry.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {Record<string, unknown>} rawConfig
 */
export async function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const store = createTransport(config)
  const lineDefs = new Map()
  const loops = []
  const bindings = new Map()
  const cleanupFns = []
  let statusDisposer
  let claimDisposer
  let claimTimer
  let tokenTimer
  let lastTokenPruneAt = 0
  let claiming = false
  let closed = false

  // 0.14.4 J-W1c: lines whose startup restore failed stay here and are retried by the
  // existing claimTimer/tokenTimer polls until the previous owner's lease expires.
  // No retry table and no schema change; at most one event per line+reason per leaseTtlMs.
  const pendingRestores = new Map()
  const restoreFailLoggedAt = new Map()

  const restoreFailureDetail = (row, error) => ({
    code: String(error?.code ?? error?.name ?? 'RESTORE_FAILED'),
    instanceId: config.instanceId,
    expiresAt: error?.detail?.expiresAt ?? row?.lease?.expiresAt ?? null,
    holder: error?.detail?.holder ?? row?.lease?.instanceId ?? null,
    message: String(error?.message ?? error).slice(0, 500),
  })

  const recordRestoreFailure = (row, error, now = Date.now()) => {
    const detail = restoreFailureDetail(row, error)
    const key = String(row?.line_id ?? '') + '\u0000' + detail.code
    const last = restoreFailLoggedAt.get(key)
    if (last !== undefined && now - last < config.leaseTtlMs) return false
    restoreFailLoggedAt.set(key, now)
    try {
      store.recordEvent({
        agentId: config.agentId,
        line: row.label,
        action: 'restore_failed',
        reason: detail.code,
        actor: config.instanceId,
        detail,
        now,
      })
    } catch (recordError) {
      ctx.logger?.warn?.('agent-lines: could not record restore_failed for %s: %s', row.label, String(recordError))
    }
    return true
  }

  const retryPendingRestores = async () => {
    if (closed || pendingRestores.size === 0) return
    for (const [key, pending] of [...pendingRestores]) {
      const row = store.getLineRow(config.agentId, pending.label)
      if (row === undefined || (row.lifecycle ?? 'active') !== 'active') {
        pendingRestores.delete(key)
        continue
      }
      if (!(await sessionExists(row.session_id))) continue
      try {
        store.acquire({
          agentId: config.agentId,
          line: row.label,
          sessionId: row.session_id,
          instanceId: config.instanceId,
          ttlMs: config.leaseTtlMs,
          role: row.role,
          createdBy: row.created_by,
        })
      } catch (error) {
        const current = store.listLines().find(entry => entry.line_id === row.line_id)
        if (current !== undefined) recordRestoreFailure(current, error)
        continue
      }
      pendingRestores.delete(key)
      const def = { agentId: config.agentId, label: row.label, sessionId: row.session_id, lineId: row.line_id, role: row.role, title: lineTitle({ role: row.role, label: row.label }, row), createdBy: row.created_by, lifecycle: 'active', generation: Number(row.generation ?? 1) }
      lineDefs.set(row.session_id, def)
      startLoop(def)
      ctx.logger?.info?.('agent-lines: restored line %s after its previous lease expired', row.label)
    }
  }

  const bindAgent = (agent) => {
    const def = lineDefs.get(agent.session.id)
    if (def === undefined || bindings.has(agent.session.id)) return
    const binding = {
      prompt: bindAgentPrompt(agent, def),
      tools: registerToolsForAgent(agent, def, { config, store, lineDefs, createLine, moveLineWorkspace, retireLine, rebindLine, renameLine, restartLine, hibernateLine, wakeLine, recoverLine, setRoleLine, initTeam, handoverManager }),
    }
    bindings.set(agent.session.id, binding)
  }

  const unbindAgent = (agent) => {
    const binding = bindings.get(agent.session.id)
    if (binding !== undefined) {
      for (const dispose of binding.tools.reverse()) {
        try { dispose?.() } catch { /* best effort */ }
      }
      try { binding.prompt() } catch { /* best effort */ }
      bindings.delete(agent.session.id)
    }
  }

  const renameTitle = async (def) => {
    if (def.sessionId === undefined || def.sessionId === '') return
    const title = String(def.title || def.role || def.label || 'agent line').slice(0, 120)
    try {
      await ctx.sessionController?.rename?.({ sessionId: def.sessionId, title })
    } catch (error) {
      ctx.logger?.warn?.('agent-lines: rename %s failed: %s', def.label, String(error))
    }
  }

  const startLoop = (def) => {
    const loop = new DeliveryLoop({ ctx, config: loopConfig(config, def), store, logger: ctx.logger })
    loops.push(loop)
    loop.start()
    void renameTitle(def)
  }

  // 0.16.0 ①：恢复阶梯复用的三个小探针。
  const sessionStat = async (sessionId) => {
    const persistence = ctx.get?.('sessionPersistence')
    if (persistence?.stat === undefined) return undefined
    try { return await persistence.stat(sessionId) } catch { return undefined }
  }
  const workspaceOf = async (cwd) => {
    const registry = ctx.get?.('workspaceRegistry')
    if (cwd === null || cwd === undefined || registry?.resolveByPath === undefined) return { attached: false, workspaceId: null }
    try {
      const ws = await registry.resolveByPath(String(cwd))
      if (ws === undefined || ws === null) return { attached: false, workspaceId: null }
      return { attached: true, workspaceId: ws.id ?? ws.workspaceId ?? null }
    } catch { return { attached: false, workspaceId: null } }
  }
  // 四码分类（0.16.0 ③）：wake 与 recover 共用，避免两处各判一套。
  const recoveryClass = async (row) => {
    const hasSessionId = row.session_id !== undefined && row.session_id !== null && String(row.session_id).trim() !== ''
    const sessionLive = hasSessionId && ctx.agents.get(row.session_id) !== undefined
    const stat = hasSessionId ? await sessionStat(row.session_id) : undefined
    const onDisk = stat !== undefined
    const now = Date.now()
    const lease = store.listLines(now).find((l) => l.label === row.label)?.lease ?? null
    const leaseLive = lease !== null && Number(lease.expiresAt) > now && String(lease.instanceId) === String(config.instanceId)
    const reasonCode = !hasSessionId ? 'session-unbound' : (!sessionLive && !onDisk ? 'session-gone' : (!sessionLive && onDisk ? 'session-out-of-process' : 'lease-missing'))
    const legacyReasonCode = !sessionLive && !leaseLive ? 'session-and-lease-missing' : (!sessionLive ? 'session-missing' : 'lease-not-held')
    return { hasSessionId, sessionLive, onDisk, stat, leaseLive, reasonCode, legacyReasonCode }
  }
  const sessionExists = async (sessionId) => {
    if (ctx.agents.get(sessionId) !== undefined) return true
    const persistence = ctx.get?.('sessionPersistence')
    if (persistence?.stat === undefined) return true
    try { return (await persistence.stat(sessionId)) !== undefined } catch { return false }
  }

  const resolveWorkspace = async (ref, { soft = false } = {}) => {
    const text = String(ref ?? '').trim()
    if (text.length === 0) throw new LineError('WORKSPACE_NOT_FOUND', 'workspace is required')
    const registry = ctx.get?.('workspaceRegistry')
    if (registry === undefined) { if (soft) return undefined; throw new LineError('WORKSPACE_UNAVAILABLE', 'workspaceRegistry is not mounted in this profile') }
    const byId = registry.get?.(text)
    if (byId !== undefined) return byId
    if (typeof registry.resolveByPath !== 'function') throw new LineError('WORKSPACE_NOT_FOUND', `No workspace: ${text}`)
    try {
      const byPath = await registry.resolveByPath(text)
      if (byPath !== undefined) return byPath
    } catch { /* fall through to not-found */ }
    throw new LineError('WORKSPACE_NOT_FOUND', `No workspace at path or id: ${text}`, { workspace: text })
  }

  const managerWorkspace = async (cwd) => {
    const registry = ctx.get?.('workspaceRegistry')
    if (registry?.resolveByPath === undefined) return undefined
    try { return await registry.resolveByPath(cwd) } catch { return undefined }
  }

  const moveLineWorkspace = async (args) => {
    const label = validateLineLabel(args.line)
    const target = await resolveWorkspace(args.workspace)
    const row = store.getLineRow(config.agentId, label)
    if (row === undefined) throw new LineError('LINE_NOT_FOUND', `No such line: ${config.agentId}#${label}`)
    try {
      await target.attachSession(row.session_id)
    } catch (error) {
      throw new LineError('WORKSPACE_ATTACH_FAILED', `Cannot attach ${row.session_id} to ${target.path}: ${error?.message ?? String(error)}`, {
        line: label, sessionId: row.session_id, workspaceId: target.id, path: target.path,
      })
    }
    return { line: label, sessionId: row.session_id, workspaceId: target.id, path: target.path, attached: true }
  }

  const stopLoopFor = async (label) => {
    const index = loops.findIndex(loop => loop.config.line === label)
    if (index < 0) return
    const [loop] = loops.splice(index, 1)
    try { await loop.stop() } catch (error) { ctx.logger?.warn?.('agent-lines: stop old loop %s failed: %s', label, String(error)) }
  }

  const rebindManager = async (agent, { actor = null, reason = null, via = 'line_claim_manager' } = {}) => {
    const managerLabel = config.createFrom
    const managerLine = lineId(config.agentId, managerLabel)
    const targetId = agent.session.id
    const oldDef = [...lineDefs.values()].find(line => line.label === managerLabel)
    const oldRow = store.getLineRow(config.agentId, managerLabel)
    const oldSessionId = oldDef?.sessionId ?? oldRow?.session_id ?? null
    if (oldSessionId === targetId) {
      bindAgent(agent)
      return {
        line: managerLabel, oldSessionId, newSessionId: targetId, already: true,
        retiredTitleTagged: false, retiredTitleTag: null,
      }
    }
    const existing = lineDefs.get(targetId)
    if (existing !== undefined && existing.label !== managerLabel) {
      throw new LineError('LINE_SESSION_BOUND', `Session ${targetId} is already bound to ${existing.label}`, { sessionId: targetId, line: existing.label })
    }
    const oldAgent = oldSessionId === null ? undefined : ctx.agents.get(oldSessionId)
    if (oldAgent !== undefined && oldAgent !== agent) unbindAgent(oldAgent)
    const oldTitle = oldDef?.title || oldRow?.title || oldRow?.role || oldRow?.label || managerLabel
    const retiredTitleTagged = oldSessionId !== null ? await tagRetiredSession(oldSessionId, oldTitle) : false
    const retiredTitleTag = retiredTitleTagged ? '【退役' + retirementStamp() + '】' : null
    await stopLoopFor(managerLabel)
    const role = oldDef?.role ?? oldRow?.role ?? null
    const createdBy = oldDef?.createdBy ?? oldRow?.created_by ?? null
    const rebound = store.rebind({
      agentId: config.agentId,
      line: managerLabel,
      sessionId: targetId,
      actor,
      reason,
      migrate: 'queued',
      locked: true,
    })
    store.acquire({
      agentId: config.agentId,
      line: managerLabel,
      sessionId: targetId,
      instanceId: config.instanceId,
      ttlMs: config.leaseTtlMs,
      role,
      createdBy,
    })
    if (oldSessionId !== null) lineDefs.delete(oldSessionId)
    const def = { agentId: config.agentId, label: managerLabel, sessionId: targetId, lineId: managerLine, role, createdBy }
    store.setManagerBinding({ agentId: config.agentId, lineId: managerLine, sessionId: targetId })
    lineDefs.set(targetId, def)
    startLoop(def)
    bindAgent(agent)
    ctx.logger?.info?.('agent-lines: manager handed over via %s: %s -> %s', via, String(oldSessionId), targetId)
    return {
      line: managerLabel,
      oldSessionId,
      newSessionId: targetId,
      generation: Number(rebound?.generation ?? oldRow?.generation ?? 1),
      already: false,
      retiredTitleTagged,
      retiredTitleTag,
    }
  }

  const handoverManager = async (agent, { actor = null, reason = null, create = false, caller = null } = {}) => {
    let target = agent
    let createdNew = false
    if (create === true) {
      if (typeof ctx.sessionController?.create !== 'function') throw new LineError('LINE_CAPABILITY_MISSING', 'session.create is unavailable; cannot create a new manager root')
      const cwd = caller?.session?.header?.cwd
      const created = await ctx.sessionController.create({
        ...(cwd === undefined ? {} : { cwd }),
        agentPreset: config.childPreset,
      })
      target = ctx.agents.get(created.sessionId)
      if (target === undefined) throw new LineError('LINE_SESSION_NOT_FOUND', `New manager Session is not live: ${created.sessionId}`, { sessionId: created.sessionId })
      createdNew = true
    }
    if (target === undefined) throw new LineError('LINE_SESSION_NOT_FOUND', 'A live root Session is required for manager handover')
    const result = await rebindManager(target, { actor, reason, via: 'line_handover_manager' })
    return { ...result, createdNew }
  }

  const processClaims = async () => {
    if (closed || claiming || !config.allowClaim) return
    claiming = true
    try {
      const managerLine = lineId(config.agentId, config.createFrom)
      for (const claim of store.pendingClaims(config.agentId)) {
        try {
          if (claim.line_id !== managerLine) {
            store.resolveClaim(claim.id, 'rejected', 'NOT_MANAGER_LINE')
            continue
          }
          const agent = ctx.agents.get(claim.session_id)
          if (agent === undefined) {
            store.resolveClaim(claim.id, 'rejected', 'SESSION_NOT_LIVE')
            continue
          }
          if (!ctx.agents.roots().includes(agent)) {
            store.resolveClaim(claim.id, 'rejected', 'NOT_ROOT')
            continue
          }
          await rebindManager(agent, { actor: 'line_claim_manager', reason: 'manager claim' })
          store.resolveClaim(claim.id, 'claimed', null)
          ctx.logger?.info?.('agent-lines: manager line claimed by Session %s', claim.session_id)
        } catch (error) {
          const code = error?.code ?? 'CLAIM_FAILED'
          store.resolveClaim(claim.id, 'rejected', `${code}: ${error?.message ?? String(error)}`)
          ctx.logger?.warn?.('agent-lines: claim %s rejected: %s', claim.id, String(error))
        }
      }
    } finally {
      claiming = false
    }
  }

  // systemd restarts can exit before Cordis runs async cleanup; release leases synchronously.
  const releaseAll = () => {
    for (const def of lineDefs.values()) {
      try { store.release({ agentId: config.agentId, line: def.label, instanceId: config.instanceId }) } catch { /* best effort */ }
    }
  }
  process.once('exit', releaseAll)

  const rebinding = new Set()
  // P3-B-c1（0.14.4）：restart 的「预约」集合，与 rebinding **分开**。
  // 若复用 rebinding，restartLine 自己调 rebindLine 时会撞上自己的锁（LINE_REBIND_BUSY）。
  const restarting = new Set()
  // 只有 restartLine 内部的 rebind 调用能带这个模块私有 Symbol 绕过 restarting 守卫；
  // 工具 handler 一律不传 => restart 窗口内的外部 line_rebind 必被拒（判据 C3-a2）。
  const RESTART_TOKEN = Symbol('agent-lines.restart')

  const lineTitle = (def, row) => String((row && row.title) || (def && def.title) || (def && def.role) || (def && def.label) || 'agent line').slice(0, 120)

  const rebindLine = async ({ label, sessionId, actor, reason, migrate = 'queued', force = false, notify = true, token = null }) => {
    if (label === config.createFrom) throw new LineError('LINE_MANAGER_REBIND_UNSUPPORTED', 'The manager line is rebound with line_claim_manager, not line_rebind', { line: label })
    const row = store.getLineRow(config.agentId, label)
    if (row === undefined) throw new LineError('LINE_NOT_FOUND', `No such line: ${config.agentId}#${label}`)
    if (rebinding.has(label) || row.lifecycle === 'rebinding' || (restarting.has(label) && token !== RESTART_TOKEN)) throw new LineError('LINE_REBIND_BUSY', `Line ${label} is already restarting or rebinding`, { line: label })
    if (row.lifecycle === 'hibernating') throw new LineError('LINE_HIBERNATING', `Line ${label} is hibernating; wake it with line_wake first`, { line: label })
    if (!(await sessionExists(sessionId))) throw new LineError('LINE_SESSION_NOT_FOUND', `Session is not live or persisted: ${sessionId}`, { sessionId })
    const target = lineDefs.get(sessionId)
    if (target !== undefined && target.label !== label) throw new LineError('LINE_SESSION_BOUND', `Session ${sessionId} is already bound to ${target.label}`, { sessionId, line: target.label })
    const oldDef = [...lineDefs.values()].find(line => line.label === label)
    if (oldDef !== undefined && oldDef.sessionId === sessionId) {
      return { line: label, oldSessionId: row.session_id, newSessionId: sessionId, action: 'none', status: 'online', generation: row.generation, counts: store.messageCounts({ agentId: config.agentId, line: label }), already: true }
    }
    const oldLifecycle = row.lifecycle || 'active'
    const oldAgent = oldDef === undefined ? undefined : ctx.agents.get(oldDef.sessionId)
    rebinding.add(label)
    let locked = false
    try {
      store.setLifecycle({ agentId: config.agentId, line: label, lifecycle: 'rebinding', actor, reason })
      locked = true
      await stopLoopFor(label)
      if (oldDef !== undefined) lineDefs.delete(oldDef.sessionId)
      if (oldAgent !== undefined) unbindAgent(oldAgent)
      const updated = store.rebind({
        agentId: config.agentId, line: label, sessionId, actor, reason, migrate, locked: true,
      })
      // F1 fix: rebind deliberately clears the old lease; the new line must acquire one
      // before startLoop, otherwise heartbeat throws LINE_LEASE_LOST and messages stay queued.
      store.acquire({
        agentId: config.agentId, line: label, sessionId,
        instanceId: config.instanceId, ttlMs: config.leaseTtlMs,
        role: (oldDef && oldDef.role) || row.role || null,
        createdBy: row.created_by || (oldDef && oldDef.createdBy) || null,
      })
      const def = {
        agentId: config.agentId, label, sessionId, lineId: lineId(config.agentId, label),
        role: (oldDef && oldDef.role) || row.role || null,
        title: lineTitle(oldDef, updated), createdBy: row.created_by || (oldDef && oldDef.createdBy) || null,
        lifecycle: 'active', generation: updated.generation,
      }
      lineDefs.set(sessionId, def)
      startLoop(def)
      const agent = ctx.agents.get(sessionId)
      if (agent !== undefined) bindAgent(agent)
      if (notify !== false) {
        try {
          store.send({
            agentId: config.agentId, fromLine: config.createFrom, to: label,
            text: `[Agent Line] ${label} switched to a fresh Session. old=${row.session_id} new=${sessionId} migrated=${JSON.stringify(updated.counts)}. Read the handoff file before continuing.`,
            noReply: true, maxReplyDepth: config.maxReplyDepth, maxMessageBytes: config.maxMessageBytes,
          })
        } catch (error) { ctx.logger?.warn?.('agent-lines: rebind notification failed: %s', String(error)) }
      }
      return { line: label, oldSessionId: row.session_id, newSessionId: sessionId, action: 'rebound', status: 'online', generation: updated.generation, counts: updated.counts, already: false }
    } catch (error) {
      try { await stopLoopFor(label) } catch { /* best effort */ }
      if (oldDef !== undefined) {
        lineDefs.set(oldDef.sessionId, oldDef)
        startLoop(oldDef)
        const agent = ctx.agents.get(oldDef.sessionId)
        if (agent !== undefined) bindAgent(agent)
      }
      if (locked) {
        try { store.setLifecycle({ agentId: config.agentId, line: label, lifecycle: oldLifecycle === 'rebinding' ? 'active' : oldLifecycle, actor, reason: 'rebind rollback' }) } catch { /* best effort */ }
      }
      throw error
    } finally {
      rebinding.delete(label)
    }
  }


  /**
   * J-W1c（P3-B）：语义化重启入口。wake = 叫醒休眠线（复用原 Session）；restart = 重建会话（新 Session）。
   * 只在「Session 不在本进程 或 本实例不持有效租约」时才有意义；真醒着回 action='none'（already 只表示重复调用）。
   * 会话创建走官方 sessionController.create；切换复用 rebindLine（租约/投递循环/事件/迁移一次到位）。
   */
  /**
   * P3-B-c1：restart 已建出 Session 却没能绑上（rebind 失败/回滚）时，把它登记成孤儿事件。
   * 复用 line_events 的 detail 列（JSON），**不新增列、不 ALTER、不迁移**（schema 仍 15）。
   * disposal='stamped' = 打【退役-孤儿】标成功；'reclaim-failed' = 打标失败（回收失败也必须进事件，计数才可见）。
   */
  const stampRestartOrphan = async ({ label, sessionId, actor, reason, error }) => {
    const currentRow = store.getLineRow(config.agentId, label)
    const boundDef = lineDefs.get(sessionId)
    const alreadyBound = (boundDef !== undefined && boundDef.label === label) ||
      (currentRow !== undefined && String(currentRow.session_id) === String(sessionId))
    if (alreadyBound) return null
    let disposal = 'reclaim-failed'
    try {
      if (typeof ctx.sessionController?.rename === 'function') {
        await ctx.sessionController.rename({ sessionId: String(sessionId), title: '【退役-孤儿】' + String(label) })
        disposal = 'stamped'
      }
    } catch (renameError) {
      ctx.logger?.warn?.('agent-lines: tag orphan Session %s failed: %s', String(sessionId), String(renameError?.message ?? renameError))
    }
    const detail = { sessionId: String(sessionId), reasonCode: String(error?.code ?? 'RESTART_FAILED'), disposal }
    try {
      store.recordEvent({
        agentId: config.agentId, line: label, action: 'restart_orphan',
        actor: actor ?? config.instanceId, reason: reason === undefined ? 'line_restart' : String(reason), detail,
      })
    } catch (recordError) {
      // P3-B-c1（lead 12:33 缺口②）：登记失败不能只 warn 到日志里没有归属字段。
      // 这里只加结构化错误输出（action/line/sessionId/reason/error），不新增列、不改 schema、不加工具。
      const fields = JSON.stringify({
        action: 'restart_orphan',
        line: String(label),
        sessionId: String(sessionId),
        reason: String(detail.reasonCode),
        disposal: String(disposal),
        error: String(recordError?.code ?? recordError?.message ?? recordError),
      })
      const message = 'agent-lines: record restart orphan failed ' + fields
      if (typeof ctx.logger?.error === 'function') ctx.logger.error(message)
      else if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(message)
      else console.error(message)
    }
    return detail
  }

  const restartLine = async ({ label: rawLabel, actor, reason, cwd = undefined }) => {
    const label = validateLineLabel(rawLabel)
    if (label === config.createFrom) throw new LineError('LINE_MANAGER_RESTART_UNSUPPORTED', 'The manager line cannot be restarted; use line_handover_manager with create=true', { line: label })
    const row = store.getLineRow(config.agentId, label)
    if (row === undefined) throw new LineError('LINE_NOT_FOUND', `No such line: ${config.agentId}#${label}`)
    if (row.lifecycle === 'retired') throw new LineError('LINE_RETIRED', `Line ${label} is retired; create or replace it instead`, { line: label })
    if (rebinding.has(label) || restarting.has(label) || row.lifecycle === 'rebinding') throw new LineError('LINE_REBIND_BUSY', `Line ${label} is already restarting or rebinding`, { line: label })
    const now = Date.now()
    const lease = store.listLines(now).find(line => line.label === label)?.lease ?? null
    const leaseLive = lease !== null && Number(lease.expiresAt) > now && String(lease.instanceId) === String(config.instanceId)
    const sessionLive = ctx.agents.get(row.session_id) !== undefined
    if (leaseLive && sessionLive) {
      return { line: label, lifecycle: row.lifecycle, action: 'none', status: 'online', already: true, sessionId: row.session_id, previousSessionId: null }
    }
    if (typeof ctx.sessionController?.create !== 'function') throw new LineError('LINE_CAPABILITY_MISSING', 'session.create is unavailable; cannot rebuild a Session')
    const text = cwd === undefined || cwd === null ? '' : String(cwd).trim()
    // P3-B-c1：预约必须在 create **之前**。否则并发进来的第二个 restart 会各建一个 Session，
    // 败者留下孤儿（失败可见、代价不可见）。预约 + try/finally 保证成功/失败/抛错三条路径都释放。
    restarting.add(label)
    let createdSessionId = null
    try {
      // 0.16.0 ④b：继承**旧 Session** 的 cwd（不继承调用方/管理者 cwd）；取不到就空建并标 workspaceFallback（不伪造归组）。
      const oldStat = await sessionStat(row.session_id)
      const inheritedCwd = oldStat?.header?.cwd ?? null
      const inheritedWs = await workspaceOf(inheritedCwd)
      const workspaceFallback = inheritedCwd === null || inheritedCwd === undefined || inheritedWs.attached !== true
      const createOpts = inheritedCwd === null || inheritedCwd === undefined
        ? { agentPreset: config.childPreset }
        : { cwd: String(inheritedCwd), agentPreset: config.childPreset }
      const created = await ctx.sessionController.create(createOpts)
      createdSessionId = String(created.sessionId)
      const newSessionId = createdSessionId
      if (ctx.agents.get(newSessionId) === undefined) throw new LineError('LINE_SESSION_NOT_FOUND', `New Session is not live: ${newSessionId}`, { sessionId: newSessionId })
      if (row.lifecycle === 'hibernating') {
        store.setLifecycle({ agentId: config.agentId, line: label, lifecycle: 'active', actor, reason: reason === undefined ? 'line_restart' : String(reason) })
      }
      const result = await rebindLine({ label, sessionId: newSessionId, actor, reason: reason === undefined ? 'line_restart' : String(reason), migrate: 'queued', notify: false, token: RESTART_TOKEN, createdFresh: true })
      return {
        line: label, lifecycle: 'active', action: 'restarted', status: 'online', already: false,
        sessionId: newSessionId, previousSessionId: result.oldSessionId, generation: result.generation, counts: result.counts,
        workspace: { attached: inheritedWs.attached, workspaceId: inheritedWs.workspaceId },
        workspaceFallback,
      }
    } catch (error) {
      // 会话已建出但没绑上 => 孤儿：先登记（+打标），再照常抛错。
      if (createdSessionId !== null) await stampRestartOrphan({ label, sessionId: createdSessionId, actor, reason, error })
      throw error
    } finally {
      restarting.delete(label)
    }
  }

  /** 0.11.2 P1-02: tag the old Session on replace/retire via the official session controller. */
  const retirementStamp = () => {
    const d = new Date()
    return String(d.getFullYear()).slice(2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0')
  }
  const tagRetiredSession = async (sessionId, title) => {
    if (sessionId === undefined || sessionId === null || sessionId === '') return false
    if (typeof ctx.sessionController?.rename !== 'function') return false
    const base = String(title ?? '').trim() || String(sessionId)
    if (base.startsWith('【退役')) return false
    try {
      await ctx.sessionController.rename({ sessionId: String(sessionId), title: '【退役' + retirementStamp() + '】' + base })
      return true
    } catch (error) {
      ctx.logger?.warn?.('agent-lines: retitle old Session %s failed: %s', String(sessionId), String(error?.message ?? error))
      return false
    }
  }
  const retireLine = async ({ label, actor, reason }) => {
    if (label === config.createFrom) throw new LineError('LINE_MANAGER_RETIRE_UNSUPPORTED', 'The manager line cannot be retired', { line: label })
    const row = store.getLineRow(config.agentId, label)
    if (row === undefined) throw new LineError('LINE_NOT_FOUND', `No such line: ${config.agentId}#${label}`)
    const def = [...lineDefs.values()].find(line => line.label === label)
    if (def !== undefined) def.lifecycle = 'retired'
    await stopLoopFor(label)
    const updated = store.retire({ agentId: config.agentId, line: label, actor, reason })
    const retiredTitleTagged = row.lifecycle === 'retired' ? false : await tagRetiredSession(row.session_id, row.title ?? row.role ?? label)
    return { line: label, lifecycle: updated.lifecycle, action: row.lifecycle === 'retired' ? 'none' : 'retired', status: 'offline', counts: updated.counts, already: row.lifecycle === 'retired', retiredTitleTagged }
  }

  const hibernateLine = async ({ label: rawLabel, actor, reason }) => {
    const label = validateLineLabel(rawLabel)
    if (label === config.createFrom) throw new LineError('LINE_MANAGER_HIBERNATE_UNSUPPORTED', 'The manager line cannot be hibernated', { line: label })
    const row = store.getLineRow(config.agentId, label)
    if (row === undefined) throw new LineError('LINE_NOT_FOUND', `No such line: ${config.agentId}#${label}`)
    if (row.lifecycle === 'retired') throw new LineError('LINE_RETIRED', `Line ${label} is retired`, { line: label })
    if (row.lifecycle === 'rebinding') throw new LineError('LINE_REBIND_BUSY', `Line ${label} is rebinding; try again after the rebind finishes`, { line: label })
    if (row.lifecycle === 'hibernating') return { line: label, lifecycle: 'hibernating', action: 'none', status: 'offline', already: true }
    const def = [...lineDefs.values()].find(line => line.label === label)
    if (def !== undefined) def.lifecycle = 'hibernating'
    await stopLoopFor(label)
    try { store.release({ agentId: config.agentId, line: label, instanceId: config.instanceId }) } catch { /* loop may not have held a lease */ }
    const updated = store.setLifecycle({ agentId: config.agentId, line: label, lifecycle: 'hibernating', actor, reason: reason === undefined ? 'line_hibernate' : String(reason) })
    return { line: label, lifecycle: updated.lifecycle, action: 'hibernated', status: 'offline', already: false, counts: store.messageCounts({ agentId: config.agentId, line: label }) }
  }

  // 0.16.0 ①：一键恢复（契约 §1）。七级阶梯，先命中先返回；未授权重启时返回 blocked 而不是抛错。
  const recoverLine = async ({ label: rawLabel, actor, reason, allowRestart = false }) => {
    const label = validateLineLabel(rawLabel)
    if (label === config.createFrom) throw new LineError('LINE_MANAGER_RECOVER_UNSUPPORTED', 'The manager line is recovered with line_claim_manager, not line_recover', { line: label })
    const row = store.getLineRow(config.agentId, label)
    if (row === undefined) throw new LineError('LINE_NOT_FOUND', 'No such line: ' + config.agentId + '#' + label)
    if (row.lifecycle === 'retired') throw new LineError('LINE_RETIRED', 'Line ' + label + ' is retired; create or replace it instead', { line: label })
    const cls = await recoveryClass(row)
    // 反向开关（判据用，默认关闭）：1=跳过「醒着」阶梯；2=跳过「本行 Session 在盘」阶梯；3=未授权时抛错；4=restarted 时 needsHandoff 恒 false。
    const recoverReverse = process.env.DSH_RECOVER_REVERSE || ''
    const previousSessionIds = store.previousSessionIds({ agentId: config.agentId, line: label, limit: 5 })
    const cwd = cls.stat?.header?.cwd ?? null
    const workspace = await workspaceOf(cwd)
    const base = { line: label, previousSessionIds, workspace, deprecatedAction: null }
    if (recoverReverse !== '1' && cls.sessionLive && cls.leaseLive) {
      return { ...base, action: 'none', reasonCode: null, contextPreserved: true, sessionId: row.session_id, needsHandoff: false, blocked: null, message: '该线已在线且持租约，无需恢复' }
    }
    if (row.lifecycle === 'hibernating') {
      await wakeLine({ label, actor, reason: reason === undefined ? 'line_recover' : String(reason) })
      return { ...base, action: 'resumed', reasonCode: cls.reasonCode, contextPreserved: true, sessionId: row.session_id, needsHandoff: false, blocked: null, message: '已唤醒休眠线（Session 未变，上下文保留）' }
    }
    if (recoverReverse !== '2' && cls.hasSessionId && !cls.sessionLive && cls.onDisk) {
      const r1 = await rebindLine({ label, sessionId: row.session_id, actor, reason: reason === undefined ? 'line_recover_self' : String(reason) })
      return { ...base, action: 'rebound', reasonCode: cls.reasonCode, contextPreserved: true, sessionId: r1.newSessionId, needsHandoff: false, blocked: null, message: '已绑回原 Session（上下文保留），消息继续按队列投递' }
    }
    for (const sid of previousSessionIds) {
      if (!(await sessionExists(sid))) continue
      const r2 = await rebindLine({ label, sessionId: sid, actor, reason: reason === undefined ? 'line_recover_prev' : String(reason) })
      return { ...base, action: 'rebound', reasonCode: cls.reasonCode, contextPreserved: true, sessionId: r2.newSessionId, needsHandoff: false, blocked: null, message: '已绑回上一代 Session（上下文保留），消息继续按队列投递' }
    }
    if (allowRestart !== true) {
      if (recoverReverse === '3') throw new LineError('LINE_LEASE_HELD', 'reverse: restart-not-allowed simulated as throw')
      return { ...base, action: 'none', reasonCode: cls.reasonCode, contextPreserved: true, sessionId: row.session_id, needsHandoff: true, blocked: 'restart-not-allowed', message: '需要重建 Session 才能恢复，但本次未获允许（allowRestart=false）；确认可丢失上下文后再调 line_recover({line, allowRestart:true})' }
    }
    const r3 = await restartLine({ label, actor, reason: reason === undefined ? 'line_recover_restart' : String(reason) })
    return {
      ...base, action: 'restarted', reasonCode: cls.reasonCode, contextPreserved: false, sessionId: r3.sessionId,
      workspace: r3.workspace ?? workspace, needsHandoff: recoverReverse !== '4', blocked: null,
      message: '已新建 Session 恢复投递：新 Session 无上下文' + (r3.workspaceFallback === true ? '、未继承到旧 workspace（workspaceFallback）' : '、已按旧 cwd 归组') + '，请补一条交接（目标/进度/未完成项/关键文件）',
    }
  }
  const wakeLine = async ({ label: rawLabel, actor, reason }) => {
    const label = validateLineLabel(rawLabel)
    const row = store.getLineRow(config.agentId, label)
    if (row === undefined) throw new LineError('LINE_NOT_FOUND', `No such line: ${config.agentId}#${label}`)
    if (row.lifecycle === 'retired') throw new LineError('LINE_RETIRED', `Line ${label} is retired; create or replace it instead`, { line: label })
    // W6/J-W1b：already 只表示「重复调用」，当前状态另给 action/status；
    // 非 hibernating 的线必须先证明「真的醒着」（Session 在本进程 + 本实例持有效租约），否则回 needsRestart。
    if (row.lifecycle !== 'hibernating') {
      const now = Date.now()
      const lease = store.listLines(now).find(line => line.label === label)?.lease ?? null
      const leaseLive = lease !== null && Number(lease.expiresAt) > now && String(lease.instanceId) === String(config.instanceId)
      const sessionLive = ctx.agents.get(row.session_id) !== undefined
      // 0.16.0 ④a（J-ST-b）：recoverable 与 line_status 同名同义——统一为 sessionExists（进程内 live 或持久层可解析），
      // 不再只看本进程；否则「盘上可绑回的 Session」在两处会给出相反答案（0.15.3 的同名异义缺陷）。
      const sessionExistsNow = sessionLive ? true : await (async () => {
        const persistence = ctx.get?.('sessionPersistence')
        if (persistence?.stat === undefined) return true
        try { return (await persistence.stat(row.session_id)) !== undefined } catch { return false }
      })()
      if (leaseLive && sessionLive) {
        return { line: label, lifecycle: row.lifecycle, action: 'none', status: 'online', already: true, sessionId: row.session_id }
      }
      // 0.16.0 ②③（契约 §2/§3）：reasonCode 拆四码 + 旧码兼容位。判定优先级：unbound > gone > out-of-process > lease-missing。
      // 注意：lease-missing 仅在「Session 可解析」时成立——否则会把「Session 没了」误报成「只是没租约」。
      const hasSessionId = row.session_id !== undefined && row.session_id !== null && String(row.session_id).trim() !== ''
      // 反向开关（判据用）：DSH_RECOVERY_CODE_REVERSE=1 ⇒ 把 out-of-process 误判成 gone（R-RS-3 必红）。
      const recoveryReverse = process.env.DSH_RECOVERY_CODE_REVERSE || ''
      const reasonCode = !hasSessionId
        ? 'session-unbound'
        : (!sessionLive && !sessionExistsNow ? 'session-gone'
            : (!sessionLive && sessionExistsNow ? (recoveryReverse === '1' ? 'session-gone' : 'session-out-of-process') : 'lease-missing'))
      // 旧码兼容位（一版，0.17.0 删）：按 0.15.x 的三码语义尽力回填，供按旧串分支的调用方过渡。
      const legacyReasonCode = recoveryReverse === '2'
        ? 'session-missing'  // 反向开关 2：不映射（R-RS-4 必红）
        : (sessionLive === false && leaseLive === false
            ? 'session-and-lease-missing'
            : (sessionLive === false ? 'session-missing' : 'lease-not-held'))
      // 0.15.3（小说反馈）：needsRestart ≠ 只能 restart——旧 Session 还活着时先试 line_rebind(oldSessionId)（上下文保留），
      // hint 给可执行下一步；restartable 保留兼容（旧调用方读它决定是否允许 restart）。
      // 0.16.0 ③：hint 按码分叉（旧实现 lease-not-held 也劝 rebind，会让调用方撞 LINE_LEASE_HELD）。
      const HINTS = {
        'session-unbound': '该线没有绑定任何 Session：用 line_rebind 绑一个可用 Session，或用 line_restart 重建（新 Session 无上下文，需补交接）',
        'session-gone': '旧 Session 已彻底丢失（进程与持久层都没有）：只能 line_restart 重建（新 Session 无上下文、不继承 workspace，需补交接）',
        'session-out-of-process': 'Session 在持久层但不在本进程：先 line_rebind(line, oldSessionId) 绑回（上下文保留），不要直接 line_restart',
        'lease-missing': 'Session 可用但本实例没有有效租约：不要抢租约（会 LINE_LEASE_HELD），等对方释放后重试 line_wake',
      }
      const hint = HINTS[reasonCode]
      // 0.16.0 ②：action 改名 needsRestart → needsRecovery，新增布尔 needsRecovery + 兼容位 deprecatedAction（一版，0.17.0 删）。
      // 已恢复分支（action:none 等）不得带这两个兼容位（J-NR-b）。
      // 端到端反向开关（判据用，默认关闭）：DSH_RECOVERY_COMPAT_REVERSE=1 ⇒ 去掉兼容位（J-NR-e2e 必红）；=2 ⇒ lease-missing 的 hint 改劝 rebind（J-RS-e2e 必红）。
      const compatReverse = process.env.DSH_RECOVERY_COMPAT_REVERSE || ''
      const out = { line: label, lifecycle: row.lifecycle, action: 'needsRecovery', reasonCode, restartable: true, already: false, sessionId: row.session_id, recoverable: sessionExistsNow, hint }
      if (compatReverse !== '1') { out.needsRecovery = true; out.deprecatedAction = 'needsRestart'; out.legacyReasonCode = legacyReasonCode }
      if (compatReverse === '2') out.hint = 'Session 可用但本实例没有有效租约：先 line_rebind(line, oldSessionId) 绑回再试'
      return out
    }
    if (!(await sessionExists(row.session_id))) throw new LineError('LINE_SESSION_NOT_FOUND', `Session is not live or persisted: ${row.session_id}`, { sessionId: row.session_id })
    store.acquire({ agentId: config.agentId, line: label, sessionId: row.session_id, instanceId: config.instanceId, ttlMs: config.leaseTtlMs, role: row.role })
    store.setLifecycle({ agentId: config.agentId, line: label, lifecycle: 'active', actor, reason: reason === undefined ? 'line_wake' : String(reason) })
    const def = [...lineDefs.values()].find(line => line.label === label) ?? {
      agentId: config.agentId, label, sessionId: row.session_id, lineId: lineId(config.agentId, label), role: row.role, title: row.title ?? row.role ?? label,
    }
    def.lifecycle = 'active'
    lineDefs.set(def.sessionId, def)
    startLoop(def)
    const live = ctx.agents.get(def.sessionId)
    if (live !== undefined) bindAgent(live)
    return { line: label, lifecycle: 'active', action: 'resumed', status: 'online', already: false, sessionId: def.sessionId }
  }

  const renameLine = async ({ label, title, actor }) => {
    const row = store.getLineRow(config.agentId, label)
    if (row === undefined) throw new LineError('LINE_NOT_FOUND', `No such line: ${config.agentId}#${label}`)
    const updated = store.setTitle({ agentId: config.agentId, line: label, title, actor })
    const def = [...lineDefs.values()].find(line => line.label === label)
    if (def !== undefined) def.title = updated.title
    try { await ctx.sessionController?.rename?.({ sessionId: row.session_id, title: updated.title || title }) } catch { /* blank session can rename later */ }
    return { line: label, title: updated.title }
  }

  const initTeam = async ({ overwrite = false, teamRoot = null, teamName = null, exec = null } = {}) => {
    let root
    const tr = teamRoot === null || teamRoot === undefined ? '' : String(teamRoot).trim()
    const tn = teamName === null || teamName === undefined ? '' : String(teamName).trim()
    if (tr !== '' && tn !== '') root = join(tr, tn)
    else if (tr !== '') root = tr
    else if (tn !== '') {
      let base = config.teamRoot === null || config.teamRoot === undefined ? '' : String(config.teamRoot).trim()
      if (base === '') base = String(exec?.agent?.session?.header?.cwd ?? '').trim()
      if (base === '') throw new LineError('LINE_TEAM_ROOT_REQUIRED', 'teamRoot is not configured and the manager Session has no cwd')
      root = join(base, tn)
    } else throw new LineError('LINE_TEAM_NAME_REQUIRED', 'teamRoot or teamName is required: pass the final team dir (teamRoot) or the team name (teamName); with both, teamRoot is the parent and teamName is the subdir (do not initialize the workspace root)')
    const lines = [...lineDefs.values()].map(line => ({ label: line.label, role: line.role, title: line.title }))
    return { ...initTeamWorkspace({ teamRoot: root, lines, managerLabel: config.createFrom, overwrite }), teamName: basename(root) }
  }

  const setRoleLine = async ({ label, role, actor }) => {
    const row = store.getLineRow(config.agentId, label)
    if (row === undefined) throw new LineError('LINE_NOT_FOUND', `No such line: ${config.agentId}#${label}`)
    const updated = store.setRole({ agentId: config.agentId, line: label, role, actor })
    const def = [...lineDefs.values()].find(line => line.label === label)
    if (def !== undefined) def.role = updated.role
    return { line: label, role: updated.role }
  }

  /** 0.11.0-28: wait until the new Session's list projection flips blank=false (first turn started). */
  const waitForVisible = async (ctx, sessionId, timeoutMs = 4000) => {
    const projections = ctx.get?.('sessionProjections')
    if (projections?.snapshot === undefined) return false
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const agent = ctx.agents.get(sessionId)
      if (agent !== undefined) {
        try {
          const meta = projections.snapshot(agent.session, ['sessionListMetadata'])?.values?.sessionListMetadata
          if (meta === undefined) return false
          if (meta.blank === false) return true
        } catch { return false }
      }
      await new Promise(resolve => setTimeout(resolve, 120))
    }
    return false
  }
  const replaceLine = async (existing, args, exec) => {
    if (existing.label === config.createFrom) throw new LineError('LINE_MANAGER_REBIND_UNSUPPORTED', 'The manager line cannot be replaced', { line: existing.label })
    const existingRow = store.getLineRow(config.agentId, existing.label)
    if ((existingRow?.lifecycle ?? existing.lifecycle) === 'hibernating') {
      throw new LineError('LINE_HIBERNATING', `Line ${existing.label} is hibernating; wake it with line_wake first`, { line: existing.label })
    }
    if (existing.lifecycle === 'active' && args.force !== true) {
      throw new LineError('LINE_REPLACE_ACTIVE', `Line ${existing.label} is active; pass force:true to replace it`, { line: existing.label, lifecycle: existing.lifecycle })
    }
    if (args.migrate === 'none') {
      const backlog = store.messageCounts({ agentId: config.agentId, line: existing.label })
      if (backlog.queued + backlog.claimed > 0) {
        throw new LineError('LINE_BACKLOG_NOT_EMPTY', `Line ${existing.label} has ${backlog.queued + backlog.claimed} queued/claimed messages`, { line: existing.label, counts: backlog })
      }
    }
    const baseCwd = exec?.agent?.session?.header?.cwd ?? process.cwd()
    if (args.workspace !== undefined && args.cwd !== undefined) throw new LineError('LINE_INVALID_ARGUMENT', 'workspace and cwd are mutually exclusive')
    const cwd = args.cwd === undefined || String(args.cwd).trim() === '' ? baseCwd : resolve(baseCwd, String(args.cwd).trim())
    const targetWorkspace = args.workspace !== undefined ? await resolveWorkspace(args.workspace, { soft: true }) : await managerWorkspace(baseCwd)
    const role = args.role === undefined || args.role === null ? null : String(args.role).trim() || null
    const title = args.title === undefined || args.title === null ? (role || existing.title || existing.role || existing.label) : String(args.title).trim().slice(0, 120)
    const sessionId = `session-${randomUUID()}`
    const created = await ctx.sessionController.create({
      sessionId,
      ...(targetWorkspace === undefined ? { cwd } : { workspaceId: targetWorkspace.id }),
      agentPreset: args.agentPreset === undefined ? config.childPreset : String(args.agentPreset),
    })
    const actualSessionId = created.sessionId
    const result = await rebindLine({
      label: existing.label, sessionId: actualSessionId, actor: (exec && exec.agent && exec.agent.session && exec.agent.session.id) || null,
      reason: String(args.reason || 'line_create replace'), migrate: args.migrate === 'none' ? 'none' : 'queued', force: args.force === true, notify: false,
    })
    const effectiveRole = role ?? existing.role ?? existing.label
    const newDef = lineDefs.get(actualSessionId)
    if (newDef !== undefined) {
      newDef.role = effectiveRole
      newDef.title = title
      try { store.setTitle({ agentId: config.agentId, line: existing.label, title }) } catch { /* best effort */ }
    }
    let bootstrapQueued = false
    const wantBootstrap = config.bootstrapOnCreate !== false
    if (wantBootstrap) {
      const creator = lineDefs.get(exec.agent.session.id)
      if (creator !== undefined) {
        try {
          store.send({
            agentId: config.agentId, fromLine: creator.label, to: existing.label,
            text: `[Agent Line] ${existing.label} replaced. You are ${role ?? existing.role ?? existing.label}. Read the handoff file before starting; this is an identity message, do not modify files yet.`,
            noReply: true, maxReplyDepth: config.maxReplyDepth, maxMessageBytes: config.maxMessageBytes,
          })
          bootstrapQueued = true
        } catch (error) { ctx.logger?.warn?.('agent-lines: replace bootstrap failed: %s', String(error)) }
      }
    }
    const retiredTitleTagged = await tagRetiredSession(result.oldSessionId, existing.title ?? existing.role ?? existing.label)
    return {
      line: existing.label, sessionId: actualSessionId, oldSessionId: result.oldSessionId,
      role: effectiveRole, title, created: true, replaced: true, generation: result.generation, counts: result.counts,
      retiredTitleTagged,
      cwd: targetWorkspace?.path ?? cwd, workspaceId: targetWorkspace?.id ?? null, bootstrapQueued,
      bootstrapForced: args.bootstrap === false && wantBootstrap,
      visibleInSidebar: bootstrapQueued ? await waitForVisible(ctx, actualSessionId, 4000) : false,
      workspaceFallback: args.workspace !== undefined && targetWorkspace === undefined ? 'registry-unavailable' : null,
    }
  }

  const createLine = async (args, exec) => {
    requireCapability(probeCapabilities(ctx), 'session.create')
    if (closed) throw new LineError('LINE_CLOSED', 'The agent-lines plugin is shutting down')
    if (!config.allowCreate) throw new LineError('LINE_CREATE_DISABLED', 'line_create is disabled by config')
    const label = validateLineLabel(args.label)
    const existing = store.getLineRow(config.agentId, label)
    if (existing !== undefined) {
      if (args.replace === true) return replaceLine(existing, args, exec)
      return { line: existing.label, sessionId: existing.session_id, role: existing.role, title: existing.title ?? existing.role ?? existing.label, lifecycle: existing.lifecycle, created: false }
    }
    if (store.countLines(config.agentId) >= config.maxLines) {
      throw new LineError('LINE_LIMIT', `Line limit reached: ${config.maxLines}`, { maxLines: config.maxLines })
    }
    const baseCwd = exec?.agent?.session?.header?.cwd ?? process.cwd()
    if (args.workspace !== undefined && args.cwd !== undefined) {
      throw new LineError('LINE_INVALID_ARGUMENT', 'workspace and cwd are mutually exclusive')
    }
    const cwd = args.cwd === undefined || String(args.cwd).trim() === ''
      ? baseCwd
      : resolve(baseCwd, String(args.cwd).trim())
    const targetWorkspace = args.workspace !== undefined
      ? await resolveWorkspace(String(args.workspace), { soft: true })
      : await managerWorkspace(baseCwd)
    const role = args.role === undefined || args.role === null ? null : String(args.role).trim() || null
    const title = args.title === undefined || args.title === null ? (role || label) : String(args.title).trim().slice(0, 120)
    const sessionId = `session-${randomUUID()}`
    const created = await ctx.sessionController.create({
      sessionId,
      ...(targetWorkspace === undefined ? { cwd } : { workspaceId: targetWorkspace.id }),
      agentPreset: args.agentPreset === undefined ? config.childPreset : String(args.agentPreset),
    })
    const creator = lineDefs.get(exec.agent.session.id)
    const actualSessionId = created.sessionId
    const def = { agentId: config.agentId, label, sessionId: actualSessionId, lineId: lineId(config.agentId, label), role, title, createdBy: creator?.lineId ?? null, lifecycle: 'active', generation: 1 }
    try {
      store.acquire({
        agentId: config.agentId,
        line: label,
        sessionId: actualSessionId,
        instanceId: config.instanceId,
        ttlMs: config.leaseTtlMs,
        role,
        createdBy: def.createdBy,
      })
    } catch (error) {
      if (error !== null && typeof error === 'object') {
        error.detail = { ...(error.detail ?? {}), sessionId: actualSessionId }
      }
      ctx.logger?.warn?.('agent-lines: created Session %s but failed to register line %s', actualSessionId, label)
      throw error
    }
    try { store.setTitle({ agentId: config.agentId, line: label, title }) } catch { /* title is best-effort after acquire */ }
    lineDefs.set(actualSessionId, def)
    startLoop(def)
    const agent = ctx.agents.get(actualSessionId)
    if (agent !== undefined) bindAgent(agent)
    let bootstrapQueued = false
    const wantBootstrap = config.bootstrapOnCreate !== false
    if (wantBootstrap && creator !== undefined) {
      try {
        store.send({
          agentId: config.agentId,
          fromLine: creator.label,
          to: label,
          text: `[Agent Line] ${label} onboarding. You are ${role ?? label}. This is an identity message: do not start work and do not modify files. Acknowledge briefly if needed, then wait for the manager's first task.`,
          noReply: true,
          maxReplyDepth: config.maxReplyDepth,
          maxMessageBytes: config.maxMessageBytes,
        })
        bootstrapQueued = true
      } catch (error) {
        ctx.logger?.warn?.('agent-lines: line %s created but onboarding bootstrap failed: %s', label, String(error))
      }
    }
    return {
      line: label,
      sessionId: actualSessionId,
      role,
      title,
      lifecycle: 'active',
      cwd: targetWorkspace?.path ?? cwd,
      workspaceId: targetWorkspace?.id ?? null,
      created: true,
      materialized: false,
      bootstrapForced: args.bootstrap === false && wantBootstrap,
      visibleInSidebar: bootstrapQueued ? await waitForVisible(ctx, actualSessionId, 4000) : false,
      bootstrapQueued,
      workspaceFallback: args.workspace !== undefined && targetWorkspace === undefined ? 'registry-unavailable' : null,
      hint: bootstrapQueued
        ? 'Onboarding message queued; the Session becomes visible after its first turn.'
        : 'No bootstrap queued; send a standby message or refresh after the first delivery.',
    }
  }

  try {
    const binding = store.getManagerBinding(config.agentId)
    const startupLines = []
    for (const def of config.lines) {
      let effective = def
      if (def.label === config.createFrom && binding !== undefined && await sessionExists(binding.session_id)) {
        effective = { ...def, sessionId: binding.session_id }
      }
      startupLines.push(effective)
    }
    for (const def of startupLines) {
      if (def.sessionId === '') {
        ctx.logger?.info?.('agent-lines: manager %s is unbound; waiting for claim', def.label)
        continue
      }
      const stored = store.getLineRow(config.agentId, def.label)
      if (stored !== undefined && stored.lifecycle !== 'active') {
        ctx.logger?.info?.('agent-lines: line %s is %s; skipping delivery loop', def.label, stored.lifecycle)
        continue
      }
      if (!(await sessionExists(def.sessionId))) {
        ctx.logger?.warn?.('agent-lines: Session %s for line %s is missing; line stays unbound until claimed', def.sessionId, def.label)
        lineDefs.set(def.sessionId, { ...def, missing: true })
        continue
      }
      store.acquire({
        agentId: config.agentId,
        line: def.label,
        sessionId: def.sessionId,
        instanceId: config.instanceId,
        ttlMs: config.leaseTtlMs,
        role: def.role,
      })
      const effective = { ...def, title: lineTitle(def, stored), lifecycle: 'active', generation: Number(stored?.generation ?? 1) }
      lineDefs.set(def.sessionId, effective)
      startLoop(effective)
    }
    cleanupFns.push(ctx.on('agent/created', ({ agent }) => { bindAgent(agent) }))
    cleanupFns.push(ctx.on('agent/disposed', ({ agent }) => { unbindAgent(agent) }))
    if (config.allowCreate) {
      const managerLineId = lineId(config.agentId, config.createFrom)
      for (const row of store.listLines()) {
        if (row.created_by !== managerLineId || lineDefs.has(row.session_id)) continue
        if (row.lifecycle !== 'active') continue
        if (!(await sessionExists(row.session_id))) {
          ctx.logger?.warn?.('agent-lines: dynamic line %s has no persisted Session; skipped restore', row.label)
          continue
        }
        try {
          store.acquire({
            agentId: config.agentId,
            line: row.label,
            sessionId: row.session_id,
            instanceId: config.instanceId,
            ttlMs: config.leaseTtlMs,
            role: row.role,
            createdBy: row.created_by,
          })
          const def = { agentId: config.agentId, label: row.label, sessionId: row.session_id, lineId: row.line_id, role: row.role, title: lineTitle({ role: row.role, label: row.label }, row), createdBy: row.created_by, lifecycle: 'active', generation: Number(row.generation ?? 1) }
          lineDefs.set(row.session_id, def)
          startLoop(def)
        } catch (error) {
          ctx.logger?.warn?.('agent-lines: could not restore line %s: %s', row.label, String(error))
          recordRestoreFailure(row, error)
          pendingRestores.set(row.line_id, { label: row.label })
        }
      }
    }
    statusDisposer = registerStatusTool(ctx, { config, store, lineDefs })
    if (config.allowClaim) {
      claimDisposer = registerClaimTool(ctx, { config, lineDefs, rebindManager })
      claimTimer = setInterval(() => {
        void processClaims()
        void retryPendingRestores().catch(error => ctx.logger?.warn?.('agent-lines: restore retry failed: %s', String(error)))
      }, Math.max(200, config.pollMs))
      claimTimer.unref?.()
      void processClaims()
    }
    tokenTimer = setInterval(() => {
      try {
        const now = Date.now()
        for (const def of lineDefs.values()) {
          if (def.missing === true) continue
          if (def.lifecycle !== undefined && def.lifecycle !== 'active') continue
          const activity = activityOf(ctx, def.sessionId)
          if (activity === null) continue
          try {
            store.recordTokenSampleIfChanged({ agentId: config.agentId, line: def.label, decodeTokens: activity.decodeTokens, outputTokens: activity.outputTokens, inputTokens: activity.inputTokens, cacheReadTokens: activity.cacheReadTokens, cacheWriteTokens: activity.cacheWriteTokens, totalTokens: activity.totalTokens, turns: activity.turns, steps: activity.steps, sessionId: def.sessionId, now })
          } catch { /* best effort: sampling must never break delivery */ }
        }
        if (lastTokenPruneAt === 0 || now - lastTokenPruneAt >= 3_600_000) {
          lastTokenPruneAt = now
          try { store.pruneTokenSamples({ agentId: config.agentId, before: now - config.tokenRetentionDays * 86_400_000 }) } catch { /* best effort */ }
        }
        void retryPendingRestores().catch(error => ctx.logger?.warn?.('agent-lines: restore retry failed: %s', String(error)))
      } catch { /* best effort */ }
    }, config.tokenSampleMs)
    tokenTimer.unref?.()
    for (const agent of ctx.agents.list()) bindAgent(agent)
    ctx.effect(() => {
      return async () => {
        closed = true
        for (const dispose of cleanupFns.reverse()) {
          try { dispose?.() } catch { /* best effort */ }
        }
        for (const agent of ctx.agents.list()) unbindAgent(agent)
        bindings.clear()
        if (claimTimer !== undefined) clearInterval(claimTimer)
        if (tokenTimer !== undefined) clearInterval(tokenTimer)
        try { statusDisposer?.() } catch { /* best effort */ }
        try { claimDisposer?.() } catch { /* best effort */ }
        for (const loop of loops.reverse()) {
          try { await loop.stop() } catch (error) { ctx.logger?.warn?.('agent-lines: loop stop failed: %s', String(error)) }
        }
        try { process.off('exit', releaseAll) } catch { /* best effort */ }
        store.close()
      }
    })
    ctx.logger?.info?.('agent-lines: serving %d line(s) for %s (db %s)', lineDefs.size, config.agentId, config.dbPath)
  } catch (error) {
    closed = true
    if (claimTimer !== undefined) clearInterval(claimTimer)
    if (tokenTimer !== undefined) clearInterval(tokenTimer)
    try { statusDisposer?.() } catch { /* best effort */ }
    try { claimDisposer?.() } catch { /* best effort */ }
    try { process.off('exit', releaseAll) } catch { /* best effort */ }
    for (const dispose of cleanupFns.reverse()) { try { dispose?.() } catch { /* best effort */ } }
    for (const loop of loops.reverse()) { try { await loop.stop() } catch { /* best effort */ } }
    for (const def of config.lines) {
      try { store.release({ agentId: config.agentId, line: def.label, instanceId: config.instanceId }) } catch { /* best effort */ }
    }
    store.close()
    throw error
  }
}
