#!/usr/bin/env node
/* UIUX 0.6.6 read-only browser E2E: bento + views + empty/error/stale/mobile */
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { startBoardServer } from '../lib/board-server.js'
// 0.14.3（Lead 裁定 2026-11-25T03:19）：本用例覆盖的是 legacy 冻结壳（0.12.0 视图），选择器与 board2 代际脱节；
// 重写不在 0.14.3 范围，删掉又会丢失「legacy 是否还活着」的唯一证据 -> 标 SKIP 不删不改。
// 替代覆盖点：test/board-render-e2e.mjs（board2 渲染）+ scripts/board2-views-smoke.mjs（视图契约）。
// 需要临时复跑 legacy：UIUX_E2E_FORCE=1 node test/uiux-board-e2e.mjs
if (process.env.UIUX_E2E_FORCE !== '1') {
  console.log('UIUX_E2E: SKIP (legacy 壳已冻结 0.12.0 视图，选择器代际脱节；board2 覆盖见 test/board-render-e2e.mjs 与 scripts/board2-views-smoke.mjs；复跑设 UIUX_E2E_FORCE=1)')
  process.exit(0)
}
const require = createRequire(import.meta.url)
const { chromium } = require('/home/xiaoqi/lions/node_modules/playwright')
const dir = mkdtempSync(join(tmpdir(), 'agent-lines-e2e-'))
const now = Date.now()
const board = {
  schemaVersion: 1, available: true, generatedAt: now,
  manager: { line: 'manager', sessionId: 's-manager', role: 'lead' },
  tasks: [
    { id: 'task-1', subject: '总任务', status: 'in_progress', ownerName: 'writer', ownerLine: 'writer', parentTaskId: null, blockedBy: [] },
    { id: 'task-2', subject: '阻塞任务', status: 'pending', ownerName: 'writer', parentTaskId: 'task-1', blockedBy: ['task-1'], staleOwner: true },
  ],
  lines: [
    { label: 'manager', status: 'online', lifecycle: 'active', generation: 1, officialTeamAvailable: true, officialTeamLead: true, deptSummary: { total: 2, done: 0, inProgress: 1, blocked: 1, stale: 0 }, subteamPolicy: null, maxMembers: null },
    { label: 'writer', status: 'online', lifecycle: 'active', generation: 1, officialTeamAvailable: true, officialTeamLead: true, deptSummary: { total: 2, done: 1, inProgress: 1, blocked: 0, stale: 0 }, subteamPolicy: 'ask', maxMembers: 2 },
    { label: 'reviewer', status: 'offline', lifecycle: 'active', generation: 1, officialTeamAvailable: false, officialTeamLead: false, deptSummary: null, subteamPolicy: null, maxMembers: null },
  ],
  messages: [{ id: 'msg-1', from: 'manager', to: 'writer', kind: 'task', state: 'acked', taskRef: 'task-1', at: now, summary: '写第一章' }],
  inbox: [], quality: [], deliveries: [],
}
const dept = {
  schemaVersion: 1, available: true, line: 'writer',
  officialTeam: { leadName: 'lead', members: [{ name: 'lead', role: 'lead' }, { name: 'writer-sub', role: 'teammate' }] },
  summary: { total: 2, done: 1, inProgress: 1, blocked: 0, stale: 0 },
  subteamAudit: { members: 2, tasks: 2, policies: ['ask'], maxMembers: 2, overLimit: false },
  tasks: [{ id: 'task-1', subject: 'W1', status: 'in_progress', parentTaskId: null, subteamPolicy: 'ask', maxMembers: 2 }, { id: 'task-2', subject: 'W2', status: 'completed', parentTaskId: null }],
  messages: [],
}
const metrics = {
  schemaVersion: 1, generatedAt: now,
  tasks: { manager: { total: 2, done: 0, inProgress: 1, blocked: 1, stale: 0 }, byLine: [{ line: 'manager', total: 2, done: 0, inProgress: 1, blocked: 1 }, { line: 'writer', total: 2, done: 1, inProgress: 1, blocked: 0 }] },
  sessions: { lines: 3, officialMembers: 3 },
  messages: { total: 1, byKind: [{ kind: 'task', n: 1 }], byState: [{ state: 'acked', n: 1 }], trend: [{ day: '2026-11-10', n: 1 }] },
  tokens: { byLine: [{ line: 'manager', decodeTokens: 100 }, { line: 'writer', decodeTokens: 200 }], total: 300, basis: 'session-level; not per task' },
  lines: [{ label: 'manager', activity: { decodeTokens: 100 } }, { label: 'writer', activity: { decodeTokens: 200 } }],
  limitations: ['official tasks have no timestamps', 'tokens are session-level'],
}
for (const [name, data] of [['team-board.json', board], ['team-board.writer.json', dept], ['team-metrics.json', metrics]]) writeFileSync(join(dir, name), JSON.stringify(data))
// 0.14.3：本用例断言的是 legacy 壳（#tree/.card/各线摘要），显式 board2:false 才打到 board-legacy.html
const { server, url } = await startBoardServer({ dir, host: '127.0.0.1', port: 0, board2: false })
let browser
const fails = []
const check = (ok, msg) => { if (!ok) fails.push(msg) }
const assertText = async (page, sel, text) => { const t = await page.locator(sel).innerText(); check(t.includes(text), 'text '+sel+' expected '+text+' got '+t) }
try {
  browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/google-chrome' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#tree .node', { timeout: 5000 })
  check(await page.locator('.card').count() === 4, '4 cards')
  check(await page.locator('.slot-title').count() === 4, '4 title slots')
  check(await page.locator('.slot-meta .slot-owner').count() === 4, '4 owner slots')
  check(await page.locator('.slot-meta .slot-time').count() === 4, '4 time slots')
  check(await page.locator('.slot-actions').count() === 4, '4 action slots')
  check(await page.locator('[data-level]').count() >= 4, 'data-level')
  await assertText(page, '#mainBody', '各线摘要')
  await page.click('[data-view="tasks"]'); await assertText(page, '#mainTitle', '任务'); await assertText(page, '#mainBody', 'stale')
  await page.click('[data-view="dept"]'); await assertText(page, '#mainBody', '该线未接官方团队')
  await page.click('#tree .node[data-id="writer"]'); await page.waitForTimeout(300)
  await assertText(page, '#sideBody', 'writer')
  await page.click('[data-view="dept"]'); await assertText(page, '#mainBody', 'writer-sub')
  await page.click('[data-view="metrics"]'); await assertText(page, '#mainBody', '300')
  await page.click('#tree .node[data-id="reviewer"]'); await page.click('[data-view="dept"]'); await page.waitForTimeout(300); await assertText(page, '#mainBody', '该线未接官方团队')
  await page.route('**/api/team-board', route => route.fulfill({ status: 500, body: 'boom' })); await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(800); await assertText(page, '#mainBody', '读取失败'); await page.unroute('**/api/team-board')
  await page.route('**/api/team-metrics', route => route.fulfill({ status: 404, body: 'none' })); await page.reload({ waitUntil: 'domcontentloaded' }); await page.waitForTimeout(800); await page.click('[data-view="metrics"]'); await page.waitForTimeout(300)
  // E5.2 正向面（读取失败 -> .bd-error-banner + 失败原因 >=6 字）本用例打的是 legacy 冻结壳：
  // board-legacy.html 被 views-smoke V10「legacy 冻结 sha」锁死（baseline d37baa83…），加 banner 会让 V10 变红。
  // 故此处删掉旧文案断言，E5.2 的机检由 scripts/check-empty-state.mjs 的 E5（--inject=live503，P4 批次接线）覆盖 board2 页；
  // legacy 壳的读取失败文案由上一行 '#mainBody 读取失败' 断言覆盖（team-board 500 分支）。
  // 待 Lead 裁定：legacy 壳是否解冻以支持 E5.2（解冻需同步升 V10 baseline）。
  await page.unroute('**/api/team-metrics')
  check(errors.length === 0, 'page errors: '+errors.join('; '))
  await page.setViewportSize({ width: 768, height: 900 })
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2), 'mobile no horizontal overflow')
  await page.screenshot({ path: '/tmp/uiux-board-066-readonly.png', fullPage: true })
  console.log('E2E-066 '+(fails.length ? 'FAIL' : 'PASS'))
  for (const f of fails) console.log(' - '+f)
  process.exitCode = fails.length ? 1 : 0
} catch (e) {
  console.error('E2E-066 ERROR', e)
  process.exitCode = 1
} finally {
  if (browser) await browser.close()
  await new Promise(r => server.close(r))
  rmSync(dir, { recursive: true, force: true })
}
