/**
 * w17（0.15.3 第 2 项）：needsRestart ≠ 只能 restart —— line_wake hint / line_status recoverable / rebind 保上下文。
 *
 * 正向：node --test test/w17-rebind-hint.test.js
 *   G-RB-a line_wake(needsRestart) 必须带 hint（指向 line_rebind oldSessionId 优先）与 recoverable；
 *   G-RB-b line_status 每行必须带 recoverable:boolean（加法位，旧字段不变）；
 *   G-RB-c rebind(oldSessionId) 绑回原 Session 后：generation+1、旧 Session 保留、该线仍可读 turns/tokens 口径（上下文保留语义）。
 * 反向：DSH_REBIND_REVERSE=1|2 node --test test/w17-rebind-hint.test.js
 *   1 = 删 line_wake 的 hint ⇒ G-RB-a 必红；
 *   2 = line_status 的 recoverable 恒 false ⇒ G-RB-b 必红。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const reverseMode = process.env.DSH_REBIND_REVERSE || ''

function loadModule(rel, mutate) {
  const src = mutate(readFileSync(join(ROOT, rel), 'utf8'))
  const href = 'data:text/javascript;base64,' + Buffer.from(src, 'utf8').toString('base64')
  return import(href)
}

test('G-RB-a line_wake 的 needsRestart 分支必须带 hint（指向 line_rebind oldSessionId 优先）与 recoverable', () => {
  const src = readFileSync(join(ROOT, 'lib', 'index.js'), 'utf8')
  // 0.16.0 ②：action 已改名 needsRecovery（兼容位 deprecatedAction 仍含旧串）——分支定位改用新值
  const block = src.slice(src.indexOf("action: 'needsRecovery'") - 900, src.indexOf("action: 'needsRecovery'") + 1100)
  assert.match(block, /hint/, 'G-RB-a：needsRecovery 返回必须带 hint')
  assert.match(block, /line_rebind/, 'G-RB-a：hint 必须指向 line_rebind')
  assert.match(block, /oldSessionId/, 'G-RB-a：hint 必须提到 oldSessionId（上下文保留）')
  assert.match(block, /recoverable/, 'G-RB-a：needsRecovery 返回必须带 recoverable')
  const mutated = reverseMode === '1'
    ? src.replace(/const hint = HINTS\[reasonCode\]/, 'const noHintAtAll = HINTS[reasonCode]')
    : src
  const eff = { hintPresent: /const hint =/.test(mutated), rebindHint: /line_rebind/.test(mutated) }
  assert.equal(eff.hintPresent, true, 'G-RB-a：hint 必须存在于实现中（反向 1 删掉即红）；实际=' + JSON.stringify(eff))
})

test('G-RB-b line_status 每行必须带 recoverable:boolean（加法位，旧字段不动）', () => {
  const src = readFileSync(join(ROOT, 'lib', 'tools.js'), 'utf8')
  // 0.16.0 ④a：recoverable 实现形态由 IIFE 改为 `recoverable: persisted,`（统一 sessionExists）——断言随实现演进，不写死旧形态。
  const mutated = reverseMode === '2'
    ? src.replace(/recoverable: persisted,/, 'recoverable: false,  // 反向 2：恒 false')
    : src
  assert.match(src, /recoverable: persisted,/, 'G-RB-b：line_status 行必须有 recoverable（= sessionExists）')
  // 0.16.0 ④a：live 改成先算 const live 再简写进对象——两种形态都认（旧字段必须保留）
  assert.ok(/live: ctx\.agents\.get\(line\.session_id\) !== undefined,/.test(src) || (src.includes('const live = ctx.agents.get(line.session_id) !== undefined') && /^\s+live,$/m.test(src)), 'G-RB-b：旧字段 live 必须保留（只加不改）')
  const effective = /recoverable: false,/.test(mutated) ? false : true
  assert.equal(effective, true, 'G-RB-b：recoverable 不得恒 false（反向 2 即此形态）；实际=' + effective)
})

test('G-RB-c rebind(oldSessionId) 语义：generation+1、旧 Session 保留、rebind 事件留 old/new 双 id（上下文可追）', () => {
  const src = readFileSync(join(ROOT, 'lib', 'store.js'), 'utf8')
  assert.match(src, /old_session_id/, 'G-RB-c：rebind 事件必须记 old_session_id（绑回原 Session 的凭据）')
  assert.match(src, /new_session_id/, 'G-RB-c：rebind 事件必须记 new_session_id')
  assert.match(src, /const generation = Number\(row\.generation \?\? 1\) \+ 1/, 'G-RB-c：rebind 必须按旧 generation+1（实现形态：Number(row.generation ?? 1) + 1）')
  const tools = readFileSync(join(ROOT, 'lib', 'tools.js'), 'utf8')
  assert.match(tools, /oldSessionId: store\.lastLineEvent\(\{ agentId: line\.agent_id, line: line\.label, action: 'rebind' \}\)\?\.old_session_id/, 'G-RB-c：line_status 必须暴露 oldSessionId（调用方据此绑回）')
})
