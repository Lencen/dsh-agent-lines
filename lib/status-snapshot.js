// 0.16.0 C（契约 §5）：只读状态快照。纯函数：输入只读 DB 句柄 + 解析器 + 时钟，输出 /api/status 响应体。
// 口径（契约 §5.3）：DB 面给真值；进程内面（live/materialized/activity）与持久层面（cwd/workspaceId）不可达时一律 null + reason，
// 理由词表固定为 process-local-unavailable / persistence-unavailable，并在顶层 unavailable[] 汇总（禁自造第二套词）。

export const STATUS_SCHEMA_VERSION = 1

const REASON_PROCESS_LOCAL = 'process-local-unavailable'
const REASON_PERSISTENCE = 'persistence-unavailable'

function countsOf(db) {
  const byState = db.prepare('SELECT state, COUNT(*) AS count FROM messages GROUP BY state').all()
  const c = Object.fromEntries(byState.map((r) => [String(r.state), Number(r.count)]))
  return { queued: c.queued ?? 0, claimed: c.claimed ?? 0, delivered: c.delivered ?? 0, acked: c.acked ?? 0, failed: c.failed ?? 0, expired: c.expired ?? 0 }
}

function previousSessionIdsOf(db, lineId, limit = 5) {
  const rows = db.prepare("SELECT old_session_id FROM line_events WHERE line_id = ? AND action = 'rebind' AND old_session_id IS NOT NULL AND old_session_id <> '' ORDER BY created_at DESC, rowid DESC").all(lineId)
  const out = []
  for (const r of rows) {
    const sid = String(r.old_session_id)
    if (out.includes(sid)) continue
    out.push(sid)
    if (out.length >= limit) break
  }
  return out
}

/**
 * buildStatusSnapshot({ db, lineIdSeg = '#', clock = Date.now })
 * - db：以 readOnly 打开的 DatabaseSync（只读约束由调用方保证，本函数只做 SELECT）
 * - 不写库、不建文件、不访问 ctx（board-server 是独立进程）
 */
export function buildStatusSnapshot({ db, lineIdSeg = '#', clock = Date.now }) {
  const generatedAt = Number(clock())
  const leaseByLineId = new Map()
  try {
    for (const row of db.prepare('SELECT line_id, instance_id, expires_at FROM leases').all()) {
      leaseByLineId.set(String(row.line_id), { instanceId: row.instance_id === null ? null : String(row.instance_id), expiresAt: Number(row.expires_at) })
    }
  } catch { /* leases 表可能不存在：视为无租约，不编数据 */ }
  const pendingByLine = new Map()
  for (const row of db.prepare("SELECT to_line AS label, COUNT(*) AS n FROM messages WHERE state IN ('queued', 'claimed') GROUP BY to_line").all()) {
    pendingByLine.set(String(row.label), Number(row.n))
  }
  const rows = db.prepare('SELECT line_id, label, role, title, lifecycle, generation, session_id, created_by, last_seen FROM lines ORDER BY created_at').all()
  const lines = rows.map((row) => {
    const lineId = String(row.line_id ?? '')
    return {
      label: String(row.label ?? '') ,
      role: row.role ?? null,
      title: row.title ?? row.role ?? row.label ?? null,
      lifecycle: String(row.lifecycle ?? 'active'),
      generation: Number(row.generation ?? 1),
      sessionId: row.session_id === null ? null : String(row.session_id),
      pending: process.env.DSH_API_STATUS_REVERSE === '5' ? 0 : (pendingByLine.get(String(row.label ?? '')) ?? 0),  // DB 面真值：该线 queued+claimed 聚合（0.16.0：不再恒 0）
      lastActivityAt: row.last_seen === null || row.last_seen === undefined ? null : Number(row.last_seen),
      lease: leaseByLineId.get(lineId) ?? null,
      cwd: null,
      workspaceId: null,
      previousSessionIds: previousSessionIdsOf(db, lineId),
      recoverable: row.session_id !== null && String(row.session_id).trim() !== '',
      // 反向开关（判据用，默认关闭）：DSH_API_STATUS_REVERSE=1 ⇒ live 返回伪值 false（J-API-b 必红）。
      live: process.env.DSH_API_STATUS_REVERSE === '1' ? { value: false, reason: REASON_PROCESS_LOCAL } : { value: null, reason: REASON_PROCESS_LOCAL },
      materialized: { value: null, reason: REASON_PROCESS_LOCAL },
      activity: { value: null, reason: REASON_PROCESS_LOCAL },
    }
  })
  const counts = countsOf(db)
  return {
    schemaVersion: STATUS_SCHEMA_VERSION,
    readOnly: true,
    generatedAt,
    source: { db: 'lines.db', mode: 'read-only' },
    counts: { lines: lines.length, ...counts },
    lines,
    unavailable: [
      { field: 'lines[].live', reason: REASON_PROCESS_LOCAL },
      { field: 'lines[].materialized', reason: REASON_PROCESS_LOCAL },
      { field: 'lines[].activity', reason: REASON_PROCESS_LOCAL },
      { field: 'lines[].cwd', reason: REASON_PERSISTENCE },
      { field: 'lines[].workspaceId', reason: REASON_PERSISTENCE },
    ],
  }
}
