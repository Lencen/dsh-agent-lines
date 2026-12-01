// C19：以节标题定作用域；只放宽 Markdown 装饰和列出的等义关系，不做自然语言推断。
function section(doc, title) {
  let fence = null
  let body = null
  let collecting = false
  for (const line of doc.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (marker) {
      const token = marker[1]
      if (!fence) fence = token
      else if (token[0] === fence[0] && token.length >= fence.length && !marker[2].trim()) fence = null
      continue
    }
    if (fence) continue
    const heading = /^ {0,3}(#{1,2})[ \t]+(.+?)\s*$/.exec(line)
    if (heading) {
      collecting = heading[1] === '##' && heading[2] === title
      if (collecting) {
        if (body !== null) return null // 重复标题不可判定，不从多个节里凑事实
        body = []
      }
    } else if (collecting) body.push(line)
  }
  return body
}

const ZH_TITLE = '时间字段口径（0.14.4+，P3-D）'
const EN_TITLE = 'Time field semantics (0.14.4+, P3-D)'
const normalize = (line) => line.replace(/[*`]/g, '').replace(/[「」“”]/g, '"').replace(/[ \t]+/g, ' ')

export function checkC19({ zhDoc, enDoc, agentsDoc }) {
  const zh = section(zhDoc, ZH_TITLE)
  const en = section(enDoc, EN_TITLE)
  const need = [
    ['AGENTS.md 交叉引用节名', agentsDoc.includes(ZH_TITLE)],
    ['docs/PROTOCOL.md 节标题', zh !== null],
    ['docs/PROTOCOL.en.md 节标题', en !== null],
  ]
  const has = (body, re) => body.some((line) => re.test(normalize(line)))
  // 用明确的肯定关系替代单纯共现：「与 … 无关」不是定义。
  // 字段注解放宽，但不跨同一行里的另一个分句或另一个列表项。
  if (zh !== null) need.push(
    ['docs/PROTOCOL.md last_seen=step 边界', has(zh, /\b(?:lines\.)?last_seen(?:\s*[（(][^）)]*[）)])?\s*(?:[=＝]|属于|对应|记录在|以)\s*step\s*边界(?=\s*(?:$|[：:。；;，,]|为))/)],
    ['docs/PROTOCOL.md lastActivityAt=消息层', has(zh, /\blastActivityAt(?:\s*[（(][^）)]*[）)])?\s*(?:[=＝]|属于|对应|表示)\s*消息层/)],
    ['docs/PROTOCOL.md 无 turn 时长字段句', has(zh, /(?:不提供|未提供|没有|尚无|无)\s*["']?(?:当前\s*turn\s*已持续多久|(?:当前\s*)?turn\s*时长)["']?\s*(?:字段|$|[。；;，,])/)],
    ['docs/PROTOCOL.md lastActivityAt 不代表进程活着', has(zh, /\blastActivityAt\b[^。；;]*(?:[。；;]\s*(?:它\s*)?)?(?:不代表|并不表示|不表示|并非意味着)\s*(?:该)?进程(?:此刻|当前)?(?:还|仍)?(?:活着|在运行)/)],
  )
  if (en !== null) need.push(
    ['docs/PROTOCOL.en.md last_seen=step boundary', has(en, /\b(?:lines\.)?last_seen(?:\s*\([^)]*\))?\s*(?:=|is|records)\s+(?:the\s+)?step[ -]boundary\b/i)],
    ['docs/PROTOCOL.en.md lastActivityAt=message-layer', has(en, /\blastActivityAt(?:\s*\([^)]*\))?\s*(?:=|is|tracks)\s+(?:the\s+)?message[ -]layer\b/i)],
    ['docs/PROTOCOL.en.md 无 turn 时长字段句', has(en, /\b(?:does not provide|provides no|does not include)\s+(?:a\s+)?["']?current turn duration["']?\s+field\b/i)],
    ['docs/PROTOCOL.en.md 不代表进程活着', has(en, /\blastActivityAt\b[^.;]*(?:[.;]\s*(?:it\s*)?)?(?:does not mean|does not indicate)\s+(?:that\s+)?the process is (?:still )?(?:alive|running)\b/i)],
  )
  return need.filter(([, pass]) => !pass).map(([name]) => name)
}
