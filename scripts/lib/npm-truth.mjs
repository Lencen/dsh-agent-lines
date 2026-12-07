/**
 * npm-truth.mjs — 发布声明对账的判定纯函数（B2 2026-12-07，Lead 15:14 ②）。
 *
 * 为什么要拆出来：C14d 的判定逻辑此前内联在 check-docs-consistency.mjs 里，只能靠真打 npm registry 才能验；
 * 而「发布后豁免必须失效」这条守门恰恰**不能在发布前**真打（真打就等于发布）。拆成纯函数后：
 *   ① 判定表可以逐格单测（pending/latest/reachable 三轴全组合）；
 *   ② 门禁只负责取数 + 调本函数 + 把结果映射成 PASS/FAIL/SKIP，接线由源级断言咬住；
 *   ③ 反向可把本函数改回「待发布一律 pending」来证明守门真的会红。
 *
 * 返回 { result, reason }：result ∈ ok | mismatch | na | pending。
 */
export function decideNpmTruth({ pkgVersion, pendingWord, headNote, reachable, latest }) {
  const ver = String(pkgVersion)
  const latestKnown = reachable === true && typeof latest === 'string' && latest.trim() !== ''
  if (pendingWord === true) {
    // 发布后守门（②）：registry 已经能看到这个版本 ⇒ 「待发布」是过期声明，豁免必须失效。
    if (latestKnown && latest.trim() === ver) {
      return { result: 'mismatch', reason: '待发布豁免失效：registry latest 已是 ' + ver + '，但 CHANGELOG 仍标「' + String(headNote || '').trim() + '」——文档与事实不符，须改回已发布态' }
    }
    return { result: 'pending', reason: '待发布版本 ' + ver + ' 不做 registry 对账（CHANGELOG 状态词=' + String(headNote || '').trim() + '；registry latest=' + (latestKnown ? latest.trim() : '未取到') + '）' }
  }
  if (!latestKnown) return { result: 'na', reason: '缺对象:npm registry 可达性（真值未检，走 P1 四态）' }
  if (latest.trim() === ver) return { result: 'ok', reason: '声明 ' + ver + ' 在 registry latest——真已发布' }
  return { result: 'mismatch', reason: '声明已发布 ' + ver + '，registry latest=' + latest.trim() + '（versions 无此版本或不是 latest）——文档敢说已发布，registry 说没有' }
}
