#!/usr/bin/env node
/**
 * board-p6-render.test.js（B2 2026-12-07 P6 补强）：示例态不渲染伪造百分比——渲染层判据。
 *
 * 为什么必须渲染层：静态 grep 只能证明源码里有分支，证明不了浏览器里真的没渲染出「null%」。
 * 本用例真起看板服务 + 真跑 headless Chrome（CDP），读渲染后 DOM 的文本与属性：
 *   ① 示例态 workflow 区文本不得含「%」或 null；② 进度数字位必须「未采集」；③ progress 不得带 value 属性；
 *   ④ 真实工作流仍必须渲染 pct%（防「删掉进度冒充合规」）。
 *
 * 正跑：node --test test/board-p6-render.test.js
 * 反向：DSH_P6_RENDER_REVERSE=1 node --test test/board-p6-render.test.js
 *   1 = 把 synthetic 分支改回 value=pct + pct%（副本落外置盘，S10 挂载守卫 fail-closed）⇒ 渲染层断言必红。
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { LineStore } from '../lib/store.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const reverseMode = process.env.DSH_P6_RENDER_REVERSE || ''
const tmpDirs = []
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const REQUIRED_MOUNT = '/media/xiaoqi/数据'
function assertExternalDiskMounted(base) {
  if (!String(base).startsWith(REQUIRED_MOUNT)) { console.error('FATAL 副本基址不是外置盘: ' + base); process.exit(1) }
  const points = readFileSync('/proc/mounts', 'utf8').split('\n').map((l) => l.split(' ')[1])
  if (!points.includes(REQUIRED_MOUNT)) { console.error('FATAL 外置盘未挂载: ' + REQUIRED_MOUNT); process.exit(1) }
}
const chrome = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean).find(existsSync)

function newLocalDir(prefix) {
  const base = process.env.DSH_TEST_TMP_LOCAL || '/home/xiaoqi/.cache/dsh-test-tmp'
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, prefix))
  tmpDirs.push(dir)
  return dir
}

const PROBE = "(function(){var b=document.getElementById('bd-ov-workflow-body');var p=b?b.querySelector('progress.bd-wf-progress-bar'):null;var num=b?b.querySelector('b.num'):null;return {ready:!!b, text:(b?b.innerText:'').replace(/\\s+/g,' ').trim(), progressText:(num?num.textContent:'').trim(), hasValueAttr:p?p.hasAttribute('value'):null, barHtml:p?p.outerHTML:''}})()"

async function renderScenario({ teamMd, treeRoot }) {
  const dir = newLocalDir('p6render-')
  const teamRoot = join(dir, 'team')
  mkdirSync(teamRoot, { recursive: true })
  writeFileSync(join(teamRoot, 'TEAM.md'), teamMd)
  writeFileSync(join(teamRoot, 'registry.json'), JSON.stringify({ version: 1, lines: [] }))
  const dbPath = join(dir, 'lines.db')
  const store = new LineStore(dbPath)
  for (const label of ['manager', 'writer']) store.acquire({ agentId: 'agent-p6', line: label, sessionId: 'sess-' + label, instanceId: 'inst', ttlMs: 600000 })
  store.close()
  const board = { schemaVersion: 1, protocolVersion: '0.4', available: true, generatedAt: Date.now(), manager: { line: 'manager', sessionId: 'sess-manager', role: 'lead' }, lines: [{ label: 'manager', status: 'online', lifecycle: 'active' }, { label: 'writer', status: 'online', lifecycle: 'active' }], tasks: [] }
  writeFileSync(join(teamRoot, 'team-board.json'), JSON.stringify(board))
  const mod = await import(pathToFileURL(join(treeRoot, 'lib/board-server.js')).href)
  const started = await mod.startBoardServer({ dir, dbPath, teamRoot, host: '127.0.0.1', port: 0, board2: true })
  const port = 9400 + Math.floor(Math.random() * 400)
  const userData = join(dir, 'chrome-profile')
  const proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars', '--window-size=1440,1000', '--remote-debugging-port=' + port, '--user-data-dir=' + userData, 'about:blank'], { stdio: 'ignore' })
  let ws
  try {
    let version = null
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch('http://127.0.0.1:' + port + '/json/version'); if (r.ok) { version = await r.json(); break } } catch (e) {}
      await sleep(250)
    }
    assert.ok(version, 'Chrome 必须能起来（CDP /json/version 可达）')
    const tab = await (await fetch('http://127.0.0.1:' + port + '/json/new?url=about:blank', { method: 'PUT' })).json()
    ws = new WebSocket(tab.webSocketDebuggerUrl)
    const pending = new Map()
    let nextId = 0
    ws.onmessage = (ev) => { const msg = JSON.parse(ev.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) } }
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
    const send = (method, params = {}) => new Promise((res) => { const id = ++nextId; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })) })
    await send('Page.enable')
    await send('Runtime.enable')
    const evaluate = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); return r.result && r.result.result ? r.result.result.value : undefined }
    await send('Page.navigate', { url: started.url })
    // 就绪判定必须排除「加载中…」占位：board 数据是异步 fetch，占了容器子节点不等于数据已到（假就绪根因）
    let ready = false
    for (let i = 0; i < 80; i++) {
      const state = await evaluate("(function(){var b=document.getElementById('bd-ov-workflow-body');var t=b?b.innerText:'';return {has:!!b&&b.children.length>0, loading:/加载中|正在加载/.test(t)}})()")
      if (state && state.has && !state.loading) { ready = true; break }
      await sleep(250)
    }
    const obs = await evaluate(PROBE)
    return { obs, url: started.url, close: async () => { try { await fetch('http://127.0.0.1:' + port + '/json/close/' + tab.id) } catch (e) {} } }
  } finally {
    try { ws && ws.close() } catch (e) {}
    proc.kill('SIGKILL')
    try { started.server.close() } catch (e) {}
  }
}

const TEAM_NO_WF = ['# 团队目标', '', '## 团队目标', '写一部小说', '', '## 简介', '小说团', '', '## 规划', '三卷', ''].join('\n')
// 工作流必须按 parseWorkflow 的列格式（name|owner|output|status），状态词用「完成/进行中/按需/其他=待开始」
// TEAM.md 的流程小节名必须是「协作流程/流程」（lib/team-init.js:42 pick('协作流程','流程')），写成「工作流」会落回合成路径
const TEAM_WITH_WF = ['# 团队目标', '', '## 团队目标', '写一部小说', '', '## 协作流程', '| 大纲 | 我 | 提纲 | 完成 |', '| 初稿 | 我 | 正文 | 进行中 |', '| 终稿 | 我 | 定稿 | 待开始 |', ''].join('\n')

after(() => {
  // Chrome 杀进程后仍会写 profile 文件，删目录可能撞 ENOTEMPTY（全链并发下更容易）——重试+兜底不把清理竞态记成判据红
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }) } catch (error) { console.error('P6R 清理兜底（非判据）: ' + dir + ' -> ' + String(error && error.code || error)) }
  }
})

test('P6R-1 渲染层（示例态）：无工作流 ⇒ 区文本无百分比、进度位显「未采集」、progress 无 value', { timeout: 240_000 }, async (t) => {
  if (!chrome) return t.skip('环境缺 Chrome（SKIP，非通过）')
  const { obs, close } = await renderScenario({ teamMd: TEAM_NO_WF, treeRoot: ROOT })
  await close()
  assert.equal(obs.ready, true, 'workflow 容器必须渲染出内容（否则断言无对象）')
  assert.match(obs.text, /示例|未采集/, '示例态必须显式标注示例或未采集；实际=' + obs.text)
  assert.doesNotMatch(obs.text, /%/, '示例态渲染文本不得出现百分比符号；实际=' + obs.text)
  assert.doesNotMatch(obs.text, /null/i, '示例态渲染文本不得出现 null；实际=' + obs.text)
  // P6 机检口径（E1.5）：进度位不得是裸「未采集」，必须是 BD2Gap 机检节点（「未采集 · D5：原因 · 补法」），所以断言「含未采集」而非「等于未采集」
  assert.match(obs.progressText, /未采集/, '进度数字位必须是未采集（机检节点形态）；实际=' + obs.progressText)
  assert.match(obs.progressText, /D5：/, '进度位必须带 D 编号（禁裸未采集，E1.5 口径）；实际=' + obs.progressText)
  assert.equal(obs.hasValueAttr, false, '示例态 progress 不得带 value 属性（不定态）；实际=' + obs.barHtml)
})

test('P6R-2 渲染层（真实态）：有工作流 ⇒ 仍必须渲染真实 pct% 且 progress 带 value', { timeout: 240_000 }, async (t) => {
  if (!chrome) return t.skip('环境缺 Chrome（SKIP，非通过）')
  const { obs, close } = await renderScenario({ teamMd: TEAM_WITH_WF, treeRoot: ROOT })
  await close()
  assert.equal(obs.ready, true, 'workflow 容器必须渲染出内容')
  assert.match(obs.text, /\d+%/, '真实工作流必须渲染百分比；实际=' + obs.text)
  assert.equal(obs.hasValueAttr, true, '真实态 progress 必须带 value 属性')
})

test('P6R-3 反向：synthetic 改回 value=pct + pct% ⇒ 渲染后 DOM 真出现 null%，原断言必红', { timeout: 300_000 }, async (t) => {
  if (reverseMode === '') return t.skip('未设置 DSH_P6_RENDER_REVERSE（正向跑不带反向）')
  if (!chrome) return t.skip('环境缺 Chrome（SKIP，非通过）')
  const base = process.env.DSH_TEST_TMP_EXT || '/media/xiaoqi/数据/tmp-work'
  assertExternalDiskMounted(base)
  const dir = mkdtempSync(join(base, 'p6render-rev-'))
  tmpDirs.push(dir)
  cpSync(ROOT, dir, { recursive: true, dereference: true, filter: (src) => !/[/\\](node_modules|\.git)([/\\]|$)/.test(src) })
  const p = join(dir, 'web/vendor/board2-core.js')
  const srcLines = readFileSync(p, 'utf8').split('\n')
  const idx = srcLines.findIndex((ln) => ln.indexOf('SYNTHETIC_NO_PCT') >= 0)
  assert.notEqual(idx, -1, '反向锚 SYNTHETIC_NO_PCT 必须存在')
  const q = String.fromCharCode(39)
  srcLines[idx] = '      ? ' + q + '<span class="bd-wf-progress"><progress class="bd-wf-progress-bar" value="' + q + ' + pct + ' + q + '" max="100" aria-label="工作流进度 ' + q + ' + pct + ' + q + '%"></progress><b class="num">' + q + ' + pct + ' + q + '%</b></span>' + q + '  // SYNTHETIC_NO_PCT'
  writeFileSync(p, srcLines.join('\n'))
  const { obs, close } = await renderScenario({ teamMd: TEAM_NO_WF, treeRoot: dir })
  await close()
  console.log('反向渲染文本=' + obs.text)
  console.log('反向 progress=' + obs.barHtml)
  assert.match(obs.text, /%|null/i, '反向：渲染后必须真出现百分比/null（否则反向不成立）；实际=' + obs.text)
  assert.throws(() => assert.doesNotMatch(obs.text, /%/, '示例态不得出现百分比'), /不得出现百分比/, '反向：原渲染层断言必须真抛错（咬得住 DOM）')
})
