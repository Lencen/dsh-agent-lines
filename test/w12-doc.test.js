import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

// ============================================================================
// P3-D（W12-doc）：last_seen 与 lastActivityAt 的语义必须写进文档，且由门禁咬住。
//   last_seen       = step 边界（acquire/heartbeat/release 写），只证明进程活着
//   lastActivityAt  = 消息层最后活动，不代表进程此刻活着
// 反向：删掉 PROTOCOL.md 的「时间字段口径」整节 -> C19 必须红、门禁 rc 必须非 0。
// ============================================================================

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')
const tmpDirs = []

function tmpBase(prefix = 'agent-lines-w12-') {
  const dir = mkdtempSync(join(process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

test.after(() => {
  for (const dir of tmpDirs) { try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } }
})

function gate(tree) {
  const run = spawnSync(process.execPath, ['scripts/check-docs-consistency.mjs', '--json'], { cwd: tree, encoding: 'utf8', timeout: 180_000 })
  const out = String(run.stdout ?? '')
  const brace = out.indexOf('{')
  let payload = null
  try { payload = brace < 0 ? null : JSON.parse(out.slice(brace)) } catch { payload = null }
  return { status: run.status, payload, raw: out + String(run.stderr ?? '') }
}

test('P3-D：正常树上 C19 绿（last_seen=step 边界 / lastActivityAt=消息层 都已写进两份 PROTOCOL + AGENTS 交叉引用）', () => {
  const result = gate(ROOT)
  assert.equal(result.status, 0, '文档门禁必须 rc=0；输出=' + result.raw.slice(-800))
  const c19 = (result.payload?.checks ?? []).find(check => String(check.name).includes('C19'))
  assert.ok(c19 !== undefined, '门禁输出里必须存在 C19 这一项')
  assert.equal(c19.pass, true, 'C19 必须绿；detail=' + JSON.stringify(c19.detail))
})

test('反向：删掉「时间字段口径」整节 -> C19 必红、门禁 rc!=0', () => {
  const dir = tmpBase('agent-lines-w12-reverse-')
  cpSync(ROOT, dir, { recursive: true, dereference: true, filter: (src) => !src.includes('/.git/') && !src.endsWith('/.git') && !src.includes('/node_modules/') && !src.endsWith('/node_modules') })
  const doc = join(dir, 'docs', 'PROTOCOL.md')
  const source = readFileSync(doc, 'utf8')
  const start = source.indexOf('## 时间字段口径（0.14.4+，P3-D）')
  assert.notEqual(start, -1, '变异锚点必须存在')
  const nextHead = source.indexOf('\n## ', start + 10)
  assert.notEqual(nextHead, -1, '必须找到下一个二级标题作为截断点')
  writeFileSync(doc, source.slice(0, start) + source.slice(nextHead + 1))
  const result = gate(dir)
  const c19 = (result.payload?.checks ?? []).find(check => String(check.name).includes('C19'))
  assert.equal(c19?.pass, false, '删掉该节后 C19 必须红；' + JSON.stringify(c19))
  assert.notEqual(result.status, 0, '删掉该节后门禁必须非 0 退出；实际 rc=' + result.status)
})
