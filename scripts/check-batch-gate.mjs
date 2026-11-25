#!/usr/bin/env node
/**
 * scripts/check-batch-gate.mjs — 批次闸门（Lead 2026-11-25T04:46 下发）
 *
 * 事实源：docs/BATCH-STATE.json（owner=lead，dev 只读不改内容）。
 * npm test 第一步运行本脚本：按 HEAD 提交标题里的批次号（P1/P2/P3/P4）判断本次提交触及哪个批次：
 *   - 触及 blocked 批次  -> FAIL BATCH GATE ... 并 exit 5（不打印 PASS 行）
 *   - 触及 open 批次     -> INFO BATCH ...（允许提交，但打印全部关闭条件）
 *   - 触及 closed / submitted_unverified -> INFO 放行
 *   - 标题里没有批次号   -> INFO 未标注批次，放行
 * fail-closed：闸门文件缺失/不可解析 -> exit 5（不能"读不到就放行"）。
 */
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { guardArgs } from './lib/args-guard.mjs'

// 参数 fail-closed（AGENTS.md §6 / C17）：本脚本无参数，未知参数 -> exit 3；--help -> exit 0
guardArgs({
  script: 'check-batch-gate.mjs',
  known: [],
  description: '批次闸门：读 docs/BATCH-STATE.json，按 HEAD 提交标题的批次号判定是否被阻塞（blocked -> exit 5）',
  examples: ['node scripts/check-batch-gate.mjs']
})

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '..')
const gatePath = join(repo, 'docs/BATCH-STATE.json')

let raw
try {
  raw = readFileSync(gatePath, 'utf8')
} catch (e) {
  console.log('FAIL BATCH GATE 读不到 docs/BATCH-STATE.json（fail-closed）：' + e.code)
  process.exit(5)
}
const md5 = createHash('md5').update(raw).digest('hex')
let doc
try {
  doc = JSON.parse(raw)
} catch (e) {
  console.log('FAIL BATCH GATE docs/BATCH-STATE.json 不是合法 JSON（md5=' + md5 + '）：' + e.message)
  process.exit(5)
}
if (!doc || doc.schema !== 1 || !doc.batches) {
  console.log('FAIL BATCH GATE docs/BATCH-STATE.json 结构不符（需 schema=1 + batches，md5=' + md5 + '）')
  process.exit(5)
}

let subject = ''
try {
  subject = execFileSync('git', ['log', '-1', '--format=%s'], { cwd: repo, encoding: 'utf8' }).trim()
} catch (e) {
  console.log('INFO BATCH 无法读取 HEAD 提交标题（' + e.code + '），仅校验闸门文件可读（md5=' + md5 + '）')
  process.exit(0)
}

const touched = Array.from(new Set((subject.match(/\bP[1-4]\b/g) || [])))
const stamp = '（闸门文件 md5=' + md5 + '，updatedAt=' + (doc.updatedAt || '?') + '）'

if (!touched.length) {
  console.log('INFO BATCH 本次提交标题未标注批次号，放行' + stamp + '：' + subject)
  process.exit(0)
}

let blockedHit = null
let openHit = null
for (const b of touched) {
  const st = (doc.batches[b] && doc.batches[b].state) || 'unknown'
  if (st === 'blocked' || (Array.isArray(doc.blocked) && doc.blocked.includes(b))) blockedHit = b
  else if (st === 'open') openHit = b
}

if (blockedHit) {
  const info = doc.batches[blockedHit] || {}
  console.log('FAIL BATCH GATE 批次 ' + blockedHit + ' 被阻塞：' + (info.reason || '（未给原因）') + stamp)
  process.exit(5)
}

if (openHit) {
  const info = doc.batches[openHit] || {}
  // 字段兼容（Lead 05:02 ①）：closeConditions / close_conditions / p2_close_conditions 按序取第一个数组。
  // 兼容 per-batch（Lead 实际写法）与 top-level 两种位置；非数组一律视为「没有条件」，不静默当 0 条通过。
  const pickArray = (...cands) => cands.find((x) => Array.isArray(x)) || []
  const conds = pickArray(info.closeConditions, info.close_conditions, doc.p2_close_conditions, doc.closeConditions, doc.close_conditions)
  console.log('INFO BATCH 批次 ' + openHit + ' 未关闭，允许提交；关闭条件 ' + conds.length + ' 条：')
  conds.forEach((c, i) => console.log('  ' + (i + 1) + ') ' + c))
  if (Array.isArray(info.blocked_by) && info.blocked_by.length) console.log('  blocked_by: ' + info.blocked_by.join(' / '))
  // 0 条时必须显式告警（Lead 05:02 ②）：open 却没有关闭条件 = 判据缺口，不许静默空转
  if (conds.length === 0) {
    console.log('WARN BATCH 批次 ' + openHit + ' 为 open 但没有关闭条件（判据缺口）：检查 batches.' + openHit + '.closeConditions / close_conditions 是否为数组')
  }
  console.log('INFO BATCH 闸门文件 md5=' + md5 + '，updatedAt=' + (doc.updatedAt || '?') + '，conditions=' + conds.length)
  process.exit(0)
}

const passedConds = touched.map((b) => {
  const info = doc.batches[b] || {}
  const pickArray = (...cands) => cands.find((x) => Array.isArray(x)) || []
  return pickArray(info.closeConditions, info.close_conditions, doc.p2_close_conditions, doc.closeConditions, doc.close_conditions).length
})
console.log('INFO BATCH 触及批次 ' + touched.join('/') + ' 均为已放行状态（' + touched.map((b) => b + '=' + ((doc.batches[b] || {}).state || '?')).join(' ') + '）conditions=' + passedConds.join('/') + stamp)
