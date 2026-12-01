import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkC19 } from '../scripts/lib/docs-time-fields.mjs'

const read = (name) => readFileSync(new URL('../' + name, import.meta.url), 'utf8')
const docs = { zhDoc: read('docs/PROTOCOL.md'), enDoc: read('docs/PROTOCOL.en.md'), agentsDoc: read('AGENTS.md') }
const title = '## 时间字段口径（0.14.4+，P3-D）'
const step = '`lines.last_seen`（库字段）= **step 边界**'
function replaceOne(text, from, to) {
  assert.equal(text.split(from).length - 1, 1, '夹具锚点必须唯一命中：' + from)
  return text.replace(from, () => to)
}

const checkZh = (zhDoc) => checkC19({ ...docs, zhDoc })
const stepMissing = ['docs/PROTOCOL.md last_seen=step 边界']
const titleMissing = ['docs/PROTOCOL.md 节标题']

test('C19 正本：中英协议和 AGENTS 交叉引用均通过', () => assert.deepEqual(checkC19(docs), []))
test('C19 A1 / R-l4-3：同节三处同义改写并去掉 Markdown 装饰仍绿', () => {
  const from = docs.zhDoc.indexOf(title + '\n')
  const to = docs.zhDoc.indexOf('\n## ', from + title.length)
  assert.ok(from >= 0 && to > from)
  let body = docs.zhDoc.slice(from, to)
  for (const [before, after] of [
    [step, 'lines.last_seen 对应 step 边界'],
    ['不代表进程此刻活着', '并不表示进程此刻仍在运行'],
    ['**不提供**「当前 turn 已持续多久」字段', '未提供“当前 turn 时长”字段'],
  ]) body = replaceOne(body, before, after)
  assert.deepEqual(checkZh(docs.zhDoc.slice(0, from) + body.replace(/[*`]/g, '') + docs.zhDoc.slice(to)), [])
})
test('C19 R-l4-1：删节内 step 边界；节外原句不能兜底', () => {
  const mutant = replaceOne(docs.zhDoc, step, '`lines.last_seen`（库字段）')
  assert.deepEqual(checkZh(mutant + '\n## 附录\n' + step + '\n'), stepMissing)
})
test('C19 R-l4-2：改节标题；引用和围栏代码中的原节不能兜底', () => {
  const from = docs.zhDoc.indexOf(title + '\n')
  const to = docs.zhDoc.indexOf('\n## ', from + title.length)
  assert.ok(from >= 0 && to > from)
  const fake = ['> ' + title, '', '~~~md', docs.zhDoc.slice(from, to), '~~~', ''].join('\n')
  assert.deepEqual(checkZh(fake + replaceOne(docs.zhDoc, title, '## 其他口径')), titleMissing)
})
test('C19 R-l4-4：字段与 step 边界共现但含义反转，仍按原条目报缺', () => {
  assert.deepEqual(checkZh(replaceOne(docs.zhDoc, step, 'lines.last_seen 与 step 边界无关')), stepMissing)
})
test('C19 删整节仍报缺标题', () => {
  const from = docs.zhDoc.indexOf(title + '\n')
  const to = docs.zhDoc.indexOf('\n## ', from + title.length)
  assert.ok(from >= 0 && to > from)
  assert.deepEqual(checkZh(docs.zhDoc.slice(0, from) + docs.zhDoc.slice(to)), titleMissing)
})
