/**
 * priority-config.mjs — G12（B2 0.15.2 D1013）priority 默认值的**唯一来源**。
 *
 * 为什么单独成文件：默认值原先散在 lib/index.js（配置解析）、lib/board-server.js（看板读 env）两处，
 * 形成「配置面说一套、看板读另一套」的脱钩（Lead 2026-12-07 15:41 审计第 6 条）。现在：
 *   ① index.js 解析配置时用这里做 fallback；② board-server 只接受注入的 priority（缺省用这里），
 *   ③ 不再读任何 DSH_AGENT_LINES_PRIORITY_xxx / DSH_AGENT_LINES_STARVATION_MS 环境变量；④ 判据断言「配置解析默认值 === 本常量」。
 */
export const DEFAULT_PRIORITY = Object.freeze({
  enabled: false,          // D1013：默认关闭；关闭时 claim 与 0.15.1 逐字节一致（单键 FIFO）
  urgentWindowMs: 60_000,  // 配额窗口
  urgentMaxRatio: 0.2,     // 配额比例上界 0.9（保证 Q<B）
  starvationMs: 1_800_000, // 超龄插队阈值（对齐既有 defer 口径 30min）
})

/** 合并注入值（只认已知键，未给的落默认；非法值由调用方 fail-closed 校验）。 */
export function resolvePriority(overrides) {
  const o = overrides && typeof overrides === 'object' ? overrides : {}
  const pick = (key) => (o[key] === undefined || o[key] === null ? DEFAULT_PRIORITY[key] : o[key])
  return {
    enabled: pick('enabled') === true,
    urgentWindowMs: Number(pick('urgentWindowMs')),
    urgentMaxRatio: Number(pick('urgentMaxRatio')),
    starvationMs: Number(pick('starvationMs')),
  }
}
