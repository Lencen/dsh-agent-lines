/**
 * rerun-consistency.mjs — F2 交付闸 D 段的核心判定（0.15.2 B3）。
 *
 * 为什么放 lib：判定逻辑要能被判据直接单测（scripts/ 下的脚本不被 R3 观测量扫描，也不好复跑）；
 * 交付闸只做「取数 + 调本模块 + 打印 + 定 rc」。
 *
 * 契约：
 *   normalizeVerdicts(stdout) -> string[]  归一化成「结论 名字」的有序去重集合（细节不进集合）；
 *   compareVerdicts({ aSet, bSet, rcA, rcB, onlyRc }) -> { consistent, onlyA, onlyB, verdict }
 *   formatReport(...) -> 行数组（RERUN_* 前缀，供人读与判据解析）。
 *
 * 关键口径（PLAN §4 F2）：0.15.1 已证「rc 相同不代表结论相同」，故一致性的主判据是**集合相等**；
 * onlyRc=true 只是反向开关（复现「只比 rc ⇒ 漏判」），生产路径不得开启。
 */
const VERDICT_PREFIX_RE = /^(PASS|FAIL|SKIP|UNVERIFIED)\s+(.+?)(?:\s{2,}.*)?$/
const VERDICT_SUFFIX_RE = /^([A-Za-z0-9_][A-Za-z0-9_.\- ]*?):\s*(PASS|FAIL|SKIP|UNVERIFIED)\b/
// 名字归一：去掉尾部括号细节（人读行会把 skip 原因写在括号里，json 的 name 不带）——否则两模式天然不同
const baseName = (raw) => {
  let name = String(raw).trim()
  // 反复剥：尾部括号细节 + 尾部 SKIP-EXPECTED 标记（人读行的形态是 `PASS <name>  SKIP-EXPECTED (…)`）
  for (let i = 0; i < 4; i += 1) {
    const next = name.replace(/(\s*\([^)]*\))+\s*$/, '').replace(/\s+SKIP-EXPECTED\s*$/, '').trim()
    if (next === name) break
    name = next
  }
  return name
}
/** 判定归一：SKIP-EXPECTED / UNVERIFIED 属于「跳过/未检」，不是 PASS（人读行的前缀可能是 PASS）。 */
const verdictOf = (kind, detail) => {
  const d = String(detail || '')
  if (kind === true || kind === 'PASS') {
    if (/SKIP-EXPECTED \(/.test(d)) return 'SKIP'
    if (/UNVERIFIED \(/.test(d)) return 'UNVERIFIED'
    return 'PASS'
  }
  if (kind === false || kind === 'FAIL') return 'FAIL'
  return String(kind)  // 'SKIP' / 'UNVERIFIED' 原样保留（人读行的前缀就是结论）
}

/** 两种判定行形态都认：`PASS <name>  detail` 与 `<NAME>: PASS (detail)`。 */
export function normalizeVerdicts(stdout) {
  const text = String(stdout == null ? '' : stdout)
  // --json 模式：stdout 是 { checks: [...] } ⇒ 从 checks 还原同一套「结论 名字」，否则两模式天然不可比
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) {
    try {
      const payload = JSON.parse(trimmed)
      if (payload && Array.isArray(payload.checks)) {
        const fromJson = new Set()
        for (const c of payload.checks) {
          if (!c || typeof c.name !== 'string') continue
          fromJson.add(verdictOf(c.pass, String(c.detail || '')) + ' ' + baseName(c.name))
        }
        return [...fromJson].sort()
      }
    } catch {}
  }
  const seen = new Set()
  for (const line of text.split('\n')) {
    const pre = line.match(VERDICT_PREFIX_RE)
    if (pre) { seen.add(verdictOf(pre[1], line) + ' ' + baseName(pre[2])); continue }
    const suf = line.match(VERDICT_SUFFIX_RE)
    if (suf) seen.add(suf[2] + ' ' + baseName(suf[1]))
  }
  return [...seen].sort()
}

export function compareVerdicts({ aSet = [], bSet = [], rcA = null, rcB = null, onlyRc = false } = {}) {
  const onlyA = aSet.filter((x) => !bSet.includes(x))
  const onlyB = bSet.filter((x) => !aSet.includes(x))
  const setsEqual = onlyA.length === 0 && onlyB.length === 0
  const consistent = onlyRc ? rcA === rcB : setsEqual
  return {
    consistent,
    onlyA,
    onlyB,
    verdict: consistent ? 'PASS' : 'FAIL NON_DETERMINISTIC',
    reason: consistent
      ? (onlyRc ? 'rc 相等（反向模式：只比 rc）' : '两模式结论集合一致')
      : '两模式结论集合不同（only-A=' + onlyA.length + ', only-B=' + onlyB.length + '）',
  }
}

export function formatReport({ target, argsA = [], argsB = [], rcA, rcB, aSet, bSet, result }) {
  const lines = []
  lines.push('RERUN_TARGET: ' + target + (argsA.length ? ' [A: ' + argsA.join(' ') + ']' : '') + (argsB.length ? ' [B: ' + argsB.join(' ') + ']' : ''))
  lines.push('RERUN_MODE_A: rc=' + rcA + ' verdicts=' + aSet.length)
  lines.push('RERUN_MODE_B: rc=' + rcB + ' verdicts=' + bSet.length)
  if (result.onlyA.length || result.onlyB.length) {
    lines.push('RERUN_ONLY_A: ' + (result.onlyA.join(' | ') || '-'))
    lines.push('RERUN_ONLY_B: ' + (result.onlyB.join(' | ') || '-'))
  } else {
    lines.push('RERUN_DELTA: none（两模式结论集合一致）')
  }
  lines.push('RERUN_CONSISTENCY: ' + result.verdict + ' (' + aSet.length + ' verdicts, rc ' + rcA + '/' + rcB + ')')
  return lines
}
