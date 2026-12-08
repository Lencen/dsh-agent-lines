/**
 * w16（0.15.2 C14d 稳定性修复，2026-12-08）：registry 直连探测 + 判定三态 + 三条反向。
 *
 * 背景：npm CLI 单次 `view` 实测 78–79s（curl 同 URL 1.3s），8s 预算必超时 ⇒ 同一树同一命令时红时绿。
 * 修法：直连 registry HTTP(S)（8s + 1 次重试），判定抽成纯函数 decideRegistryTruth。
 *
 * 正向：node --test test/w16-registry-probe.test.js
 *   G-C14d-1 正常桩可达且解析出版本（has 真值）；
 *   G-C14d-2 判定表四态（ok / mismatch / na / pending）逐格；
 *   G-C14d-3 预算实证：sleeping 桩下 8s+1 重试总耗时 < 8s，且 attempts=2。
 * 反向：DSH_C14D_REVERSE=1|2|3 node --test test/w16-registry-probe.test.js
 *   1 = 超时当可达（reachable 分支被删）⇒ G-C14d-2 的 na 断言必红；
 *   2 = 版本缺失当有（has 硬写 true）⇒ G-C14d-2 的 mismatch 断言必红；
 *   3 = 改回 npm CLI ⇒ G-C14d-3 预算断言必红（CLI 拖过预算）。
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { probeRegistry, decideRegistryTruth } from '../lib/registry-probe.mjs'

const reverseMode = process.env.DSH_C14D_REVERSE || ''
const tmpDirs = []
const LOCAL_TMP = process.env.DSH_TEST_TMP_LOCAL || '/home/xiaoqi/.cache/dsh-test-tmp'
function newLocalDir(prefix) { mkdirSync(LOCAL_TMP, { recursive: true }); const d = mkdtempSync(join(LOCAL_TMP, prefix)); tmpDirs.push(d); return d }
after(() => { for (const d of tmpDirs) { try { rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch {} } })

async function loadProbeModule(source) {
  const href = 'data:text/javascript;base64,' + Buffer.from(source, 'utf8').toString('base64')
  return import(href)
}
const PROBE_SRC = () => readFileSync(new URL('../lib/registry-probe.mjs', import.meta.url), 'utf8')

function startStub(handler) {
  return new Promise((resolvePromise) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => resolvePromise({ server, base: 'http://127.0.0.1:' + server.address().port, close: () => new Promise((r) => server.close(r)) }))
  })
}
const packument = (versions, latest) => JSON.stringify({ name: 'dsh-agent-lines', 'dist-tags': { latest }, versions: Object.fromEntries(versions.map((v) => [v, { version: v }])) })

function mutateForReverse(source) {
  let s = source
  if (reverseMode === '1') {
    const anchor = '  if (!probe || probe.reachable !== true) {'
    assert.equal(s.split(anchor).length - 1, 1, 'R-C14d-① 反向锚必须唯一命中')
    s = s.replace(anchor, '  if (false) {  // R-C14d-①：超时也当可达（na 被抹掉）')
  }
  if (reverseMode === '2') {
    const anchor = '  const has = probe.has === true || (latest !== null && latest === ver)'
    assert.equal(s.split(anchor).length - 1, 1, 'R-C14d-② 反向锚必须唯一命中')
    s = s.replace(anchor, '  const has = true  // R-C14d-②：版本缺失也当有')
  }
  return s
}

test('G-C14d-1 直连：正常桩可达、解析版本、has 真值（含/不含 pkgVersion 两态）', { timeout: 60_000 }, async () => {
  const stub = await startStub((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(packument(['0.14.4', '0.15.1'], '0.15.1')) })
  try {
    const hit = await probeRegistry({ base: stub.base, pkgName: 'dsh-agent-lines', pkgVersion: '0.15.1', timeoutMs: 5000, retries: 0 })
    assert.equal(hit.reachable, true, 'G-C14d-1：桩可达')
    assert.equal(hit.has, true, 'G-C14d-1：versions 含 0.15.1 ⇒ has=true')
    assert.equal(hit.latest, '0.15.1', 'G-C14d-1：latest 解析正确')
    assert.ok(Number(hit.elapsedMs) < 5000, 'G-C14d-1：本地桩应远低于预算；实际=' + hit.elapsedMs + 'ms')
    const miss = await probeRegistry({ base: stub.base, pkgName: 'dsh-agent-lines', pkgVersion: '0.15.2', timeoutMs: 5000, retries: 0 })
    assert.equal(miss.has, false, 'G-C14d-1：versions 不含 0.15.2 ⇒ has=false')
  } finally { await stub.close() }
})

test('G-C14d-2 判定表四态：ok / mismatch / na（未检不装绿）/ pending 逐格（反向 1/2 在此必红）', { timeout: 60_000 }, async () => {
  const mod = reverseMode === '1' || reverseMode === '2' ? await loadProbeModule(mutateForReverse(PROBE_SRC())) : { decideRegistryTruth }
  const dec = mod.decideRegistryTruth
  assert.equal(dec({ pkgVersion: '0.15.2', pendingWord: false, probe: { reachable: true, status: 200, latest: '0.15.2', has: true } }).result, 'ok', 'G-C14d-2：含版本 ⇒ ok')
  const miss = dec({ pkgVersion: '0.15.2', pendingWord: false, probe: { reachable: true, status: 200, latest: '0.15.1', has: false } })
  assert.equal(miss.result, 'mismatch', 'G-C14d-2：不含版本 ⇒ mismatch；实际=' + JSON.stringify(miss))
  assert.match(String(miss.reason), /registry versions 无此版本/, 'G-C14d-2：mismatch 必须点名 versions 无此版本')
  const na = dec({ pkgVersion: '0.15.2', pendingWord: false, probe: { reachable: false, status: null, latest: null, has: false, elapsedMs: 16222, attempts: 2, error: 'timeout:8000ms' } })
  assert.equal(na.result, 'na', 'G-C14d-2：不可达 ⇒ na（未检不装绿）；实际=' + JSON.stringify(na))
  assert.match(String(na.reason), /缺对象:npm registry 可达性/, 'G-C14d-2：na 必须写缺哪个对象')
  assert.equal(dec({ pkgVersion: '0.15.2', pendingWord: true, headNote: '2026-12-07，待发布', probe: { reachable: true, status: 200, latest: '0.15.2', has: true } }).result, 'mismatch', 'G-C14d-2：待发布但 registry 已有 ⇒ mismatch')
  assert.equal(dec({ pkgVersion: '0.15.2', pendingWord: true, headNote: '待发布', probe: { reachable: true, status: 200, latest: '0.15.1', has: false } }).result, 'pending', 'G-C14d-2：待发布且未见 ⇒ pending')
  assert.equal(dec({ pkgVersion: '0.15.2', pendingWord: false, probe: { reachable: true, status: 404, latest: null, has: false } }).result, 'mismatch', 'G-C14d-2：404 ⇒ mismatch（包不存在）')
})

test('G-C14d-3 预算实证：sleeping 桩下 800ms+2 重试 ⇒ attempts=3 且总耗时 < 8s（反向 3 用 CLI 必超；0.15.4 起生产预算 12000/2）', { timeout: 120_000 }, async () => {
  const stub = await startStub((req, res) => { setTimeout(() => { try { res.writeHead(200); res.end('{}') } catch {} }, 30_000) })
  try {
    const t0 = Date.now()
    let r
    if (reverseMode === '3') {
      const { spawnSync } = await import('node:child_process')
      const cli = spawnSync('npm', ['view', 'dsh-agent-lines', 'version', '--json', '--registry', stub.base], { encoding: 'utf8', timeout: 8000 })
      r = { reachable: false, attempts: 1, elapsedMs: Date.now() - t0, error: String((cli.error && cli.error.code) || 'cli') }
    } else {
      r = await probeRegistry({ base: stub.base, pkgName: 'dsh-agent-lines', pkgVersion: '0.15.1', timeoutMs: 800, retries: 2 })
    }
    const elapsed = Date.now() - t0
    assert.equal(r.reachable, false, 'G-C14d-3：sleeping 桩 ⇒ 不可达（→ UNVERIFIED）')
    assert.equal(r.attempts, 3, 'G-C14d-3：0.15.4 起重试 2 次（attempts=3）；实际=' + r.attempts)
    assert.ok(elapsed < 8000, 'G-C14d-3：两次 800ms 超时 + 退避应 < 8s（预算可控）；实际=' + elapsed + 'ms')
    console.log('G-C14d-3 实测：attempts=' + r.attempts + ' elapsed=' + elapsed + 'ms error=' + String(r.error))
  } finally { await stub.close() }
})

test('G-C14d-4 慢桩 ~9.5s：12s 预算内应成功（0.15.4 放宽前 8s 会失败）', { timeout: 120_000 }, async () => {
  const stub = await startStub((req, res) => { setTimeout(() => { try { res.writeHead(200, { 'content-type': 'application/json' }); res.end(packument(['0.15.1'], '0.15.1')) } catch {} }, 9500) })
  try {
    const budget = process.env.DSH_C14D_SLOW_REVERSE === '1' ? 8000 : 12000  // 反向：把预算改回 8s
    const t0 = Date.now()
    const r = await probeRegistry({ base: stub.base, pkgName: 'dsh-agent-lines', pkgVersion: '0.15.1', timeoutMs: budget, retries: 2 })
    const elapsed = Date.now() - t0
    assert.equal(r.reachable, true, 'G-C14d-4：9.5s 慢桩在预算内必须成功（反向 8s 时本断言必红）；实际=' + JSON.stringify({ reachable: r.reachable, elapsed, attempts: r.attempts, error: r.error }))
    assert.equal(r.has, true, 'G-C14d-4：必须解析出目标版本')
    assert.ok(elapsed >= 9000, 'G-C14d-4：本用例语料确实是慢桩（≥9s）；实际=' + elapsed + 'ms')
    console.log('G-C14d-4 实测：attempts=' + r.attempts + ' elapsed=' + elapsed + 'ms budget=' + budget)
  } finally { await stub.close() }
})
