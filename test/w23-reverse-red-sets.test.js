/**
 * w23（P2 修复）：反向红集登记表判据——每个反向开关/模式必须红出的用例集合与 criteria/reverse-red-sets.json 完全相等。
 *
 * 为什么需要：P2 发现「红集多于登记」（同一变异连带红 e2e 用例），证据文件只写一条 ⇒ 靠备注糊；
 * 本判据把红集变成机器可检：多红=漏登记（fail），少红=判据退化（fail）。
 *
 * 正向：node --test test/w23-reverse-red-sets.test.js（每个 mode 真跑一次子进程）
 * 反向：DSH_RED_SETS_REVERSE=1 把某条期望改成不可能的值 ⇒ 必红（证明比对真的在比）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const registry = JSON.parse(readFileSync(join(ROOT, 'criteria', 'reverse-red-sets.json'), 'utf8'))
const reverseMode = process.env.DSH_RED_SETS_REVERSE || ''

function runMode(entry) {
  const env = { ...process.env, ...entry.env }
  delete env.NODE_TEST_CONTEXT
  const r = spawnSync(process.execPath, ['--test', entry.file], { cwd: ROOT, env, encoding: 'utf8', timeout: 900_000 })
  const out = String(r.stdout || '') + String(r.stderr || '')
  const reds = out.split('\n').filter((l) => l.startsWith('not ok ')).map((l) => l.replace(/^not ok \d+ - /, '').split(' ')[0]).sort()
  return { rc: r.status, reds, out }
}

test('J-RED-a 全部反向模式的实测红集必须与登记表完全相等（表驱动，条数=registry.sets.length）', { timeout: 3_600_000 }, () => {
  const diffs = []
  for (const entry of registry.sets) {
    const expect = [...entry.expect].sort()
    if (reverseMode === '1' && entry.id === registry.sets[0].id) expect.push('__reverse_impossible__')
    const { rc, reds, out } = runMode(entry)
    if (rc === 0) { diffs.push(entry.id + ': rc=0（应当红）'); continue }
    const same = expect.length === reds.length && expect.every((x, i) => x === reds[i])
    if (!same) diffs.push(entry.id + ': 登记=' + JSON.stringify(expect) + ' 实测=' + JSON.stringify(reds) + ' 尾=' + out.slice(-160).replace(/\n/g, ' '))
  }
  assert.deepEqual(diffs, [], 'J-RED-a：红集与登记必须完全相等；差异=' + JSON.stringify(diffs))
  console.log('J-RED-a 实测：' + registry.sets.length + ' 个模式红集全部与登记相等（条数由登记表驱动，改表即改覆盖）')
})
