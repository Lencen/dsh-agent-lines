#!/usr/bin/env node
/**
 * 打包面卫生判据（2026-12-06 用户裁定「内部项目文档不对外发布」；D992 后续派单）。
 * 形态：npm pack --dry-run --json 取清单 → 内部模式 0 命中 + 公开基线在位。
 * fail-closed：pack 不可得/清单解析失败 ⇒ rc=2（不是静默绿）。
 * --selftest：副本反向——塞 docs/PLAN-selftest-x.md 并把 files 回退整目录 ⇒ 判据必须红（rc=1 原文回显）。
 * --json：机器可读输出。
 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const JSON_MODE = process.argv.includes('--json')
const SELFTEST = process.argv.includes('--selftest')

const FORBIDDEN = [
  [/^docs\/PLAN-/, '内部计划文档'],
  [/^docs\/ROADMAP-/, '内部路线图'],
  [/^docs\/FIELD-REPORT-/, '内部现场报告'],
  [/^docs\/BATCH-STATE\.json$/, '施工批状态'],
  [/^docs\/reverse-evidence\//, '反向证据存档'],
]
const REQUIRED_PUBLIC = [
  'docs/AGENT-TEAMS.md', 'docs/AI-USAGE.md', 'docs/ARCHITECTURE.md', 'docs/DEPLOY.md',
  'docs/KNOWN_ISSUES.md', 'docs/PROTOCOL.md', 'docs/SECURITY.md', 'docs/TEAM-WORKSPACE.md',
  'docs/USAGE-BOUNDARY.md', 'docs/market-index.json', 'docs/index.html',
]

function packPaths(cwd) {
  const ran = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd, encoding: 'utf8' })
  if (ran.status !== 0 || ran.error) return { error: 'npm pack 不可用（status=' + String(ran.status) + ', error=' + String(ran.error) + '）' }
  try {
    const parsed = JSON.parse(ran.stdout)
    const files = Array.isArray(parsed) ? parsed[0]?.files : parsed?.files
    if (!Array.isArray(files) || files.length === 0) return { error: 'pack 清单为空或结构异常' }
    const paths = files.map(f => (typeof f === 'string' ? f : f?.path)).filter(p => typeof p === 'string')
    if (paths.length !== files.length) return { error: '清单含无 path 条目' }
    return { paths }
  } catch (error) { return { error: 'pack JSON 解析失败：' + String(error?.message ?? error) } }
}

function checkPaths(paths) {
  const internal = []
  for (const p of paths) for (const [re, tag] of FORBIDDEN) if (re.test(p)) internal.push({ path: p, tag })
  const missing = REQUIRED_PUBLIC.filter(p => !paths.includes(p))
  return { ok: internal.length === 0 && missing.length === 0, internal, missing }
}

function run(cwd) {
  const pack = packPaths(cwd)
  if (pack.error) {
    const line = 'PACK_CONTENTS: FAIL-CLOSED（pack 不可得，不得视为绿）：' + pack.error
    if (JSON_MODE) console.log(JSON.stringify({ ok: false, failClosed: true, error: pack.error }))
    else console.log(line)
    return 2
  }
  const verdict = checkPaths(pack.paths)
  if (verdict.ok) {
    const line = 'PACK_CONTENTS: PASS (' + pack.paths.length + ' files, internal 0, public-base ' + (REQUIRED_PUBLIC.length - verdict.missing.length) + '/' + REQUIRED_PUBLIC.length + ')'
    if (JSON_MODE) console.log(JSON.stringify({ ok: true, total: pack.paths.length, internalHits: 0, missingPublic: [] }))
    else console.log(line)
    return 0
  }
  if (JSON_MODE) console.log(JSON.stringify({ ok: false, failClosed: false, internalHits: verdict.internal, missingPublic: verdict.missing }))
  for (const hit of verdict.internal) console.log('FAIL PACK_CONTENTS ' + hit.path + '（' + hit.tag + '——内部文档进了候选包）')
  for (const miss of verdict.missing) console.log('FAIL PACK_CONTENTS ' + miss + '（公开基线缺失——白名单写崩，公开面不得回退）')
  return 1
}

function selftest() {
  const dir = mkdtempSync(join(tmpdir(), 'pack-contents-rev-'))
  try {
    cpSync(ROOT, dir, { recursive: true, filter: (src) => { const s = String(src); return !s.includes(join(ROOT, 'node_modules') + '/') && !s.includes(join(ROOT, '.git') + '/') } })
    // 反向变异①：files 回退整目录（模拟坏配置），塞内部文件进候选包
    const pkgPath = join(dir, 'package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    pkg.files = pkg.files.filter(f => !String(f).startsWith('docs/'))
    pkg.files.push('docs')
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2))
    writeFileSync(join(dir, 'docs', 'PLAN-selftest-x.md'), 'selftest 内部文档占位（不应进包）')
    const child = spawnSync(process.execPath, [join(dir, 'scripts', 'check-pack-contents.mjs')], { encoding: 'utf8' })
    const out = String(child.stdout ?? '') + String(child.stderr ?? '')
    if (child.status !== 1 || !out.includes('PLAN-selftest-x.md')) {
      console.log('FAIL PACK_CONTENTS_SELFTEST：反向未红（status=' + String(child.status) + '）——判据对内部文件不敏感：')
      console.log(out.trim())
      return 1
    }
    console.log('PACK_CONTENTS_SELFTEST: PASS（副本塞 docs/PLAN-selftest-x.md + files 回退整目录 ⇒ 判据红，rc=1 反向原文：）')
    console.log(out.trim())
    return 0
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
}

if (SELFTEST) process.exit(selftest())
process.exit(run(ROOT))