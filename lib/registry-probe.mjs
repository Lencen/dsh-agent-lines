/**
 * registry-probe.mjs — npm registry 直连探测（0.15.2 C14d 稳定性修复，2026-12-08）。
 *
 * 为什么不用 npm CLI：实测 `npm view dsh-agent-lines` 单次 78–79s（curl 同 URL 1.3s）——CLI 自身
 * 冷启动/配置/网络栈开销把 8s 预算吃穿，导致「同一树、同一命令」的发布闸在好网/坏网下时红时绿。
 * 本模块直连 registry HTTP(S) 拉 packument 的最小字段，预算可控、可重试、可在本地桩上复跑。
 *
 * 契约：probeRegistry({ base, pkgName, timeoutMs, retries })
 *   -> { reachable: boolean, status: number|null, latest: string|null, versions: string[], error: string|null, elapsedMs: number, attempts: number }
 * 三态口径（由调用方落成 PASS/FAIL/UNVERIFIED）：
 *   可达且可解析 ⇒ reached（真值）；HTTP 404 ⇒ not-found（包不存在）；超时/网络错/不可解析 ⇒ unreachable（未检）。
 * 反向（判据侧）：DSH_REGISTRY_PROBE_REVERSE=1 ⇒ 退回 npm CLI 路径（复现不可复现的旧形态，供 R-C14d-③）。
 */
import { spawnSync } from 'node:child_process'
import http from 'node:http'
import https from 'node:https'

function getOnce({ base, pkgName, timeoutMs }) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => { if (!settled) { settled = true; resolve(value) } }
    let url
    try { url = new URL(String(base).replace(/\/$/, '') + '/' + encodeURIComponent(String(pkgName).replace(/\//g, '%2f'))) } catch (error) { finish({ ok: false, status: null, error: 'bad-url: ' + String(error && error.message || error) }); return }
    const lib = url.protocol === 'http:' ? http : https
    const req = lib.request(url, { method: 'GET', headers: { accept: 'application/json' }, timeout: timeoutMs }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        finish({ ok: true, status: res.statusCode, body })
      })
    })
    req.on('timeout', () => { req.destroy(new Error('timeout:' + timeoutMs + 'ms')) })
    req.on('error', (error) => finish({ ok: false, status: null, error: String(error && error.code || error && error.message || error) }))
    req.end()
  })
}

function parsePackument(body, pkgVersion) {
  const data = JSON.parse(body)
  const latest = (data['dist-tags'] && data['dist-tags'].latest) || null
  const versions = Array.isArray(data.versions) ? data.versions : Object.keys(data.versions || {})
  return { latest, versions, has: versions.includes(pkgVersion) }
}

export async function probeRegistry({ base = 'https://registry.npmjs.org', pkgName, pkgVersion = null, timeoutMs = 12000, retries = 2 } = {}) {
  const startedAt = Date.now()
  // 反向：退回 npm CLI（仅判据侧使用；生产路径必须走直连）
  if (process.env.DSH_REGISTRY_PROBE_REVERSE === '1') {
    const r = spawnSync('npm', ['view', pkgName, 'version', 'dist-tags', 'versions', '--json', '--registry', base], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 })
    const elapsedMs = Date.now() - startedAt
    if (r.status === 0 && r.stdout && r.stdout.trim().startsWith('{')) {
      try {
        const d = JSON.parse(r.stdout)
        const latest = (d['dist-tags'] && d['dist-tags'].latest) || null
        const versions = Array.isArray(d.versions) ? d.versions : Object.keys(d.versions || {})
        return { reachable: true, status: 200, latest, versions, error: null, elapsedMs, attempts: 1, via: 'npm-cli' }
      } catch { return { reachable: false, status: null, latest: null, versions: [], error: 'unparseable', elapsedMs, attempts: 1, via: 'npm-cli' } }
    }
    return { reachable: false, status: null, latest: null, versions: [], error: String((r.error && (r.error.code || r.error.message)) || (r.stderr || '').split('\n')[0] || 'npm-cli-failed'), elapsedMs, attempts: 1, via: 'npm-cli' }
  }
  const attempts = 1 + Math.max(0, Number(retries) || 0)
  let lastError = null
  for (let i = 0; i < attempts; i += 1) {
    const r = await getOnce({ base, pkgName, timeoutMs })
    if (r.ok && r.status === 200) {
      try {
        const parsed = parsePackument(r.body || '', pkgVersion)
        return { reachable: true, status: 200, latest: parsed.latest, versions: parsed.versions, has: parsed.has, error: null, elapsedMs: Date.now() - startedAt, attempts: i + 1, via: 'https' }
      } catch {
        lastError = 'unparseable'  // 不可解析按未检处理，不装绿
      }
    } else if (r.ok && (r.status === 404 || r.status === 410)) {
      return { reachable: true, status: r.status, latest: null, versions: [], has: false, error: 'not-found', elapsedMs: Date.now() - startedAt, attempts: i + 1, via: 'https' }
    } else {
      lastError = r.error || ('http-' + r.status)
    }
    if (i < attempts - 1) await new Promise((res) => setTimeout(res, 300))  // 0.15.4：退避 200→300ms
  }
  return { reachable: false, status: null, latest: null, versions: [], has: false, error: lastError, elapsedMs: Date.now() - startedAt, attempts, via: 'https' }
}
/**【C14d 判定映射】** 把探测结果映射成门禁四态：ok / mismatch / na（未检）/ pending。
 * 单独成函数是为了可单测——门禁只负责调用与落 PASS/FAIL/UNVERIFIED。
 */
export function decideRegistryTruth({ pkgVersion, pendingWord = false, headNote = '', probe }) {
  const ver = String(pkgVersion)
  if (!probe || probe.reachable !== true) {
    if (pendingWord) return { result: 'pending', reason: '待发布期 registry 未取到真值（不装绿也不装红）' }
    return { result: 'na', reason: '缺对象:npm registry 可达性（直连未取得真值——elapsed=' + (probe ? probe.elapsedMs : '?') + 'ms attempts=' + (probe ? probe.attempts : '?') + '，走 P1 四态）' }
  }
  if (probe.status === 404 || probe.status === 410) {
    return { result: 'mismatch', reason: 'npm 无此包: registry 404（声明已发布与事实不符）' }
  }
  const latest = probe.latest === undefined ? null : probe.latest
  const has = probe.has === true || (latest !== null && latest === ver)
  if (pendingWord) {
    if (has) return { result: 'mismatch', reason: '待发布豁免失效：registry latest 已是 ' + ver + '，但 CHANGELOG 仍标「' + String(headNote || '').trim() + '」——文档与事实不符，须改回已发布态' }
    return { result: 'pending', reason: '待发布版本 ' + ver + ' registry latest=' + (latest === null ? '未取到' : latest) }
  }
  if (has) return { result: 'ok', reason: 'registry latest=' + latest + '；声明 ' + ver + ' 在 registry versions——真已发布' }
  return { result: 'mismatch', reason: '声明已发布 ' + ver + '，registry versions 无此版本（latest=' + latest + '）——文档敢说已发布，registry 说没有' }
}
