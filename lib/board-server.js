import { createServer } from 'node:http'
import { resolvePriority } from './priority-config.mjs'  // 审计⑥：看板与配置解析共用同一份默认值
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseCharter } from './team-workspace.js'
import { loadTeamWorkspace } from './team-workspace.js'
import { readTeamGoal, readDecisions, resolveTeamRootDir } from './team-init.js'
import { fileURLToPath } from 'node:url'
import { buildStatusSnapshot } from './status-snapshot.js'

const HTML_PATH = fileURLToPath(new URL('../web/board.html', import.meta.url))
const ECHARTS_PATH = fileURLToPath(new URL('../web/vendor/echarts.min.js', import.meta.url))
const WORKITEM_HTML_PATH = fileURLToPath(new URL('../web/workitem.html', import.meta.url))
const MEMBER_HTML_PATH = fileURLToPath(new URL('../web/member.html', import.meta.url))
const LEGACY_HTML_PATH = fileURLToPath(new URL('../web/board-legacy.html', import.meta.url))
const BOARD20_CSS_PATH = fileURLToPath(new URL('../web/vendor/board-2.0.css', import.meta.url))
const BOARD2_CORE_PATH = fileURLToPath(new URL('../web/vendor/board2-core.js', import.meta.url))
const BOARD2_GAP_PATH = fileURLToPath(new URL('../web/vendor/board2-gap.js', import.meta.url))
// 0.14.3 P2（E3.2）：块清单独家事实源在仓内 criteria/，由服务端只读提供，页面不写死分母
const EMPTY_STATE_BLOCKS_PATH = fileURLToPath(new URL('../criteria/empty-state-blocks.json', import.meta.url))
// 词表/D 映射同源：页面从服务端读仓内 criteria/empty-state-reasons.json，禁止在 JS 里硬编码词表
const EMPTY_STATE_REASONS_PATH = fileURLToPath(new URL('../criteria/empty-state-reasons.json', import.meta.url))
const BOARD2_DATA_PATH = fileURLToPath(new URL('../web/vendor/board2-data.js', import.meta.url))
const BOARD2_COST_PATH = fileURLToPath(new URL('../web/vendor/board2-cost.js', import.meta.url))
const BOARD2_PLUGIN_CSS_PATH = fileURLToPath(new URL('../web/vendor/board2-plugin.css', import.meta.url))
const BOARD_L15_CSS_PATH = fileURLToPath(new URL('../web/vendor/board-l15.css', import.meta.url))
const VERSION = (() => { try { return JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version } catch { return null } })()

/** BOARD2 feature flag (0.13.0 Board 2.0). Default ON: serve the new board shell.
 *  Explicit off (0/false/off/no) serves web/board-legacy.html (frozen 0.12.0 view) and 404s the new pages/APIs. */
const BOARD2_OFF = (() => {
  const raw = String(process.env.DSH_AGENT_LINES_BOARD2 ?? '').trim().toLowerCase()
  return raw === '0' || raw === 'false' || raw === 'off' || raw === 'no'
})()
const BOARD2_DEFAULT = !BOARD2_OFF

/** Read the team-root sidecar written next to lines.db by the plugin (best-effort). */
export function readTeamRootSidecar(dir) {
  try {
    const value = readFileSync(join(dir, 'team-root'), 'utf8').trim()
    return value === '' ? null : value
  } catch { return null }
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' })
  res.end(text)
}

async function readSnapshot(dir, name, attempts = 3) {
  // 快照可能正被写入（truncate 后尚未写完）-> 读到半截 JSON。此刻丢一次重试就能拿到完整文件，
  // 比把半截内容当「没有数据」返回安全（后者会让页面渲染成空态，正是 e2e 5% flake 的现场）。
  let lastError = null
  for (let i = 0; i < attempts; i++) {
    try { return JSON.parse(await readFile(join(dir, name), 'utf8')) } catch (error) {
      if (error?.code === 'ENOENT') return null
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
  }
  throw lastError
}

function asArray(value) {
  if (Array.isArray(value)) return value
  if (value !== null && typeof value === 'object') {
    for (const key of ['items', 'rows', 'data', 'tasks']) if (Array.isArray(value[key])) return value[key]
    return Object.values(value)
  }
  return []
}

function normalizeTaskShape(raw) {
  const rawTasks = raw === null || typeof raw !== 'object' ? undefined : raw.tasks
  const tasks = asArray(rawTasks)
  let tasksShape = 'empty'
  if (Array.isArray(rawTasks)) tasksShape = 'array'
  else if (rawTasks !== null && typeof rawTasks === 'object') tasksShape = 'object'
  else if (typeof rawTasks === 'number') tasksShape = 'count'
  else if (rawTasks !== undefined) tasksShape = 'unknown'
  const tasksDiagnostic = tasksShape === 'count'
    ? '接口只返回任务计数 ' + rawTasks + '，缺少任务明细'
    : (tasksShape === 'unknown' ? 'tasks 结构无法识别' : null)
  return { tasks, tasksShape, tasksDiagnostic }
}

/** 0.11.2 P1-04: normalize snapshot shapes at the source (array / wrapped / object map / count). */
export function normalizeBoardSnapshot(raw) {
  if (raw === null || typeof raw !== 'object') {
    return { available: false, tasks: [], tasksShape: 'unknown', tasksDiagnostic: 'team-board snapshot is not an object', lines: [], members: [], messages: [], deliveries: [], inbox: [] }
  }
  return {
    ...raw,
    ...normalizeTaskShape(raw),
    members: asArray(raw.members),
    lines: asArray(raw.lines),
    messages: asArray(raw.messages),
    deliveries: asArray(raw.deliveries),
    inbox: asArray(raw.inbox),
  }
}

function safeLine(value) {
  return String(value ?? '').trim().replace(/[^a-zA-Z0-9._-]/g, '_')
}

export function startBoardServer({ dir, dbPath = null, teamRoot = null, host = '127.0.0.1', port = 4090, board2 = undefined, injectLive503 = false, priority = null } = {}) {
  if (!dir) throw new Error('snapshot directory is required')
  const explicitTeamRoot = teamRoot !== null && teamRoot !== undefined && String(teamRoot).trim() !== '' ? String(teamRoot) : null
  const boundTeamRoot = resolveTeamRootDir(explicitTeamRoot ?? readTeamRootSidecar(dir))
  // Per-server override (tests may force legacy/new); default follows env BOARD2_DEFAULT.
  const BOARD2 = board2 === undefined ? BOARD2_DEFAULT : Boolean(board2)
  const server = createServer(async (req, res) => {
    const rawUrl = req.url ?? '/'
    const safeUrl = rawUrl.startsWith('//') ? rawUrl.replace(/^\/+/, '/') : rawUrl
    const url = new URL(safeUrl, 'http://localhost')
    try {
      if (process.env.DSH_API_STATUS_REVERSE !== '3' && req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method-not-allowed' })  // 0.16.0 C：按契约 §5.1（原 read-only 措辞废弃）

      if (url.pathname === '/') return sendText(res, 200, await readFile(BOARD2 ? HTML_PATH : LEGACY_HTML_PATH, 'utf8'), 'text/html; charset=utf-8')
      if (url.pathname === '/vendor/board2-plugin.css') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendText(res, 200, await readFile(BOARD2_PLUGIN_CSS_PATH, 'utf8'), 'text/css; charset=utf-8')
      }
      if (url.pathname === '/vendor/board2-cost.js') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendText(res, 200, await readFile(BOARD2_COST_PATH, 'utf8'), 'application/javascript; charset=utf-8')
      }
      if (url.pathname === '/vendor/board2-data.js') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendText(res, 200, await readFile(BOARD2_DATA_PATH, 'utf8'), 'application/javascript; charset=utf-8')
      }
      if (url.pathname === '/vendor/board2-core.js') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendText(res, 200, await readFile(BOARD2_CORE_PATH, 'utf8'), 'application/javascript; charset=utf-8')
      }
      // 0.14.3：空态渲染模块（E1/E2/E7）。静态资源是白名单路由，漏加会在浏览器里 404 -> window.BD2Gap 未定义。
      if (url.pathname === '/vendor/board2-gap.js') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendText(res, 200, await readFile(BOARD2_GAP_PATH, 'utf8'), 'application/javascript; charset=utf-8')
      }
      // 0.14.3：块清单（E3.2 分母）。只读透传仓内 criteria/empty-state-blocks.json（所有者=QA，dev 不改内容）
      if (url.pathname === '/vendor/empty-state-blocks.json') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendText(res, 200, await readFile(EMPTY_STATE_BLOCKS_PATH, 'utf8'), 'application/json; charset=utf-8')
      }
      if (url.pathname === '/vendor/empty-state-reasons.json') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendText(res, 200, await readFile(EMPTY_STATE_REASONS_PATH, 'utf8'), 'application/json; charset=utf-8')
      }
      if (url.pathname === '/vendor/board-2.0.css') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendText(res, 200, await readFile(BOARD20_CSS_PATH, 'utf8'), 'text/css; charset=utf-8')
      }
      if (url.pathname === '/vendor/echarts.min.js') return sendText(res, 200, await readFile(ECHARTS_PATH, 'utf8'), 'application/javascript; charset=utf-8')
      if (url.pathname === '/vendor/board-l15.css') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendText(res, 200, await readFile(BOARD_L15_CSS_PATH, 'utf8'), 'text/css; charset=utf-8')
      }
      // 0.16.0 C（契约 §5）：只读状态 API。只 SELECT、不写库、不建快照文件；计算 2s 超时返回 503。
      if (url.pathname === '/api/status') {
        // 反向开关：DSH_API_STATUS_REVERSE=4 ⇒ 故障态编造 200 空快照（J-API-e 必红）。
        if (dbPath === null || !existsSync(dbPath)) {
          if (process.env.DSH_API_STATUS_REVERSE === '4') return sendJson(res, 200, { schemaVersion: 1, readOnly: true, generatedAt: Date.now(), source: { db: 'lines.db', mode: 'read-only' }, counts: {}, lines: [], unavailable: [] })
          return sendJson(res, 503, { available: false, error: 'lines.db not found' })
        }
        const wantLine = url.searchParams.get('line')
        // 反向开关：DSH_API_STATUS_REVERSE=2 ⇒ 请求路径写库（J-API-d 必红）；=3 ⇒ 非 GET 放行（J-API-a 必红，由 J-API-a 的 POST 断言捕获）。
        if (process.env.DSH_API_STATUS_REVERSE === '2') { const w = new DatabaseSync(dbPath, { readOnly: false }); try { w.exec('PRAGMA user_version = 999') } finally { w.close() } }
        let timedOut = false
        const work = (async () => {
          const injectDelay = Number(process.env.DSH_API_STATUS_DELAY_MS || 0)  // 判据注入：模拟计算超预算
          if (injectDelay > 0) await new Promise((r) => setTimeout(r, injectDelay))
          const db = new DatabaseSync(dbPath, { readOnly: true })
          try { return buildStatusSnapshot({ db }) } finally { db.close() }
        })()

        const budgetMs = process.env.DSH_API_STATUS_TIMEOUT_REVERSE === '1' ? 1e9 : 2000  // 反向：去掉超时
        const timeout = new Promise((resolve) => { setTimeout(() => { timedOut = true; resolve(null) }, budgetMs).unref?.() })
        const snapshot = await Promise.race([work, timeout])
        if (timedOut || snapshot === null) return sendJson(res, 503, { error: 'timeout' })
        if (wantLine === null) return sendJson(res, 200, snapshot)
        const hit = snapshot.lines.find((l) => l.label === wantLine)
        if (hit === undefined) return sendJson(res, 404, { error: 'unknown-line' })
        return sendJson(res, 200, { ...snapshot, lines: [hit] })
      }
      if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true, readOnly: true, version: VERSION })
      if (url.pathname === '/workitem' || url.pathname === '/workitem.html') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendText(res, 200, await readFile(WORKITEM_HTML_PATH, 'utf8'), 'text/html; charset=utf-8')
      }
      if (url.pathname === '/member' || url.pathname === '/member.html') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendText(res, 200, await readFile(MEMBER_HTML_PATH, 'utf8'), 'text/html; charset=utf-8')
      }
      if (url.pathname === '/api/work-items') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendJson(res, 200, { available: false, synthetic: true, reason: 'work-items-not-implemented-0.13', items: [] })
      }
      if (url.pathname === '/api/members') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        if (dbPath === null || !existsSync(dbPath)) return sendJson(res, 503, { available: false, error: 'lines.db not found' })
        const mdb = new DatabaseSync(dbPath, { readOnly: true })
        try {
          const rows = mdb.prepare('SELECT label, role, title, lifecycle, generation, last_seen, session_id, agent_id, instance_id, created_at FROM lines ORDER BY created_at').all()
          return sendJson(res, 200, { available: true, members: rows.map(r => ({ kind: 'line', id: String(r.label), label: String(r.label), title: r.title ?? null, role: r.role ?? null, lifecycle: r.lifecycle, generation: r.generation, lastSeen: r.last_seen, agentId: r.agent_id ?? null, sessionId: r.session_id ?? null, instanceId: r.instance_id ?? null, createdAt: r.created_at ?? null })) })
        } finally { mdb.close() }
      }
      if (url.pathname === '/api/board-config') {
        if (!BOARD2) return sendJson(res, 404, { error: 'not found' })
        return sendJson(res, 200, { available: true, board2: true, version: VERSION, pages: { workitem: '/workitem', member: '/member' } })
      }
      if (url.pathname === '/api/live') {
        // 判据 E5 注入：只给门禁用，模拟读取失败（503），让页面走 .bd-error-banner 分支
        if (injectLive503) return sendJson(res, 503, { available: false, error: 'injected live503 (gate E5)' })
        if (dbPath === null || !existsSync(dbPath)) return sendJson(res, 503, { available: false, error: 'lines.db not found' })
        const db = new DatabaseSync(dbPath, { readOnly: true })
        try {
          const lines = db.prepare('SELECT label, role, title, status, lifecycle, generation, last_seen FROM lines ORDER BY created_at').all()
          const byState = db.prepare('SELECT state, COUNT(*) AS count FROM messages GROUP BY state').all()
          const counts = Object.fromEntries(byState.map(row => [row.state, Number(row.count)]))
          const rebindByLabel = new Map()
          for (const row of db.prepare(`SELECT line_id, old_session_id, new_session_id, reason, created_at FROM (
              SELECT line_id, old_session_id, new_session_id, reason, created_at,
                     ROW_NUMBER() OVER (PARTITION BY line_id ORDER BY created_at DESC, rowid DESC) AS rn
              FROM line_events WHERE action='rebind'
            ) WHERE rn <= 10 ORDER BY created_at DESC`).all()) {
            const label = String(row.line_id ?? '')
            const at = label.lastIndexOf('#')
            const key = at >= 0 ? label.slice(at + 1) : label
            const list = rebindByLabel.get(key) ?? []
            if (list.length < 10) list.push({ at: row.created_at, from: row.old_session_id, to: row.new_session_id, reason: row.reason ?? null })
            rebindByLabel.set(key, list)
          }
          const trend = db.prepare("SELECT strftime('%Y-%m-%d', created_at/1000, 'unixepoch', 'localtime') AS day, COUNT(*) AS count FROM messages GROUP BY day ORDER BY day DESC LIMIT 7").all().reverse()
          const byDayAll = db.prepare("SELECT strftime('%Y-%m-%d', created_at/1000, 'unixepoch', 'localtime') AS day, COUNT(*) AS count FROM messages GROUP BY day ORDER BY day").all()
          const byLineDay = (() => {
            const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000
            const sql = "SELECT strftime('%Y-%m-%d', created_at/1000, 'unixepoch', 'localtime') AS day, %COL% AS line, COUNT(*) AS count FROM messages WHERE created_at >= ? GROUP BY day, line"
            const out = new Map()
            for (const row of [...db.prepare(sql.replace('%COL%', 'from_line')).all(cutoff), ...db.prepare(sql.replace('%COL%', 'to_line')).all(cutoff)]) {
              const key = row.day + '|' + row.line
              const cur = out.get(key) ?? { day: row.day, line: row.line, count: 0 }
              cur.count += Number(row.count)
              out.set(key, cur)
            }
            return [...out.values()].sort((a, b) => String(a.day).localeCompare(String(b.day)) || String(a.line).localeCompare(String(b.line)))
          })()
          const sinceRaw = url.searchParams.get('since')
          const since = sinceRaw === null || String(sinceRaw).trim() === '' ? null : (Number.isFinite(Number(sinceRaw)) && Number(sinceRaw) >= 0 ? Number(sinceRaw) : null)
          // G12（B2 0.15.2 D1013）：看板「两个数」——队列急件数 / 普通超龄数。只读 SELECT，不写库；
          // prio 列不存在（0.15.1 及更早的库）时 available=false、两数=null ⇒ 前端显式「未采集」（P1 同词表，禁 0 兜底）。
          const priorityQueue = (() => {
            try {
              const cols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name)
              if (!cols.includes('prio')) return { available: false, enabled: false, urgent: null, overAge: null, windowMs: null }
              const nowMs = Date.now()
              const urgent = Number(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE state = 'queued' AND prio IN ('INTERRUPT', 'PRIORITY')").get().n)
              // 审计⑥（2026-12-07）：超龄阈值与 enabled 一律取**注入的 config.priority**（经 lib/priority-config.mjs 单源），
              // 不再读 DSH_AGENT_LINES_PRIORITY_xxx / STARVATION_MS 环境变量——env 与 config 脱钩会造出「看板说开、实际没开」。
              const prio = resolvePriority(priority)
              const overAge = Number(db.prepare("SELECT COUNT(*) AS n FROM messages WHERE state = 'queued' AND (prio IS NULL OR prio = 'NORMAL') AND created_at < ?").get(nowMs - prio.starvationMs).n)
              return { available: true, enabled: prio.enabled, injected: priority !== null, urgent, overAge, windowMs: prio.starvationMs, urgentWindowMs: prio.urgentWindowMs, urgentMaxRatio: prio.urgentMaxRatio }
            } catch { return { available: false, enabled: false, urgent: null, overAge: null, windowMs: null } }
          })()
          const lineTaskRows = db.prepare("SELECT id, from_line, to_line, state, task_ref, parent_task_ref, body, created_at FROM (SELECT id, from_line, to_line, state, task_ref, parent_task_ref, body, created_at FROM messages INDEXED BY messages_kind_created WHERE kind = 'task' UNION ALL SELECT id, from_line, to_line, state, task_ref, parent_task_ref, body, created_at FROM messages INDEXED BY messages_task_ref_created WHERE task_ref IS NOT NULL AND kind <> 'task') ORDER BY created_at DESC, id DESC").all()
          const lineTasks = (() => {
            const byState = {}
            let total = 0
            let nullTaskRefCount = 0
            const byLineMap = new Map()
            const byTaskRefMap = new Map()
            for (const row of lineTaskRows) {
              total += 1
              byState[row.state] = (byState[row.state] ?? 0) + 1
              const line = String(row.to_line ?? '')
              const lineItem = byLineMap.get(line) ?? { line, total: 0, open: 0, acked: 0, failed: 0, latestAt: null, _refs: new Set() }
              lineItem.total += 1
              if (row.state === 'queued' || row.state === 'claimed' || row.state === 'delivered' || row.state === 'pending_approval') lineItem.open += 1
              else if (row.state === 'acked') lineItem.acked += 1
              else if (row.state === 'failed' || row.state === 'expired') lineItem.failed += 1
              const ref = row.task_ref === null || row.task_ref === undefined ? null : String(row.task_ref)
              if (ref !== null) lineItem._refs.add(ref)
              if (lineItem.latestAt === null || row.created_at > lineItem.latestAt) lineItem.latestAt = row.created_at
              byLineMap.set(line, lineItem)
              if (ref === null) { nullTaskRefCount += 1; continue }
              const item = byTaskRefMap.get(ref) ?? { taskRef: ref, parentTaskRef: null, messageCount: 0, byState: {}, byLineMap: new Map(), firstAt: row.created_at, latestAt: row.created_at }
              item.messageCount += 1
              item.byState[row.state] = (item.byState[row.state] ?? 0) + 1
              item.byLineMap.set(line, (item.byLineMap.get(line) ?? 0) + 1)
              if (row.created_at < item.firstAt) item.firstAt = row.created_at
              if (row.created_at > item.latestAt) item.latestAt = row.created_at
              if (item.parentTaskRef === null && row.parent_task_ref !== null && row.parent_task_ref !== undefined) item.parentTaskRef = String(row.parent_task_ref)
              byTaskRefMap.set(ref, item)
            }
            for (const item of byLineMap.values()) item.taskCount = item._refs.size
            const byTaskRefAll = [...byTaskRefMap.values()].map(item => ({
              taskRef: item.taskRef,
              parentTaskRef: item.parentTaskRef,
              messageCount: item.messageCount,
              byState: item.byState,
              byLine: [...item.byLineMap.entries()].map(([line, count]) => ({ line, count })).sort((a, b) => b.count - a.count || String(a.line).localeCompare(String(b.line))),
              firstAt: item.firstAt,
              latestAt: item.latestAt,
            })).sort((a, b) => b.latestAt - a.latestAt || String(a.taskRef).localeCompare(String(b.taskRef)))
            const byTaskRef = since === null ? byTaskRefAll : byTaskRefAll.filter(item => item.latestAt >= since)
            const byTaskRefWindow = since === null ? null : { since, taskRefCount: byTaskRef.length, messageCount: byTaskRef.reduce((n, item) => n + item.messageCount, 0), latestAt: byTaskRef.length ? Math.max(...byTaskRef.map(item => item.latestAt)) : null }
            const byLine = [...byLineMap.values()].map(item => ({ line: item.line, total: item.total, taskCount: item.taskCount, open: item.open, acked: item.acked, failed: item.failed, latestAt: item.latestAt }))
            const recent = lineTaskRows.slice(0, 10).map(row => ({ id: row.id, from: row.from_line, to: row.to_line, state: row.state, taskRef: row.task_ref ?? null, parentTaskRef: row.parent_task_ref ?? null, createdAt: row.created_at, summary: String(row.body ?? '').replace(/\s+/g, ' ').slice(0, 120) }))
            return { available: true, total, taskCount: byTaskRefAll.length, nullTaskRefCount, byState, byLine, recent, byTaskRef, since, byTaskRefWindow, filteredCount: byTaskRef.length, nextBefore: null, hasMore: false }
          })()
          let registryLines = null
          try { registryLines = JSON.parse(await readFile(join(boundTeamRoot, 'registry.json'), 'utf8')).lines ?? [] } catch {}
          const registryName = new Map((registryLines ?? []).map(line => [line.label, line.name]))
          const workspace = loadTeamWorkspace({ teamRoot: boundTeamRoot, lines: lines.map(line => ({ label: line.label })) })
          const teamGoal = readTeamGoal({ teamRoot: boundTeamRoot })
          const teamName = boundTeamRoot ? basename(String(boundTeamRoot)) : null
          const decisions = readDecisions({ teamRoot: boundTeamRoot })
          const data = {
            schemaVersion: 1, protocolVersion: '0.4', available: true,
            lines: lines.map(line => {
              const rebinds = rebindByLabel.get(line.label) ?? []
              return {
                label: line.label, role: line.role, title: line.title, registryName: registryName.get(line.label) ?? null,
                status: line.status, lifecycle: line.lifecycle, generation: line.generation, lastSeen: line.last_seen,
                oldSessionId: rebinds.length ? (rebinds[0].from ?? null) : null,
                rebinds,
              }
            }),
            priorityQueue,
            messages: { total: byState.reduce((sum, row) => sum + Number(row.count), 0), byState, counts, trend, byDay: byDayAll, byLineDay },
            lineTasks,
            counts,
            teamWorkspace: { enabled: workspace.enabled, root: workspace.root ?? null, skills: workspace.skills ?? null, lines: await Promise.all((workspace.lines ?? []).map(async line => {
              let sections = null
              let header = null
              let missingSections = null
              try {
                const md = await readFile(join(workspace.root, line.source), 'utf8')
                const parsed = parseCharter(md, { source: line.source, updatedAt: line.updatedAt })
                sections = parsed.sections ?? null
                header = parsed.header ?? null
                missingSections = parsed.missingSections ?? null
              } catch {}
              return { ...line, name: registryName.get(line.label) ?? null, sections, header, missingSections }
            })) },
            teamName,
            teamGoal,
            decisions,
          }
          const etag = '"' + createHash('sha1').update(JSON.stringify(data)).digest('hex') + '"'
          if (req.headers['if-none-match'] === etag) { res.writeHead(304, { etag, 'cache-control': 'no-store' }); res.end(); return }
          const body = JSON.stringify({ ...data, generatedAt: Date.now() })
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', etag })
          res.end(body)
          return
        } finally { db.close() }
      }
      if (url.pathname === '/api/team-metrics') {
        const metrics = await readSnapshot(dir, 'team-metrics.json')
        return metrics === null ? sendJson(res, 404, { error: 'team-metrics.json not found' }) : sendJson(res, 200, metrics)
      }
      if (url.pathname === '/api/team-board') {
        const board = await readSnapshot(dir, 'team-board.json')
        return board === null ? sendJson(res, 404, { error: 'team-board.json not found' }) : sendJson(res, 200, normalizeBoardSnapshot(board))
      }
      const match = url.pathname.match(/^\/api\/team-board\/([^/]+)$/)
      if (match) {
        const line = safeLine(decodeURIComponent(match[1]))
        const board = await readSnapshot(dir, 'team-board.' + line + '.json')
        return board === null ? sendJson(res, 404, { error: 'department snapshot not found', line }) : sendJson(res, 200, normalizeBoardSnapshot(board))
      }
      return sendJson(res, 404, { error: 'not found' })
    } catch (error) {
      return sendJson(res, 500, { error: String(error?.message ?? error) })
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve({ server, url: 'http://' + host + ':' + server.address().port + '/', teamRoot: boundTeamRoot }))
  })
}