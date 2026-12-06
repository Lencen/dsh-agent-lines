/* board2-gap.js — 0.14.3 空态可解释
 * 实现依据：CRITERIA-0.14.3.md v1.5（冻结 2026-11-25T02:36:00，19 条）
 * 唯一事实源：criteria/empty-state-reasons.json（6 词 + D1–D11 映射，md5 9d69e98530a106d3e8a9efe5aa485a3b）
 *
 * 白名单词固定 6 个，不得扩充：
 *   本线无此类数据 | 快照过期 | 快照缺失 | 官方未提供 | 契约未实现 | 该字段未接入
 * D 编号 -> 白名单词映射以 empty-state-reasons.json 为准（D5=快照过期「有快照但旧」，D7=快照缺失「根本没有」）。
 *
 * 三档（E1.3）：
 *   A 档（D1/D3/D5/D8）：{项目名}未采集 · Dn：{原因} · {补法}   三段全可见 -> E7.1 免控件
 *   B 档（D2/D4/D7）   ：{项目名}未采集 · Dn：{原因}            ③ 省略
 *   C 档（同页同因第 2 处起）：button「未采集 · Dn」+ 可见 [data-gap-detail]（触屏点按展开）
 *   D 档（读取失败）：不属本模块，走 .bd-error-banner（E5）
 *
 * 静态模板写法：<span data-gap="D2" data-gap-label="agent id"></span>，加载时由 fill() 就地替换。
 */
(function () {
  'use strict'
  // 与 criteria/empty-state-reasons.json 的 whitelist 逐项一致（门禁会对账，别只改这里）
  // 词表不在代码里定稿：启动后从 /vendor/empty-state-reasons.json（= 仓内 criteria/，owner=QA）读取并覆盖；
  // 这里只放一份「文件读不到时的只读兜底」，gate 的 E1.1c 会比对页面实际生效词表与文件是否一致
  var REASONS = ['本线无此类数据', '快照过期', '快照缺失', '官方未提供', '契约未实现', '该字段未接入']
  var REASONS_FILE_STATE = 'pending'
  var GAPS = {
    D1: { kind: '未接入', reason: '契约未实现', grade: 'A', fix: 'work-items 契约落地后本区显示真实任务' },
    D2: { kind: '未采集', reason: '官方未提供', grade: 'B', fix: '官方 members[] 给出 line 归属后显示实例数' },
    D3: { kind: '未采集', reason: '官方未提供', grade: 'A', fix: 'DSH 出成员级 token 投影后显示真实值' },
    D4: { kind: '未采集', reason: '官方未提供', grade: 'B', fix: '事件流补齐时长与并行语义后显示真实值' },
    D5: { kind: '未采集', reason: '快照过期', grade: 'A', fix: '官方 tasks 快照刷新后显示 L3 计数' },
    D6: { kind: '未采集', reason: '官方未提供', grade: 'B', fix: '任务终态字段落地后显示完成与取消' },
    D7: { kind: '未采集', reason: '快照缺失', grade: 'B', fix: '104 快照 fixture 补齐后显示对照' },
    D8: { kind: '未采集', reason: '该字段未接入', grade: 'A', fix: '字段接入后本区显示精确值' },
    D9: { kind: '未采集', reason: '本线无此类数据', grade: 'B', fix: 'legacy 板仅供人工参照，不在本视图' },
    D10: { kind: '未采集', reason: '契约未实现', grade: 'B', fix: '判据编号中心登记后显示唯一编号' },
    D11: { kind: '未接入', reason: '契约未实现', grade: 'A', fix: '平台补审批 API 后列出审批人/时刻/结论' }
  }
  var seq = 0
  function esc (v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    })
  }
  function spec (id) {
    var g = GAPS[id]
    if (!g) throw new Error('BD2Gap: 未登记的缺口编号 ' + id)
    return g
  }
  function attrs (id, g, extra) {
    return ' class="bd-unavailable' + (extra && extra.cls ? ' ' + extra.cls : '') + '"' +
      ' data-unavailable="' + id + '" data-reason="' + esc(g.reason) + '"'
  }
  /** A 档：三段全可见（①项目名 ②Dn：原因 ③补法） */
  function a (id, label, fix) {
    var g = spec(id)
    var text = label + g.kind + ' · ' + id + '：' + g.reason + ' · ' + (fix || g.fix)
    return '<span' + attrs(id, g) + '>' + esc(text) + '</span>'
  }
  /** B 档：两段（③ 省略） */
  function b (id, label) {
    var g = spec(id)
    var text = label + g.kind + ' · ' + id + '：' + g.reason
    return '<span' + attrs(id, g) + '>' + esc(text) + '</span>'
  }
  /** C 档：行内短形 button（可见 ≤8 字）+ 可见详情节点 */
  function c (id, label, fix) {
    var g = spec(id)
    seq += 1
    var did = 'gap-' + id + '-' + seq
    var short = g.kind + ' · ' + id
    var full = label + g.kind + ' · ' + id + '：' + g.reason + ' · ' + (fix || g.fix)
    // E7.4：详情行 <=48 字。超长时退为两段（③ 省略），不用 CSS 截断（禁 ellipsis/clamp）
    if (Array.from(full).length > 48) full = label + g.kind + ' · ' + id + '：' + g.reason
    return '<button type="button"' + attrs(id, g) + ' aria-expanded="false" aria-controls="' + did + '"' +
      ' aria-describedby="' + did + '" title="' + esc(g.reason) + '">' + esc(short) + '</button>' +
      '<span class="bd-gap-detail" id="' + did + '" data-gap-detail hidden>' + esc(full) + '</span>'
  }
  var seen = {}
  /** 自动按档位：opts.short=true 强制 C 档；同页同因第 2 处起自动降为 C 档（E1.3/E7.2）；否则 A/B 档内联 */
  function auto (id, label, opts) {
    var g = spec(id)
    var o = opts || {}
    var hit = (seen[id] = (seen[id] || 0) + 1)
    if (o.short === true || (o.short !== false && hit >= 2)) return c(id, label, o.fix)
    return g.grade === 'A' ? a(id, label, o.fix) : b(id, label)
  }
  function reason (id) { return spec(id).reason }
  function kind (id) { return spec(id).kind }
  function grade (id) { return spec(id).grade }
  /**
   * 把模板里的 <span data-gap="D2" data-gap-label="agent id"> 就地替换成上面三种形态之一。
   * 属性：data-gap 必填；data-gap-label 项目名；data-gap-short="1" 走 C 档；data-gap-fix 覆盖 ③。
   */
  function fill (root) {
    var host = root || document
    if (!host.querySelectorAll) return 0
    var nodes = Array.prototype.slice.call(host.querySelectorAll('[data-gap]'))
    var n = 0
    nodes.forEach(function (el) {
      var id = el.getAttribute('data-gap')
      var label = el.getAttribute('data-gap-label') || ''
      var short = el.getAttribute('data-gap-short') === '1'
      var fix = el.getAttribute('data-gap-fix') || undefined
      el.outerHTML = auto(id, label, { short: short, fix: fix })
      n += 1
    })
    if (LIVE_FAILED) applyLiveFailure()
    return n
  }
  function attach (root) {
    var host = root || document
    if (host.__bdGapBound) return
    host.__bdGapBound = true
    host.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('button.bd-unavailable[aria-expanded]') : null
      if (!btn) return
      e.preventDefault()
      var cid = btn.getAttribute('aria-controls')
      var node = cid ? document.getElementById(cid) : null
      var open = btn.getAttribute('aria-expanded') === 'true'
      btn.setAttribute('aria-expanded', String(!open))
      if (node) { if (open) node.setAttribute('hidden', ''); else node.removeAttribute('hidden') }
    })
  }
  // ---- P2（E3）：页内 banner「本页 N 块中 M 块未采集」 ----
  // 分母 N = criteria/empty-state-blocks.json 该页块数（由 /vendor/empty-state-blocks.json 提供，不在页面写死）；
  // 分子 M = source=absent 且该块 DOM 区域实际含 .bd-unavailable 的块数（单位=块，禁用节点数）。
  // 块 id -> 归因选择器（块清单 owner=QA；页面无 data-block 锚点，故用「该块独占区域」选择器，
  // 一个选择器只对应一个块，避免一个区域给多个块重复记账）
  var BLOCK_MAP = {
    overview: {
      'ov-goal': '#bd-ov-goal', 'ov-plan': '#bd-ov-plan', 'ov-workflow': '#bd-ov-workflow', 'ov-l15': '#bd-ov-l15',
      'ov-lines-count': '#bd-ov-runtime', 'ov-kpi-agents': '[data-kpi="agents"]', 'ov-cost': '#bd-ov-cost-body', 'ov-version': '#bd-version'
    },
    tasks: {
      'tasks-kpi': '.bd-tasks-kpi', 'tasks-wi-select': '.bd-tasks-filter', 'tasks-list': '.bd-tasks-list',
      'tasks-history': '.bd-tasks-history', 'tasks-recent': '.bd-tasks-recent', 'tasks-count': '.bd-tasks-summary', 'tasks-banner': '#bd-view-tasks'
    },
    workitem: {
      'wi-head': '#bd-wi-sec-header', 'wi-metrics': '#bd-wi-sec-metrics', 'wi-gantt': '#bd-wi-sec-gantt',
      'wi-table': '#bd-wi-sec-board', 'wi-evidence': '#bd-wi-sec-evidence',
      // 列级块（状态/优先级/审批）与行级表同属明细区：按 Lead 裁定 C 例外，共用表格区域归因一次
      'wi-status': '#bd-wi-sec-board', 'wi-priority': '#bd-wi-sec-board', 'wi-approval': '#bd-wi-sec-board'
    },
    member: {
      'member-head': '.bd-member-head', 'member-charter': '.bd-member-charter', 'member-worktime': '.bd-member-cards',
      'member-completion': '.bd-member-cards', 'member-handoff': '.bd-member-head', 'member-avatar': '.bd-member-head',
      'member-tasks': '.bd-member-cards', 'member-tokens': '.bd-member-cards'
    }
  }
  var blocksDoc = null
  var bannerState = { total: 0, count: 0, ids: [], absent: 0 }
  function blocksPage () {
    // 以 DOM 特征判定页面：导航过程中 location 可能还是 about:blank，只靠 pathname 会串页
    if (document.getElementById('bd-wi-page')) return 'workitem'
    if (document.getElementById('bd-member-page')) return 'member'
    if (document.getElementById('bd-ov-goal')) {
      var v = document.querySelector('.bd-view[data-view="tasks"]')
      var ov = document.getElementById('bd-view-overview')
      if (v && ov && v.hasAttribute('hidden') === false && ov.hasAttribute('hidden')) return 'tasks'
      return 'overview'
    }
    return 'tasks'
  }
  function computeBanner () {
    var page = blocksPage()
    var list = blocksDoc && blocksDoc[page]
    var slot = document.querySelector('[data-gap-banner]')
    if (!list || !slot) return bannerState
    var map = BLOCK_MAP[page] || {}
    var absent = list.filter(function (b) { return b.source === 'absent' })
    // 归因口径：该块选择器命中元素自身或其后代含 .bd-unavailable 即算「已归因」
    // 归因口径（Lead 2026-11-25T04:05 第 ⑤ 条）：按「最近的 data-block 祖先」归因，只数可见节点。
    // 嵌套块（如 member-head 内含 member-avatar）因此不会双重计数：节点只归属最近的那个块。
    var NOT_COUNTED = { D1: 1, D11: 1 }
    var attributed = {}
    Array.prototype.slice.call(document.querySelectorAll('.bd-unavailable')).forEach(function (n) {
      var code = n.getAttribute('data-unavailable')
      if (!code || NOT_COUNTED[code]) return
      if (!n.getClientRects().length) return
      var st = window.getComputedStyle(n)
      if (st.display === 'none' || st.visibility === 'hidden') return
      var host = n.parentElement
      while (host && !(host.hasAttribute && host.hasAttribute('data-block'))) host = host.parentElement
      if (!host) return
      attributed[host.getAttribute('data-block')] = true
    })
    var un = absent.filter(function (b) { return attributed[b.id] === true })
    var missing = absent.filter(function (b) { return un.indexOf(b) < 0 }).map(function (b) { return b.id })
    bannerState = { total: list.length, count: un.length, ids: un.map(function (b) { return b.id }), absent: absent.length, missing: missing }
    var d = un.map(function (b) { return b.id }).join('/')
    slot.setAttribute('data-unavailable-count', String(un.length))
    slot.setAttribute('data-unavailable-total', String(list.length))
    slot.setAttribute('data-unavailable-absent', String(absent.length))
    slot.setAttribute('data-unavailable-missing', missing.join(','))
    // 阈值决策（SPEC :130，Lead 03:42）：M>=3 或 M/N>=50% 才显示；M=0 或 N=0 一律不显示（N=0 由判据记黄）
    var N = list.length
    var M = un.length
    // P6（B1 2026-12-06）：分母为 0 的比率不存在（null），渲染面出「未采集」（P1 words.emptySet 同源），不许 0.00 装数。
    var ratio = N > 0 ? M / N : null
    var thr3 = M >= 3
    var thr50 = N > 0 && ratio !== null && ratio >= 0.5
    var show = thr3 || thr50
    slot.setAttribute('data-gap-ratio', ratio === null ? '未采集' : ratio.toFixed(2))  // P6：空表比率未采集，同 P1 词表
    // 属性名与 QA 取证器对齐（hit3/hit50），threshold3/50 保留为别名，避免两方各读一套
    slot.setAttribute('data-gap-threshold3', String(thr3))
    slot.setAttribute('data-gap-threshold50', String(thr50))
    slot.setAttribute('data-gap-hit3', String(thr3))
    slot.setAttribute('data-gap-hit50', String(thr50))
    slot.setAttribute('data-gap-show', String(show))
    slot.hidden = !show
    // 就绪标记：门禁据此区分「渲染完成但确实 0 缺口」与「等待超时还没渲染」
    if (document.body) document.body.setAttribute('data-gap-ready', '1')
    slot.innerHTML = '本页 ' + list.length + ' 块中 ' + un.length + ' 块未采集' + (d ? '（' + d + '）' : '') +
      ' · <button type="button" class="bd-gap-banner-more" aria-expanded="false" aria-controls="bd-gap-banner-detail">展开详情</button>' +
      '<span class="bd-gap-detail" id="bd-gap-banner-detail" hidden>' + REASONS.join(' / ') + '</span>'
    return bannerState
  }
  // 从事实源重载词表与 D 映射（mapping.reason / mapping.suffix 覆盖内置 GAPS）
  function loadReasons () {
    fetch('/vendor/empty-state-reasons.json', { cache: 'no-store' }).then(function (r) {
      return r.ok ? r.json() : null
    }).then(function (j) {
      if (!j) { REASONS_FILE_STATE = 'unavailable'; return }
      if (Array.isArray(j.whitelist) && j.whitelist.length) REASONS = j.whitelist.slice()
      if (j.mapping) {
        Object.keys(j.mapping).forEach(function (id) {
          if (!GAPS[id]) return
          var m = j.mapping[id] || {}
          if (m.reason) GAPS[id].reason = m.reason
          if (m.suffix) GAPS[id].kind = m.suffix
        })
      }
      REASONS_FILE_STATE = 'loaded'
    }).catch(function () { REASONS_FILE_STATE = 'unavailable' })
  }

  // 判据 E5.1/E5.2：/api/live 读取失败时必须有可见 .bd-error-banner，且含可读原因（≥6 码点）。
  // 四页共用本模块，故在此统一兜底注入（页面各自的失败分支保留，互不冲突）
  // 读取失败态（Lead 04:51 ①）：/api/live 读不到时，依赖 live 的块不得再显示「未采集 · D#」，
  // 改为「读取失败 · 未重试」；D1/D11（契约未实现，显示「未接入」）不属于读取失败，保持原样。
  var LIVE_FAILED = false
  var LIVE_EXEMPT = { D1: 1, D11: 1 }
  function applyLiveFailure () {
    if (!document.body) return 0
    document.body.setAttribute('data-live-failed', '1')
    var hit = 0
    Array.prototype.slice.call(document.querySelectorAll('.bd-unavailable')).forEach(function (n) {
      var code = n.getAttribute('data-unavailable') || ''
      if (LIVE_EXEMPT[code]) return
      var s = document.createElement('span')
      s.className = 'bd-error bd-live-failed'
      s.setAttribute('data-live-failed-node', code)
      s.textContent = '读取失败 · 未重试'
      var p = n.parentNode
      if (!p) return
      p.replaceChild(s, n)
      var host = p
      while (host && !(host.hasAttribute && host.hasAttribute('data-block'))) host = host.parentElement
      if (host) host.setAttribute('data-live-error', '1')
      hit += 1
    })
    return hit
  }
  var LIVE_ERR_ID = 'bd-live-error'
  function ensureLiveError (msg) {
    LIVE_FAILED = true
    var el = document.getElementById(LIVE_ERR_ID)
    if (!el) {
      el = document.createElement('p')
      el.id = LIVE_ERR_ID
      el.className = 'bd-error-banner'
      el.setAttribute('role', 'alert')
      var anchor = document.querySelector('[data-gap-banner]') || document.querySelector('main') || document.body
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(el, anchor)
      else if (document.body) document.body.insertBefore(el, document.body.firstChild)
    }
    el.textContent = msg
    applyLiveFailure()
  }
  function probeLive () {
    fetch('/api/live', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('live ' + r.status)
      return r.json()
    }).then(function (j) {
      if (!j || j.available === false) ensureLiveError('读取失败：/api/live 不可用（读取不到不等于没有数据）')
    }).catch(function (e) {
      ensureLiveError('读取失败：/api/live 读取失败（' + (e && e.message ? e.message : 'unknown') + '；读取不到不等于没有数据）')
    })
  }

  function loadBlocks () {
    if (blocksDoc) { computeBanner(); return }
    fetch('/vendor/empty-state-blocks.json', { cache: 'no-store' }).then(function (r) {
      return r.ok ? r.json() : null
    }).then(function (j) { blocksDoc = j; computeBanner() }).catch(function () {})
  }
  function boot () {
    attach(); fill()
    var slot = document.querySelector('[data-gap-banner]')
    if (slot) {
      loadBlocks(); loadReasons(); probeLive()
      setInterval(function () { loadBlocks(); loadReasons(); computeBanner() }, 400)
    }
    // 后渲染的占位（页面 JS 二次渲染会把 data-gap 节点冲掉）持续补渲染，避免归因丢失
    setInterval(function () { fill() }, 400)
    if (true) {
      document.addEventListener('click', function () { setTimeout(function () { loadBlocks(); computeBanner() }, 60) }, true)
    }
  }
  window.BD2Gap = {
    html: auto, a: a, b: b, c: c, auto: auto, fill: fill,
    reason: reason, kind: kind, grade: grade, attach: attach, boot: boot,
    blocks: computeBanner, bannerState: function () { return bannerState },
    REASONS: REASONS, GAPS: GAPS,
    reasonsFileState: function () { return REASONS_FILE_STATE },
    loadReasons: loadReasons
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
  else boot()
})()
