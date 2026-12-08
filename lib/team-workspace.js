/**
 * Team workspace reader (0.11.0 S5a).
 *
 * Reads the optional team workspace (registry.json + charters/*.md) so the board
 * can show role cards without a DB migration. Read-only: this module never writes.
 * Convention: docs/TEAM-WORKSPACE.md (v0).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const REQUIRED_SECTIONS = Object.freeze(['positioning', 'responsibilities', 'outputs', 'boundaries'])

const SECTION_TITLES = [
  [/定位/, 'positioning'],
  [/职责/, 'responsibilities'],
  [/标准产出/, 'outputs'],
  [/质量要求/, 'quality'],
  [/边界/, 'boundaries'],
  [/协作接口/, 'collaboration'],
  [/调度/, 'dispatch'],
]

function headerField(headerLines, key) {
  const re = new RegExp(key + '\\s*[：:]\\s*([^·|]+)')
  for (const line of headerLines) {
    const match = re.exec(line)
    if (match !== null) return match[1].trim()
  }
  return null
}

/** Parse one charter markdown into a structured role card. Pure: no I/O. */
export function parseCharter(markdown, { source = null, updatedAt = null } = {}) {
  const text = String(markdown ?? '')
  const lines = text.split(/\r?\n/)
  const headerLines = lines.filter(line => /^\s*>/.test(line))
  const titleLine = lines.find(line => /^#\s+/.test(line)) ?? ''
  const title = titleLine.replace(/^#\s+/, '').trim()
  const nameMatch = /^(.+?)（([^）]+)）/.exec(title) ?? /^(.+?)\(([^)]+)\)/.exec(title)
  const header = {
    name: nameMatch === null ? (title || null) : nameMatch[1].trim(),
    label: headerField(headerLines, 'label') ?? (nameMatch === null ? null : nameMatch[2].trim()),
    manager: headerField(headerLines, '上级'),
    team: headerField(headerLines, '归属'),
    version: headerField(headerLines, '版本'),
    updated: headerField(headerLines, '更新'),
  }
  const sections = {}
  let current = null
  for (const line of lines) {
    const h2 = /^##\s+(?:\d+\.\s*)?(.+?)\s*$/.exec(line)
    if (h2 !== null) {
      current = null
      for (const [re, key] of SECTION_TITLES) {
        if (re.test(h2[1])) { current = key; break }
      }
      if (current !== null && sections[current] === undefined) sections[current] = []
      continue
    }
    if (current !== null && /^###\s+/.test(line) === false) sections[current].push(line)
  }
  const cleaned = {}
  for (const [key, value] of Object.entries(sections)) {
    const body = value.join('\n').trim()
    cleaned[key] = body.length === 0 ? null : body
  }
  const missingSections = REQUIRED_SECTIONS.filter(key => cleaned[key] === undefined || cleaned[key] === null)
  let updatedMs = updatedAt
  if (header.updated !== null) {
    const parsed = Date.parse(header.updated)
    if (Number.isFinite(parsed)) updatedMs = parsed
  }
  return { source, header, sections: cleaned, missingSections, updatedAt: updatedMs, parseError: null }
}

/** Map parsed charter sections to the four board blocks. */
export function toProfileBlocks(charter) {
  if (charter === null || charter === undefined) return null
  const requirements = [charter.sections.outputs, charter.sections.quality].filter(Boolean).join('\n')
  return {
    roleDefinition: charter.sections.positioning ?? null,
    workDefinition: charter.sections.responsibilities ?? null,
    requirements: requirements.length === 0 ? null : requirements,
    constraints: charter.sections.boundaries ?? null,
    source: charter.source,
    updatedAt: charter.updatedAt,
    missingSections: charter.missingSections,
  }
}

function safeStat(path) {
  try { return statSync(path) } catch { return null }
}

/**
 * Load a team workspace from disk (read-only).
 * Returns charters keyed by line label plus a per-line status:
 *   ok | section-missing | file-missing | read-error
 */
// G9″（B3 2026-12-07）：团队技能归档 skills/ 读取（只读）。
// 状态词（与既有 charter 状态同族）：ok | dir-missing（节缺失）| empty（空集=未采集，不是 0 条全绿）| read-error。
// 空态口径同 P1：没有技能文件时 collected=false，调用方必须显式显示「未采集」，不许把 [] 当成功。
export function loadSkillArchive({ teamRoot, maxSkills = 200 } = {}) {
  if (teamRoot === undefined || teamRoot === null || String(teamRoot).trim() === '') {
    return { enabled: false, root: null, status: 'dir-missing', collected: false, skills: [], missing: [], reason: '未提供 teamRoot' }
  }
  const root = resolve(String(teamRoot).trim())
  const dir = join(root, 'skills')
  if (!existsSync(dir) || !safeStat(dir) || !safeStat(dir).isDirectory()) {
    // G-G9-b：目录缺失必须是显式 dir-missing（section-missing 族），不得静默返回空数组冒充「查过了、没有」
    return { enabled: true, root, dir, status: 'dir-missing', collected: false, skills: [], missing: ['skills/'], reason: '技能归档节缺失：skills/' }
  }
  let names = []
  try { names = readdirSync(dir).filter((n) => n.endsWith('.md') && !n.startsWith('.')).sort() } catch (error) {
    return { enabled: true, root, dir, status: 'read-error', collected: false, skills: [], missing: [], reason: '读取失败：' + String(error?.message ?? error) }
  }
  const skills = []
  for (const name of names.slice(0, maxSkills)) {
    const source = 'skills/' + name
    const path = join(dir, name)
    const stat = safeStat(path)
    if (stat === null) { skills.push({ name: name.replace(/\.md$/, ''), source, status: 'file-missing', bytes: null, updatedAt: null }); continue }
    let text = ''
    try { text = readFileSync(path, 'utf8') } catch { skills.push({ name: name.replace(/\.md$/, ''), source, status: 'read-error', bytes: null, updatedAt: null }); continue }
    skills.push({ name: name.replace(/\.md$/, ''), source, status: 'ok', bytes: Buffer.byteLength(text, 'utf8'), updatedAt: stat.mtimeMs })
  }
  // G-G9-c：空集=未采集（collected=false），绝不把「一个文件都没有」当全绿
  const collected = skills.length > 0
  return { enabled: true, root, dir, status: collected ? 'ok' : 'empty', collected, skills, missing: [], reason: collected ? null : '技能归档为空（未采集）' }
}

export function loadTeamWorkspace({ teamRoot, lines = [] } = {}) {
  if (teamRoot === undefined || teamRoot === null || String(teamRoot).trim() === '') {
    return { enabled: false, root: null, registry: null, charters: {}, lines: [], skills: loadSkillArchive({ teamRoot: null }) }
  }
  const root = resolve(String(teamRoot).trim())
  if (!existsSync(root)) {
    return { enabled: true, root, registry: null, charters: {}, lines: [], error: 'root-missing', skills: { enabled: true, root, dir: join(root, 'skills'), status: 'dir-missing', collected: false, skills: [], missing: ['skills/'], reason: '团队目录不存在：' + root } }
  }
  let registry = null
  let registryError = null
  const registryPath = join(root, 'registry.json')
  if (existsSync(registryPath)) {
    try { registry = JSON.parse(readFileSync(registryPath, 'utf8')) } catch (error) { registryError = String(error?.message ?? error) }
  }
  const entries = new Map()
  const registryLines = registry !== null && Array.isArray(registry.lines) ? registry.lines : []
  for (const entry of registryLines) {
    const label = entry.label ?? entry.id
    if (label === undefined || label === null) continue
    entries.set(String(label), entry)
  }
  const labels = []
  for (const line of lines) {
    if (line && line.label !== undefined && !labels.includes(String(line.label))) labels.push(String(line.label))
  }
  for (const label of entries.keys()) {
    if (!labels.includes(label)) labels.push(label)
  }
  const charters = {}
  const summary = []
  for (const label of labels) {
    const entry = entries.get(label)
    const rel = entry !== undefined && entry.charter !== undefined
      ? String(entry.charter)
      : 'charters/' + label + '.md'
    const path = join(root, rel)
    const stat = safeStat(path)
    if (stat === null) {
      charters[label] = { label, status: 'file-missing', source: rel, reason: '文件不存在：' + rel, charter: null, registry: entry ?? null, updatedAt: null }
      summary.push({ label, status: 'file-missing', source: rel })
      continue
    }
    let markdown
    try { markdown = readFileSync(path, 'utf8') } catch (error) {
      charters[label] = { label, status: 'read-error', source: rel, reason: '读取失败：' + String(error?.message ?? error), charter: null, registry: entry ?? null, updatedAt: null }
      summary.push({ label, status: 'read-error', source: rel })
      continue
    }
    const parsed = parseCharter(markdown, { source: rel, updatedAt: stat.mtimeMs })
    const status = parsed.missingSections.length === 0 ? 'ok' : 'section-missing'
    charters[label] = {
      label, status, source: rel, reason: status === 'ok' ? null : '缺小节：' + parsed.missingSections.join(','),
      charter: parsed, registry: entry ?? null, updatedAt: parsed.updatedAt,
    }
    summary.push({ label, status, source: rel, updatedAt: parsed.updatedAt })
  }
  return { enabled: true, root, registry, registryError, charters, lines: summary, skills: loadSkillArchive({ teamRoot: root }) }
}
