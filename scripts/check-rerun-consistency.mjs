#!/usr/bin/env node
/**
 * check-rerun-consistency.mjs — F2 交付闸 D 段 CLI（判定逻辑在 lib/rerun-consistency.mjs）。
 *
 * 用法：
 *   node scripts/check-rerun-consistency.mjs --target scripts/check-pack-contents.mjs
 *   node scripts/check-rerun-consistency.mjs --target scripts/check-docs-consistency.mjs --mode-b=--json
 * 退出码：0 一致 / 1 不一致（NON_DETERMINISTIC）/ 3 参数错误
 * 反向（判据侧）：DSH_RERUN_COMPARE_REVERSE=1 ⇒ 退化成只比 rc（复现漏判，供 R-F2）。
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { guardArgs } from './lib/args-guard.mjs'
import { normalizeVerdicts, compareVerdicts, formatReport } from '../lib/rerun-consistency.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
guardArgs({
  script: 'check-rerun-consistency.mjs',
  known: ['--target <path>', '--mode-a <args>', '--mode-b <args>'],
  description: 'F2 D 段：同一被验物两种复跑模式的结论集合必须一致（只比集合，不比 rc）',
  argHelp: {
    '--target': '被验脚本（相对仓根或绝对路径）',
    '--mode-a': '模式 A 附加参数（用 = 传，如 --mode-a=--json）',
    '--mode-b': '模式 B 附加参数（如 --mode-b=--json）',
  },
  examples: [
    'node scripts/check-rerun-consistency.mjs --target scripts/check-pack-contents.mjs',
    'node scripts/check-rerun-consistency.mjs --target scripts/check-docs-consistency.mjs --mode-b=--json',
  ],
})

const argv = process.argv.slice(2)
function pick(flag) {
  const at = argv.findIndex((a) => a === flag || a.startsWith(flag + '='))
  if (at < 0) return null
  const token = argv[at]
  if (token.startsWith(flag + '=')) return token.slice(flag.length + 1)
  const next = argv[at + 1]
  return next === undefined || next.startsWith('--') ? true : next
}
const target = pick('--target')
if (typeof target !== 'string' || target.trim() === '') { console.error('缺少 --target（被验脚本路径）'); process.exit(3) }
const targetPath = resolve(ROOT, target)
if (!existsSync(targetPath)) { console.error('目标不存在: ' + targetPath); process.exit(3) }
const splitArgs = (raw) => (typeof raw === 'string' ? raw.split(' ').map((s) => s.trim()).filter(Boolean) : [])
const argsA = splitArgs(pick('--mode-a'))
const argsB = splitArgs(pick('--mode-b'))
const onlyRc = process.env.DSH_RERUN_COMPARE_REVERSE === '1'

function run(args) {
  const r = spawnSync(process.execPath, [targetPath, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 600_000, maxBuffer: 32 * 1024 * 1024 })
  return { rc: r.status, stdout: String(r.stdout || '') }
}
const a = run(argsA)
const b = run(argsB)
const aSet = normalizeVerdicts(a.stdout)
const bSet = normalizeVerdicts(b.stdout)
const result = compareVerdicts({ aSet, bSet, rcA: a.rc, rcB: b.rc, onlyRc })
for (const line of formatReport({ target, argsA, argsB, rcA: a.rc, rcB: b.rc, aSet, bSet, result })) console.log(line)
process.exit(result.consistent ? 0 : 1)
