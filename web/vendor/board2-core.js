/* board2-core.js — 0.13 Board 2.0 前端核心（壳层 + 数据拉取 + 视图渲染入口） */
(function () {
  'use strict'
  var state = { view: 'overview', live: null, version: null, timer: null, loading: false }
  function $(s, r) { return (r || document).querySelector(s) }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)) }
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] }) }
  // 0.14.2：?demo=1 显式示例开关（仅用于原型对齐截图复现）。只读 location.search，不用 storage，每次加载重算。
  function demoOn() { return /[?&]demo=1(?:&|$)/.test(location.search) }
  // 计划文本 → 步骤列表（支持 P1 xx / - a / 1) a / 单段视为 1 步）
  function parsePlan(raw) {
    var text = String(raw == null ? '' : raw).trim()
    if (!text) return []
    var lines = text.split(/\r?\n+/).map(function (l) { return l.trim() }).filter(Boolean)
    if (lines.length === 1) return [{ title: lines[0].slice(0, 40), desc: '' }]
    return lines.map(function (l) {
      var m = l.match(/^(?:[-*]\s*|(?:P|步骤)?\s*\d+[\.\)、:：]\s*)(.*)$/)
      var body = m ? m[1] : l
      var parts = body.split(/[：:]\s*/)
      return { title: (parts[0] || body).slice(0, 40), desc: parts.length > 1 ? parts.slice(1).join('：') : '' }
    })
  }
  function showError(msg) { var el = $('#bd-error'); if (!el) return; el.textContent = msg; el.hidden = false }
  function clearError() { var el = $('#bd-error'); if (el) { el.hidden = true; el.textContent = '' } }
  function setView(name) {
    if (name === 'data' && window.BD2Data) { window.BD2Data.rerender(); setTimeout(function () { window.BD2Data.resize() }, 80) }
    if (name === 'cost' && window.BD2Cost) { window.BD2Cost.rerender(); setTimeout(function () { window.BD2Cost.resize() }, 80) }
    state.view = name
    $$('.bd-tab').forEach(function (b) { b.setAttribute('aria-selected', String(b.getAttribute('data-view') === name)) })
    $$('.bd-view').forEach(function (v) { v.hidden = v.getAttribute('data-view') !== name })
    var crumb = $('#bd-breadcrumb'); if (crumb) crumb.textContent = '团队 / ' + ({ overview: '总览', org: '组织', tasks: '任务', data: '数据', cost: '消耗' }[name] || name)
  }
  function fmtTime(ms) { try { return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false }) } catch (e) { return '--:--' } }
  function renderHeader(data) {
    state.live = data
    // 0.14.2 C4.2：无 generatedAt/snapshotAt 时不得拿当前时钟冒充数据时刻
    var t = $('#bd-data-time'); if (t) t.textContent = data && (data.generatedAt || data.snapshotAt) ? fmtTime(data.generatedAt || data.snapshotAt) : window.BD2Gap.reason('D5') + '（无快照时刻）'
    var team = $('#bd-team-name'); if (team) team.textContent = (data && data.teamName) || '团队'
    var v = $('#bd-version'); if (v) v.textContent = '版本 ' + (state.version || (data && data.version) || window.BD2Gap.reason('D8'))
  }
  // S3-S7 会实现以下渲染；S2 仅渲染壳层占位（保持「未采集/示例」口径）
  var DEFAULT_WF = ['设定', '拆解', '排期', '执行', '审阅', '验收', '交付']
  function degradeAll(reason) {
    // 判据 E5.1/E5.2：读取失败必须有可见 .bd-error-banner 且含可读原因（≥6 码点），不能只把 KPI 写成 D8
    var pageMsg = '读取失败：' + reason + '（/api/live 不可用，读取不到不等于没有数据；空态另按 D 编号标注）'
    var box = document.getElementById('bd-error')
    if (box) { box.hidden = false; box.innerHTML = '<p class="bd-error-banner">' + esc(pageMsg) + '</p>' }
    var map = {}
    Object.keys(map).forEach(function (id) {
      var el = document.getElementById(id)
      if (el) el.innerHTML = '<p class="bd-error-banner">读取失败：' + esc(reason) + '（读取不到不等于没有数据；' + window.BD2Gap.reason('D8') + '仅用于有源无值）</p>'
    })
    ;['bd-org-kpi-roles', 'bd-org-kpi-agents', 'bd-org-kpi-online', 'bd-tasks-kpi-total', 'bd-tasks-kpi-doing', 'bd-tasks-kpi-blocked', 'bd-tasks-kpi-done', 'bd-tasks-kpi-latest'].forEach(function (id) {
      var el = document.getElementById(id); if (el) el.textContent = window.BD2Gap.reason('D8')
    })
    var t = document.getElementById('bd-data-time'); if (t) t.textContent = window.BD2Gap.reason('D5')
    var l15 = document.getElementById('bd-ov-l15-body'); if (l15) l15.innerHTML = l15EmptyHtml(reason)
  }
  function renderWorkflow(data) {
    var body = $('#bd-ov-workflow-body'); if (!body) return
    var g = (data && data.teamGoal) || {}
    var stages = parseWorkflow(g.workflow)
    var synthetic = stages.length === 0
    if (synthetic) stages = DEFAULT_WF.map(function (n, i) { return { name: n, owner: null, output: null, status: 'todo', no: i + 1 } })
    var cur = g.currentStage || (stages.filter(function (s) { return s.status === 'doing' })[0] || {}).name || null
    var doneCount = stages.filter(function (s) { return s.status === 'done' }).length
    // P6：DEFAULT_WF 合成路径的比率不参与计数——synthetic 时 pct=null，进度文本出「未采集（示例）」，示例数字不得冒充真实百分比。
    // P6 追加（B2 2026-12-07）：去掉不可达的「: 0」兜底——!synthetic ⇒ stages.length>0 恒真（synthetic 的唯一条件就是 stages.length===0），
    // 留兜底等于给 P6c「比率 0 兜底必须登记」制造假命中；直接除，分母恒非 0。
    var pct = synthetic ? null : Math.round(doneCount / stages.length * 100)
    // P6 追加（B2 2026-12-07）：示例态绝不渲染百分比——synthetic 分支不输出 pct（progress 无 value 即不定态，文本显式「未采集」），
    // 修前本行无条件拼 value="null" 与「null%」，与 P6「示例数字不得冒充真实百分比」冲突。
    var progressHtml = synthetic
      ? '<span class="bd-wf-progress"><progress class="bd-wf-progress-bar" max="100" aria-label="工作流进度 未采集"></progress><b class="num">' + window.BD2Gap.auto('D5', '进度', {}) + '</b></span>'  // SYNTHETIC_NO_PCT
      : '<span class="bd-wf-progress"><progress class="bd-wf-progress-bar" value="' + pct + '" max="100" aria-label="工作流进度 ' + pct + '%"></progress><b class="num">' + pct + '%</b></span>'
    var head = '<div class="bd-wf-head">' + (synthetic ? '<span class="bd-wf-progress-text">阶段 示例（不计进度）</span>' : '<span class="bd-wf-progress-text">阶段 ' + doneCount + '/' + stages.length + '</span>') +
      '<span class="bd-wf-cur">当前：' + esc(cur || window.BD2Gap.reason('D8')) + '</span>' +
      (synthetic ? '<span class="bd-badge bd-badge-warn">示例 · 待 TEAM.md 工作流</span>' : '') +
      progressHtml +
      '<span class="bd-wf-scrollhint">横滑查看 ' + stages.length + ' 阶段 →</span></div>'
    var strip = stages.map(function (s, i) {
      var isCur = cur && s.name === cur
      var cls = 'bd-wf-stage ' + (s.status === 'done' ? 'bd-wf-done' : isCur ? 'bd-wf-doing' : s.status === 'asis' ? 'bd-wf-asis' : 'bd-wf-todo')
      var badge = s.status === 'done' ? '<span class="bd-badge bd-badge-ok">完成</span>' : isCur ? '<span class="bd-badge bd-badge-info">进行中</span>' : s.status === 'asis' ? '<span class="bd-badge bd-badge-warn">按需</span>' : '<span class="bd-badge bd-badge-muted">待开始</span>'
      var node = '<div class="' + cls + '" role="listitem" tabindex="0" aria-label="阶段 ' + (i + 1) + ' ' + esc(s.name) + '">' +
        (isCur ? '<span class="bd-wf-current-badge">当前</span>' : '') +
        '<span class="bd-wf-no">' + (s.status === 'done' ? '✓' : String(i + 1).padStart(2, '0')) + '</span>' +
        '<b class="bd-wf-name">' + esc(s.name) + '</b>' +
        '<span class="bd-wf-owner">' + (s.owner ? 'owner ' + esc(s.owner) : 'owner ' + window.BD2Gap.reason('D8')) + '</span>' +
        '<span class="bd-wf-output">' + (s.output ? esc(s.output) : '产出' + window.BD2Gap.reason('D8')) + '</span>' + badge + '</div>'
      var connector = i < stages.length - 1 ? '<span class="bd-wf-connector ' + (s.status === 'done' ? 'bd-wf-done' : 'bd-wf-todo') + '" aria-hidden="true">→</span>' : ''
      return node + connector
    }).join('')
    body.innerHTML = head + '<div class="bd-wf-strip" role="list" aria-label="工作流 ' + stages.length + ' 阶段">' + strip + '</div>'
    var sub = $('#bd-ov-workflow-sub'); if (sub) sub.textContent = (synthetic ? '示例 · 待 0.13 契约 · ' : '') + 'teamGoal.workflow · ' + stages.length + ' 阶段'
  }


  // 通用：文本 → 列表项（按行；去掉编号/符号）
  function parseLines(raw) {
    var text = String(raw == null ? '' : raw).trim()
    if (!text) return []
    return text.split(/\r?\n+/).map(function (l) { return l.trim() }).filter(Boolean).map(function (l) {
      return l.replace(/^(?:[-*•]\s*|(?:P|步骤|阶段)?\s*\d+[\.\)、:：]\s*)/, '')
    })
  }
  // 工作流：支持多行（每行 名称 | owner | 产出 | 状态）或单行 "设定→拆解→..." / "设定、拆解、..."
  function splitWorkflowText(raw) {
    var text = String(raw == null ? '' : raw).trim()
    if (!text) return []
    var lines = text.split(new RegExp(String.fromCharCode(13) + '?[' + String.fromCharCode(10) + ']+')).map(function (l) { return l.trim() }).filter(Boolean)
    if (lines.length >= 2) return lines
    var parts = text.split(/\s*(?:→|->|、|;|；)\s*/).map(function (x) { return x.trim() }).filter(Boolean)
    return parts.length >= 2 ? parts : lines
  }
  function parseWorkflow(raw) {
    var lines = splitWorkflowText(raw)
    if (lines.length < 2) return []
    var stages = lines.map(function (l) {
      var cols = l.split('|').map(function (x) { return x.trim() })
      var status = cols[3] || ''
      var st = /完成/.test(status) ? 'done' : /进行中|当前|doing/.test(status) ? 'doing' : /按需/.test(status) ? 'asis' : 'todo'
      return { name: cols[0], owner: cols[1] || null, output: cols[2] || null, status: st }
    })
    return stages
  }
  // ---------- 运行摘要（0.14 S2 / P3-1..P3-6） ----------
  function fmtDateTime(ms) { if (!ms) return window.BD2Gap.reason('D8'); try { return new Date(ms).toLocaleString('zh-CN', { hour12: false }) } catch (e) { return window.BD2Gap.reason('D8') } }
  function kfmt(n) { if (typeof n !== 'number' || !isFinite(n)) return window.BD2Gap.reason('D8'); var v = Number(n); if (Math.abs(v) >= 1e6) return (v / 1e6).toFixed(1) + 'M'; if (Math.abs(v) >= 1e3) return (v / 1e3).toFixed(1) + 'k'; return String(Math.round(v)) }
  function ovNa(id, label) { return window.BD2Gap.auto(id || 'D5', label || '该项', {}) }
  function ovKpi(label, valueHtml, hint) { return '<div class="bd-kpi"><div class="bd-kpi-label">' + esc(label) + '</div><div class="bd-kpi-value num">' + valueHtml + '</div><div class="bd-kpi-hint">' + esc(hint) + '</div></div>' }
  function ovByLine(data) { var out = {}; var lt = data && data.lineTasks; ((lt && lt.byLine) || []).forEach(function (x) { out[x.line] = x }); return out }
  function ovLatestRebind(l) { var at = null; ((l && l.rebinds) || []).forEach(function (r) { if (r && r.at && (!at || r.at > at)) at = r.at }); return at }
  function ovAlerts(data) {
    var list = []
    var by = (data && data.lineTasks && data.lineTasks.byState) || null
    if (by) {
      if (by.failed) list.push({ kind: 'danger', text: '失败消息 ' + by.failed + ' 条' })
      if (by.blocked) list.push({ kind: 'warn', text: '阻塞消息 ' + by.blocked + ' 条' })
      if (by.expired) list.push({ kind: 'muted', text: '过期消息 ' + by.expired + ' 条' })
    }
    var LIFE = { active: '活跃', hibernating: '休眠', retired: '退役' }
    ;((data && data.lines) || []).forEach(function (l) {
      if (l.status && l.status !== 'online') list.push({ kind: 'warn', text: (l.title || l.label) + '（' + l.label + '）状态 ' + (l.status === 'offline' ? '离线' : String(l.status)) })
      else if (l.lifecycle && l.lifecycle !== 'active') list.push({ kind: 'muted', text: (l.title || l.label) + '（' + l.label + '）生命周期 ' + (LIFE[l.lifecycle] || String(l.lifecycle)) })
    })
    return { list: list, byState: !!by }
  }
  function renderRuntime(data) {
    var demo = demoOn()
    if (!data) return
    var banners = $('#bd-ov-banners')
    var kpiEl = $('#bd-ov-kpi')
    var linesEl = $('#bd-ov-lines')
    var linesCount = $('#bd-ov-lines-count')
    var decEl = $('#bd-ov-decisions')
    var decCount = $('#bd-ov-dec-count')
    var dlvEl = $('#bd-ov-deliveries')
    var dlvCount = $('#bd-ov-dlv-count')
    var alEl = $('#bd-ov-alerts')
    var alCount = $('#bd-ov-alert-count')
    var costEl = $('#bd-ov-cost-body')
    var costSub = $('#bd-ov-cost-sub')
    var srcEl = $('#bd-ov-source')
    if (!kpiEl && !linesEl && !costEl) return
    var lines = (data && data.lines) || []
    var lt = (data && data.lineTasks) || {}
    var byLine = ovByLine(data)
    var manager = 'manager'
    lines.forEach(function (l) { if (l.role === '负责人' || l.role === 'manager') manager = l.label })
    var l2 = lines.filter(function (l) { return l.label !== manager }).length
    var alerts = ovAlerts(data)
    var tasks = lt.taskCount == null ? null : lt.taskCount
    var msgs = lt.total == null ? null : lt.total

    if (kpiEl) {
      kpiEl.innerHTML =
        ovKpi('L2 线数', String(l2), 'lines[] 去掉 L1 负责人（' + manager + '）共 ' + lines.length + ' 条线') +
        ovKpi('L2 线任务', tasks == null ? ovNa() : String(tasks), '任务数（distinct taskRef）· 消息 ' + (msgs == null ? window.BD2Gap.reason('D8') : msgs + ' 条')) +
        ovKpi('L3 拆分任务', ovNa(), '官方 team-board.tasks 计数 · 无快照时' + window.BD2Gap.reason('D8') + '（KNOWN_ISSUES D5）') +
        ovKpi('异常 · 阻塞', alerts.byState ? String(alerts.list.length) : ovNa(), alerts.byState ? (alerts.list.length ? 'failed/blocked/expired + 线状态非 online' : '暂无异常') : 'lineTasks.byState 不可得')
        + (function () {  // G12（B2 0.15.2 D1013）：看板两个数——队列急件数 / 普通超龄数；未采集一律显式，禁 0 兜底
          var pq = (data && data.priorityQueue) || null
          var na = window.BD2Gap.reason('D5')
          var urgent = pq && pq.available && typeof pq.urgent === 'number' ? String(pq.urgent) : na
          var over = pq && pq.available && typeof pq.overAge === 'number' ? String(pq.overAge) : na
          var hint = !pq || !pq.available
            ? 'prio 列未采集（0.15.1 及更早的库）'
            : (pq.injected === false
              ? 'priority 配置未注入看板（口径见 lib/priority-config.mjs 默认） · 超龄阈值 ' + Math.round((pq.windowMs || 0) / 60000) + ' 分钟'
              : 'priority.enabled=' + (pq.enabled ? 'true' : 'false') + ' · 超龄阈值 ' + Math.round((pq.windowMs || 0) / 60000) + ' 分钟')
          return ovKpi('队列急件', urgent, 'queued 且 prio=INTERRUPT/PRIORITY · ' + hint) + ovKpi('普通超龄', over, 'queued 且 prio=NORMAL 且等待超阈值 · ' + hint)
        })()
        + (function () {  // G9″（B3 2026-12-07）：技能归档——空集/缺节一律「未采集」机检节点，不许当 0 条全绿
          var tw = (data && data.teamWorkspace) || null
          var sk = tw && tw.skills ? tw.skills : null
          var st = sk ? String(sk.status || '') : 'dir-missing'
          var n = sk && Array.isArray(sk.skills) ? sk.skills.length : 0
          var okState = sk && sk.collected === true && st === 'ok'
          var val = okState ? String(n) : window.BD2Gap.auto('D2', '技能归档', {})
          var why = okState ? ('skills/ 下 ' + n + ' 份技能文件 · 状态 ok') : ('状态 ' + st + '｜空集与缺节按 D2 机检口径计，不得显示为 0 条')
          return ovKpi('技能归档', val, why)
        })()
    }

    if (linesEl) {
      if (!lines.length) linesEl.innerHTML = '<p class="bd-ov-empty">' + ovNa() + ' lines[] 为空；只读视图不编造线。</p>'
      else linesEl.innerHTML = lines.map(function (l) {
        var stat = byLine[l.label] || {}
        var handoff = ovLatestRebind(l)
        return '<a class="bd-line-card bd-ov-line-card" href="/member?id=' + encodeURIComponent(l.label) + '">' +
          '<span class="bd-line-card-head"><span class="bd-dot' + (l.status === 'online' ? ' bd-dot-online' : '') + '" aria-hidden="true"></span>' +
          '<span class="bd-line-name">' + esc(l.title || l.registryName || l.label) + '</span>' +
          '<span class="bd-ov-line-sub">' + esc(l.label) + (l.role ? ' · ' + esc(l.role) : '') + '</span>' +
          '<span class="bd-ov-line-owner">owner <b>' + esc(l.label === manager ? 'lead' : manager) + '</b></span></span>' +
          '<span class="bd-ov-badges">' +
          (l.label === manager ? '<span class="bd-pill bd-badge-l2">L1 负责人</span>' : '<span class="bd-pill bd-badge-l2">L2 线</span>') +
          '<span class="bd-badge ' + (l.status === 'online' ? 'bd-badge-ok' : 'bd-badge-muted') + '">' + esc(l.status === 'online' ? '在线' : (l.status ? '离线' : window.BD2Gap.reason('D8'))) + '</span>' +
          (l.lifecycle ? '<span class="bd-pill">' + esc(({ active: '活跃', hibernating: '休眠', retired: '退役' })[l.lifecycle] || l.lifecycle) + '</span>' : '') +
          '</span>' +
          '<span class="bd-ov-line-stats">参与消息 <b class="num">' + (stat.total == null ? window.BD2Gap.reason('D8') : stat.total) + '</b> · 任务 <b class="num">' + (stat.taskCount == null ? window.BD2Gap.reason('D8') : stat.taskCount) + '</b> · 负载 ' + window.BD2Gap.reason('D8') + '</span>' +
          '<span class="bd-ov-line-foot">最近交接 <span class="num">' + (handoff ? esc(fmtDateTime(handoff)) : window.BD2Gap.reason('D8')) + '</span><span class="bd-ov-line-go">查看该线 →</span></span></a>'
      }).join('')
    }
    if (linesCount) linesCount.textContent = lines.length ? '（' + lines.length + ' 条线）' : ''

    var decisions = (data && Array.isArray(data.decisions)) ? data.decisions : null
    if (decCount) decCount.textContent = decisions ? (decisions.length ? '（' + decisions.length + '）' : '') : ''
    if (decEl) {
      if (!decisions) decEl.innerHTML = '<p class="bd-ov-empty">' + ovNa() + ' 决策列表不可得（decisions/ 无记录）</p>'
      else if (!decisions.length) decEl.innerHTML = '<p class="bd-ov-empty">暂无待决策</p>'
      else decEl.innerHTML = decisions.slice(0, 10).map(function (x) {
        var meta = [fmtDateTime(x.updatedAt || x.at), x.status || null].filter(Boolean).join(' · ')
        return '<div class="bd-ov-item"><div class="bd-ov-item-main"><p class="bd-ov-item-title">' + esc(x.title || x.decision || x.id || '待决策') + '</p>' +
          (meta ? '<p class="bd-ov-item-meta">' + esc(meta) + '</p>' : '') + '</div></div>'
      }).join('')
    }

    var deliveries = (function () {
      var list = []
      lines.forEach(function (l) {
        ((l.rebinds) || []).forEach(function (r) { list.push({ label: l.label, at: r.at, from: r.from, to: r.to, reason: r.reason || null }) })
      })
      return list.sort(function (a, b) { return (b.at || 0) - (a.at || 0) }).slice(0, 5)
    })()
    if (dlvCount) dlvCount.textContent = deliveries.length ? '（' + deliveries.length + '）' : '（0）'
    if (dlvEl) {
      dlvEl.innerHTML = deliveries.length
        ? deliveries.map(function (x) {
          var meta = [fmtDateTime(x.at), (x.from ? String(x.from).slice(0, 8) : '?') + ' → ' + (x.to ? String(x.to).slice(0, 8) : '?')].join(' · ')
          return '<div class="bd-ov-item"><div class="bd-ov-item-main"><p class="bd-ov-item-title">' + esc(x.label) + ' 交接' + (x.reason ? '（' + esc(x.reason) + '）' : '') + '</p><p class="bd-ov-item-meta">' + esc(meta) + '</p></div></div>'
        }).join('')
        : '<p class="bd-ov-empty">暂无交接记录（rebinds 为空）</p>'
    }

    if (alCount) alCount.textContent = alerts.byState ? (alerts.list.length ? '（' + alerts.list.length + '）' : '') : ''
    if (alEl) {
      if (!alerts.byState) alEl.innerHTML = '<p class="bd-ov-empty">' + ovNa() + ' lineTasks.byState 不可得，无法判断消息级异常</p>'
      else if (!alerts.list.length) alEl.innerHTML = '<p class="bd-ov-empty">暂无异常</p>'
      else alEl.innerHTML = alerts.list.map(function (x) {
        var badge = x.kind === 'danger' ? 'failed' : x.kind === 'muted' ? 'expired' : 'blocked'
        return '<div class="bd-ov-item"><div class="bd-ov-item-main"><p class="bd-ov-item-title"><span class="bd-badge bd-badge-warn">' + esc(badge) + '</span> ' + esc(x.text) + '</p></div></div>'
      }).join('')
    }

    if (banners) {
      var bh = ''
      if (!data || data.available !== true) bh += '<p class="bd-error-banner">读取失败：/api/live 不可用，显示的是上次快照或空数据。</p>'
      bh += '<p class="bd-demo-note">' + (demo ? '示例数据（非真实）：仅用于原型对齐截图复现，默认视图不显示。' : 'L1.5 大任务未接入（workItems 契约未实现 · KNOWN_ISSUES D1）；本区仅显示可派生数据。') + '</p>'
      banners.innerHTML = bh
    }
    if (srcEl) srcEl.textContent = ['数据时刻 ' + fmtDateTime(data && data.generatedAt), '任务数（distinct taskRef）与消息数分列不混用', '官方 L3 ' + window.BD2Gap.reason('D5'), '按线参与任务数之和可大于任务总数（任务可跨线）', '只读 · 无发消息/审批/交接控件'].join(' · ')

    Promise.all([
      fetch('/api/team-metrics', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null }).catch(function () { return null }),
      fetch('/api/team-board', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null }).catch(function () { return null })
    ]).then(function (out) {
      var metrics = out[0]
      var board = out[1]
      if (kpiEl && board && Array.isArray(board.tasks)) {
        var l3 = board.tasks.filter(function (t) { return !!t.ownerLine }).length
        var kpi = kpiEl.querySelectorAll('.bd-kpi')[2]
        if (kpi) kpi.querySelector('.bd-kpi-value').innerHTML = String(l3)
      }
      var tk = (metrics && metrics.tokens) || null
      if (costEl) {
        if (!tk) {
          if (costSub) costSub.textContent = '不可得 · 需 team-metrics 快照'
          costEl.innerHTML = '<p class="bd-ov-empty">' + ovNa() + ' team-metrics.json 缺失，token 消耗不显示 0。</p>'
        } else {
          if (costSub) costSub.textContent = '估算口径（非计费）· 快照 · 非实时'
          var today = typeof tk.today === 'number' ? tk.today : (typeof tk.todayOutput === 'number' ? tk.todayOutput : null)
          var win = typeof tk.window === 'number' ? tk.window : (typeof tk.windowOutput === 'number' ? tk.windowOutput : null)
          var total = typeof tk.total === 'number' ? tk.total : null
          var rows = '<div class="bd-ov-cost-row"><span><b class="num">' + kfmt(today) + '</b> 今日</span><span><b class="num">' + kfmt(win) + '</b> 近 7 天</span><span><b class="num">' + kfmt(total) + '</b> 累计</span><span class="bd-muted">快照时刻 ' + esc(fmtDateTime(metrics.generatedAt)) + '</span></div>'
          if (Array.isArray(tk.byLine) && tk.byLine.length) rows += '<p class="bd-meta">按线（累计）：' + tk.byLine.map(function (x) { return esc(x.line || '?') + ' ' + kfmt(x.totalTokens == null ? null : x.totalTokens) }).join(' · ') + '</p>'
          rows += '<p class="bd-source-line">口径：session 级采样估算，非计费；快照非实时；缺失字段显示「' + window.BD2Gap.reason('D8') + '」。</p>'
          costEl.innerHTML = rows
        }
      }
    }).catch(function () {})
  }
  function renderRhythm(data) {
    var body = $('#bd-ov-rhythm-body'); if (!body) return
    var g = (data && data.teamGoal) || {}
    var items = parseLines(g.rhythm)
    var sub = $('#bd-ov-rhythm-sub')
    if (sub) sub.textContent = items.length ? ('teamGoal.rhythm · ' + items.length + ' 条') : 'teamGoal.rhythm'
    if (!items.length) { body.innerHTML = '<p class="bd-empty">节奏' + window.BD2Gap.reason('D4') + '（TEAM.md 计划节奏）</p>'; return }
    body.innerHTML = '<ol class="bd-ov-rhythm">' + items.map(function (t, i) {
      return '<li class="bd-ov-rhythm-row"><span class="bd-ov-rhythm-no" aria-hidden="true">' + (i + 1) + '</span><span>' + esc(t) + '</span></li>'
    }).join('') + '</ol>'
  }
  // 0.14.2 C1：示例数据不再是默认路径常量，只在 ?demo=1 时惰性构造（默认路径不执行、不回落）。
  var DEMO_ITEMS = null
  function demoWorkItems() {
    if (DEMO_ITEMS) return DEMO_ITEMS
    DEMO_ITEMS = [
      { id: 'wi-demo-1', title: '0.12.0 发布准备', status: 'active', priority: 'P0', concurrent: 2, stage: '执行', l2: 2, l3: 4, agentRuns: 12, tokenTotal: 48200, linked: ['V60-T6d', 'V60-T7c'], l2list: ['V60-T6d', 'V60-T7c'], l3list: ['V60-T6d#L3a', 'V60-T6d#L3b', 'V60-T7c#L3a', 'V60-T7c#L3b'], l2done: 1, l3done: 1 },
      { id: 'wi-demo-2', title: '官网文案改版', status: 'paused', priority: 'P2', concurrent: 0, stage: null, l2: 0, l3: 0, agentRuns: null, tokenTotal: null, linked: [], l2list: [], l3list: [], l2done: 0, l3done: 0 },
      { id: 'wi-demo-3', title: '视频 v2 收尾', status: 'done', priority: 'P1', concurrent: 0, stage: '交付', l2: 1, l3: 2, agentRuns: 8, tokenTotal: 20500, linked: ['V60-T9b'], l2list: ['V60-T9b'], l3list: ['V60-T9b#L3a', 'V60-T9b#L3b'], l2done: 1, l3done: 2 }
    ]
    return DEMO_ITEMS
  }
  var L15_STATUS = { active: '进行中', paused: '暂停', done: '完成', cancelled: '已取消' }
  var L15_STAGES = ['设定', '拆解', '排期', '执行', '审阅', '验收', '交付']
  function miniwf(cur) {
    var idx = L15_STAGES.indexOf(cur)
    return '<span class="bd-wi-miniwf" aria-label="工作流 7 阶段">' + L15_STAGES.map(function (s, i) {
      var c = idx >= 0 && i === idx ? 'cur' : idx >= 0 && i < idx ? 'done' : ''
      return '<i class="bd-wi-wfseg ' + c + '" title="' + s + '"></i>'
    }).join('') + '</span>'
  }
  function l15Row(it) {
    var cls = it.status === 'active' ? 'bd-badge-info' : it.status === 'paused' ? 'bd-badge-paused' : 'bd-badge-muted'
    var mini = ['设定', '拆解', '排期', '执行', '审阅', '验收', '交付'].map(function (s) {
      var idx = ['设定', '拆解', '排期', '执行', '审阅', '验收', '交付'].indexOf(it.stage)
      var ci = ['设定', '拆解', '排期', '执行', '审阅', '验收', '交付'].indexOf(s)
      var c = it.stage && ci === idx ? 'cur' : it.stage && idx > ci ? 'done' : ''
      return '<i class="bd-wi-wfseg ' + c + '" title="' + esc(s) + '"></i>'
    }).join('')
    return '<a class="bd-wi-row" href="/workitem?id=' + encodeURIComponent(it.id) + '" role="article" aria-label="大任务 ' + esc(it.title) + '，查看详情">' +
      '<div class="bd-wi-col bd-wi-col-main"><div class="bd-wi-rowhead"><b class="bd-wi-title">' + esc(it.title) + '</b>' +
      '<span class="bd-badge ' + cls + '">' + esc(L15_STATUS[it.status] || window.BD2Gap.reason('D8')) + '</span>' +
      (it.concurrent > 1 ? '<span class="bd-badge bd-badge-concurrent">并发中（' + it.concurrent + '）</span>' : '') +
      (it.priority ? '<span class="bd-badge bd-badge-priority">' + esc(it.priority) + '</span>' : '') +
      '<span class="bd-badge bd-badge-warn">示例 · 待 0.13 契约</span></div>' +
      '<div class="bd-wi-meta">示例 · 待 0.13 契约 · owner ' + window.BD2Gap.reason('D8') + '</div>' +
      '<div class="bd-wi-stage">当前阶段：<b>' + esc(it.stage || window.BD2Gap.reason('D8')) + '</b><span class="bd-wi-miniwf" aria-label="工作流 7 阶段">' + mini + '</span></div>' +
      '<div class="bd-wi-fields"><span class="bd-wi-f">L2 <b>' + (it.l2 == null ? window.BD2Gap.reason('D8') : it.l2 + ' 条') + '</b></span>' +
      '<span class="bd-wi-f">L3 <b>' + (it.l3 == null ? window.BD2Gap.reason('D8') : it.l3 + ' 条') + '</b></span>' +
      '<span class="bd-wi-f">agent <b>' + (it.agentRuns == null ? window.BD2Gap.reason('D8') : it.agentRuns + ' 次') + '</b></span>' +
      '<span class="bd-wi-f">token <b>' + (it.tokenTotal == null ? window.BD2Gap.reason('D8') : (it.tokenTotal / 1000).toFixed(1) + 'k') + '</b></span></div>' +
      '</div><div class="bd-wi-col"><span class="bd-wi-detail-link">详情 →</span></div></a>'
  }
  var L15_EMPTY_TEXT = '大任务（L1.5）未接入 · workItems 契约未实现（KNOWN_ISSUES D1）· 本区不显示示意数据'
  function l15HeadHtml(countText) {
    return '<div class="bd-l15-head"><div class="bd-l15-chips" role="group" aria-label="L1.5 筛选">' +
      '<button type="button" class="bd-chip" data-filter="all" aria-pressed="true">全部当前</button>' +
      '<button type="button" class="bd-chip" data-filter="active" aria-pressed="false">进行中</button>' +
      '<button type="button" class="bd-chip" data-filter="paused" aria-pressed="false">暂停</button>' +
      '<button type="button" class="bd-chip" data-filter="concurrent" aria-pressed="false">并发</button></div>' +
      '<span class="bd-l15-count">' + esc(countText) + '</span></div>'
  }
  function l15NoteHtml(demo) {
    return demo
      ? '<p class="bd-l15-note">示例 · 待 0.13 契约；L2 时间来自真实消息；计划时间' + window.BD2Gap.reason('D3') + '；各 workItem 的 token 不可横向加总。</p>'
      : '<p class="bd-l15-note">workItems 契约未实现（KNOWN_ISSUES D1）；本区不显示示意数据；L2 时间来自真实消息；计划时间' + window.BD2Gap.reason('D4') + '。</p>'
  }
  function l15EmptyHtml(reason) {
    return l15HeadHtml('当前 0 个') +
      '<p class="bd-empty bd-l15-empty">' + esc(L15_EMPTY_TEXT) + (reason ? '（' + esc(reason) + '）' : '') + '</p>' +
      l15NoteHtml(false)
  }
  function bindL15Chips(host) {
    $$('.bd-chip', host).forEach(function (chip) {
      chip.addEventListener('click', function () {
        $$('.bd-chip', host).forEach(function (x) { x.setAttribute('aria-pressed', String(x === chip)) })
        var f = chip.getAttribute('data-filter')
        $$('.bd-wi-row', host).forEach(function (row) {
          var show = f === 'all' || (f === 'concurrent' ? row.getAttribute('data-concurrent') === '1' : row.getAttribute('data-status') === f)
          row.style.display = show ? '' : 'none'
        })
      })
    })
  }
  function renderL15(data) {
    var host = $('#bd-ov-l15-body'); if (!host) return
    var demo = demoOn()
    function draw(items) {
      // 0.14.2：默认路径只认 API；无数据 → 显式空态，不回落示例数据
      if (!items.length) { host.innerHTML = l15EmptyHtml(''); return }
      // 0.14.2 C1.4/C4.3：行数与计数一律以 API items 为准，不再按状态二次过滤（避免「当前 N 个」与实际行数不一致）
      var visible = items
      var hidden = 0
      var rows = visible.map(function (it) {
        var syn = demo || it.synthetic === true
        var l2 = it.l2list || []
        var l3 = it.l3list || []
        var st = L15_STATUS[it.status] || window.BD2Gap.reason('D8')
        var cls = it.status === 'active' ? 'bd-badge-info' : it.status === 'paused' ? 'bd-badge-paused' : 'bd-badge-muted'
        var l2chips = l2.slice(0, 3).map(function (r) { return '<span class="bd-l15-mini">' + esc(r) + '</span>' }).join('') + (l2.length > 3 ? '<span class="bd-l15-more">+' + (l2.length - 3) + '</span>' : '')
        return '<a class="bd-wi-row" data-status="' + esc(it.status) + '" data-concurrent="' + (it.concurrent > 1 ? '1' : '0') + '" href="/workitem?id=' + encodeURIComponent(it.id) + '" role="article">' +
          '<span class="bd-wi-col bd-wi-col-main"><span class="bd-wi-rowhead"><b class="bd-wi-title">' + esc(it.title) + '</b>' +
          '<span class="bd-badge ' + cls + '">' + esc(st) + '</span>' +
          (it.concurrent > 1 ? '<span class="bd-badge bd-badge-concurrent">并发中（' + it.concurrent + '）</span>' : '') +
          (it.priority ? '<span class="bd-badge bd-badge-priority">' + esc(it.priority) + '</span>' : '') +
          (syn ? '<span class="bd-badge bd-badge-warn">示例 · 待 0.13 契约</span>' : '') + '</span>' +
          '<span class="bd-wi-meta">' + (it.origin === 'goal' ? '目标内' : '来源' + window.BD2Gap.reason('D8')) + ' · owner ' + window.BD2Gap.reason('D8') + '</span></span>' +
          '<span class="bd-wi-col"><span class="bd-wi-stage">' + miniwf(it.currentStage || it.stage) + ' 当前阶段 <b>' + esc(it.currentStage || it.stage || window.BD2Gap.reason('D8')) + '</b></span></span>' +
          '<span class="bd-wi-col bd-wi-col-board">' +
          '<span class="bd-l15-board"><span class="bd-l15-boardk">L2 拆解</span><b>' + l2.length + '</b>' + (l2chips ? '<span class="bd-l15-minis">' + l2chips + '</span>' : '<span class="bd-l15-none">未拆解</span>') + '</span>' +
          '<span class="bd-l15-board"><span class="bd-l15-boardk">L3 拆分</span><b>' + l3.length + '</b>' + (l3.length ? (syn ? '<span class="bd-l15-minis"><span class="bd-l15-mini">示例</span></span>' : '<span class="bd-l15-minis"><span class="bd-l15-mini">已采集</span></span>') : '<span class="bd-l15-none">' + window.BD2Gap.reason('D8') + '</span>') + '</span>' +
          '<span class="bd-wi-rowmetrics">' +
          '<span class="bd-wi-f">L2 完成 <b>' + (it.l2done == null ? window.BD2Gap.reason('D8') : it.l2done + '/' + l2.length) + '</b><i class="bd-badge bd-badge-muted">' + (syn ? '示例' : '真实') + '</i></span>' +
          '<span class="bd-wi-f">L3 完成 <b>' + (it.l3done == null ? window.BD2Gap.reason('D8') : it.l3done + '/' + l3.length) + '</b><i class="bd-badge bd-badge-muted">' + (syn ? '示例' : '真实') + '</i></span>' +
          '<span class="bd-wi-f">agent <b>' + (it.agentRuns == null ? window.BD2Gap.reason('D8') : it.agentRuns + ' 次') + '</b><i class="bd-badge bd-badge-muted">' + (it.agentRuns == null ? window.BD2Gap.reason('D8') : '示例') + '</i></span>' +
          '<span class="bd-wi-f">token <b>' + (it.tokenTotal == null ? window.BD2Gap.reason('D8') : (it.tokenTotal / 1000).toFixed(1) + 'k') + '</b><i class="bd-badge bd-badge-muted">' + (it.tokenTotal == null ? window.BD2Gap.reason('D8') : '估计') + '</i></span>' +
          '</span><span class="bd-wi-detail-link">详情 →</span></span></a>'
      }).join('')
      host.innerHTML = l15HeadHtml('当前 ' + visible.length + ' 个' + (hidden ? ' · 已隐藏 ' + hidden + ' 个（完成/已取消）' : '')) +
        '<div class="bd-l15-rows">' + rows + '</div>' + l15NoteHtml(demo)
      bindL15Chips(host)
    }
    fetch('/api/work-items', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null }).then(function (j) {
      // demo：惰性构造示例（截图复现）；默认：只认 available:true 的 items，否则空数组
      var items = demo ? demoWorkItems() : ((j && j.available && Array.isArray(j.items)) ? j.items : [])
      draw(items)
    }).catch(function () { draw(demo ? demoWorkItems() : []) })
  }

  var AV_PAL = ['bd-av-c0', 'bd-av-c1', 'bd-av-c2', 'bd-av-c3', 'bd-av-c4', 'bd-av-c5', 'bd-av-c6', 'bd-av-c7', 'bd-av-c8']
  function fnv1a(s) { var h = 0x811c9dc5; s = String(s || ''); for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) } return h >>> 0 }
  function initial(s) { s = String(s || '').trim(); if (!s) return '?'; var c = s.charAt(0); return /[a-z]/.test(c) ? c.toUpperCase() : c }
  function ovActivityOf(metrics, label) {
    if (!metrics) return null
    var a = metrics.activity
    if (Array.isArray(a)) {
      var hit = a.filter(function (x) { return x && (x.line === label || x.label === label) })[0]
      if (hit) return { turns: hit.turns == null ? null : hit.turns, steps: hit.steps == null ? null : hit.steps }
    } else if (a && typeof a === 'object') {
      var rec = a[label]
      if (rec && typeof rec === 'object') return { turns: rec.turns == null ? null : rec.turns, steps: rec.steps == null ? null : rec.steps }
    }
    var ls = metrics.lines
    if (Array.isArray(ls)) {
      var row = ls.filter(function (x) { return x && (x.line === label || x.label === label) })[0]
      if (row) {
        var src = row.activity && typeof row.activity === 'object' ? row.activity : row
        if (src && (src.turns != null || src.steps != null)) return { turns: src.turns == null ? null : src.turns, steps: src.steps == null ? null : src.steps }
      }
    }
    return null
  }
  function renderOrg(data) {
    Promise.all([
      fetch('/api/team-board', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null }).catch(function () { return null }),
      fetch('/api/team-metrics', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null }).catch(function () { return null })
    ]).then(function (out) { drawOrg(data, out[0], out[1]) })
  }
  function drawOrg(data, teamBoard, metrics) {
    var members = (teamBoard && Array.isArray(teamBoard.members)) ? teamBoard.members : []
    var membersKnown = !!(teamBoard && Array.isArray(teamBoard.members))
    function membersOf(line) { return members.filter(function (m) { return m.line === line || m.owner === line || m.name === line }) }
    var host = $('#bd-org-roles'); if (!host) return
    var lines = (data && data.lines) || []
    var g = (data && data.teamGoal) || {}
    var goalText = $('#bd-org-goal-text'); if (goalText) goalText.textContent = g.objective || window.BD2Gap.reason('D8') + '（TEAM.md 目标）'
    var byLine = ((data && data.lineTasks && data.lineTasks.byLine) || [])
    var cnt = { roles: $('#bd-org-kpi-roles'), agents: $('#bd-org-kpi-agents'), online: $('#bd-org-kpi-online') }
    var now = Date.now()
    var online = lines.filter(function (l) { return l.lifecycle === 'active' }).length
    if (cnt.roles) cnt.roles.textContent = String(lines.length)
    if (cnt.agents) cnt.agents.textContent = membersKnown ? String(members.length) : window.BD2Gap.reason('D8')
    if (cnt.online) cnt.online.textContent = String(online)
    if (!lines.length) { host.innerHTML = '<p class="bd-empty">角色线' + window.BD2Gap.reason('D8') + '（lines.db 无 lines 记录）</p>'; return }
    var managerLabel = (lines.filter(function (l) { return l.role === 'manager' || l.label === 'manager' })[0] || {}).label || window.BD2Gap.reason('D8')
    var rows = lines.slice().sort(function (a, b) {
      var am = (a.role === 'manager' || a.label === managerLabel) ? 0 : 1
      var bm = (b.role === 'manager' || b.label === managerLabel) ? 0 : 1
      return am - bm || String(a.label).localeCompare(String(b.label))
    }).map(function (l) {
      var name = l.title || l.role || l.label
      var hit = byLine.filter(function (x) { return x.line === l.label })[0]
      var l2 = hit ? hit.taskCount : null
      var LIFECYCLE_TEXT = { active: '在线', hibernating: '离线（休眠）', retired: '离线（退役）' }
      var state = (LIFECYCLE_TEXT[l.lifecycle] || window.BD2Gap.reason('D8')) + (l.generation != null ? ' · gen' + l.generation : '')
      var isOn = l.lifecycle === 'active'
      var key = String(l.label)
      return '<div class="bd-org-role-row' + (l.role === 'manager' || l.label === managerLabel ? ' bd-org-role-l1' : '') + '" role="listitem" tabindex="0" data-org-role="' + esc(key) + '" aria-label="' + esc(name) + ' 角色，查看详情">' +
        '<span class="bd-avatar bd-avatar-24 ' + AV_PAL[fnv1a(key) % 9] + '" data-avatar-key="' + esc(key) + '" data-avatar-init="' + esc(initial(name)) + '" aria-hidden="true">' + esc(initial(name)) + '</span>' +
        '<span class="bd-dot ' + (isOn ? 'bd-dot-online' : '') + '" aria-hidden="true"></span>' +
        '<span class="bd-org-role-main"><b>' + esc(name) + '</b><span class="bd-org-role-sub">' + (l.role === 'manager' || l.label === managerLabel ? 'L1 负责人' : 'L2 角色 · ' + esc(l.label)) + '</span></span>' +
        '<span class="bd-org-owner">owner ' + esc(managerLabel) + '</span>' +
        '<span class="bd-org-state">' + esc(state) + '</span>' +
        '<span class="bd-org-load">负载 ' + (function (act) { return act ? ('turns ' + (act.turns == null ? window.BD2Gap.reason('D8') : act.turns) + ' · steps ' + (act.steps == null ? window.BD2Gap.reason('D8') : act.steps)) : window.BD2Gap.reason('D8') + '（team-metrics.activity 无该线）' })(ovActivityOf(metrics, l.label)) + '</span>' +
        '<span class="bd-org-l2">负责 L2 <b class="num">' + (l2 == null ? window.BD2Gap.reason('D8') : l2) + '</b></span>' +
        '<button type="button" class="bd-org-agents" data-org-agents="' + esc(key) + '" aria-expanded="false" aria-label="' + esc(name) + ' 的 agent 实例">' + (membersOf(key).length ? 'agent ' + membersOf(key).length + ' ▸' : 'agent ' + window.BD2Gap.reason('D8') + ' ▸') + '</button>' +
        '<span class="bd-org-go" aria-hidden="true">详情 ▸</span></div>'
    }).join('')
    host.innerHTML = rows
    // 展开 agent 实例（官方 members[] 未提供 → 显示不可得说明）
    $$('.bd-org-agents', host).forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation()
        var open = btn.getAttribute('aria-expanded') !== 'true'
        btn.setAttribute('aria-expanded', String(open))
        btn.textContent = membersOf(btn.getAttribute('data-org-agents')).length ? (open ? 'agent ' + membersOf(btn.getAttribute('data-org-agents')).length + ' ▾' : 'agent ' + membersOf(btn.getAttribute('data-org-agents')).length + ' ▸') : (open ? 'agent ' + window.BD2Gap.reason('D8') + ' ▾' : 'agent ' + window.BD2Gap.reason('D8') + ' ▸')
        var row = btn.closest('.bd-org-role-row')
        var next = row && row.nextElementSibling
        if (open) {
          var div = document.createElement('div')
          div.className = 'bd-org-agent-row'; div.setAttribute('role', 'listitem')
          var ms = membersOf(btn.getAttribute('data-org-agents'))
          div.innerHTML = ms.length
            ? ms.map(function (m) { return '<span class="bd-org-agent"><span class="bd-avatar bd-avatar-20" aria-hidden="true">' + esc(String(m.name || '?').charAt(0).toUpperCase()) + '</span><b>' + esc(m.name || window.BD2Gap.reason('D8')) + '</b><span class="bd-org-agent-sub">' + esc(m.role || m.kind || '类型' + window.BD2Gap.reason('D8')) + ' · ' + esc(m.state || '状态' + window.BD2Gap.reason('D6')) + '</span></span>' }).join('')
            : '<span class="bd-org-agent-empty">' + window.BD2Gap.auto('D2', 'agent 实例') + '</span>'
          row.parentNode.insertBefore(div, row.nextSibling)
        } else if (next && next.classList.contains('bd-org-agent-row')) {
          next.remove()
        }
      })
    })
    var orgSrc = $('#bd-org-source')
    if (orgSrc) orgSrc.textContent = '数据时刻 ' + fmtDateTime(data && data.generatedAt) + ' · 角色线=' + lines.length + ' 条（lines[]）· agent 实例=' + (membersKnown ? members.length + '（team-board.members[]）' : window.BD2Gap.reason('D8')) + ' · 负载=team-metrics.activity（无源' + window.BD2Gap.reason('D8') + '）· 只读'
    // 点行开抽屉（角色信息；只读）
    $$('.bd-org-role-row', host).forEach(function (row) {
      row.addEventListener('click', function () {
        var key = row.getAttribute('data-org-role')
        var l = lines.filter(function (x) { return x.label === key })[0] || {}
        var w = ((data.teamWorkspace && data.teamWorkspace.lines) || []).filter(function (x) { return x.label === key })[0] || {}
        var sec = (w && w.sections) || {}
        openDrawer(l.title || l.role || key,
          '<p class="bd-drawer-kv"><b>label</b> ' + esc(key) + '</p>' +
          '<p class="bd-drawer-kv"><b>角色</b> ' + esc(l.role || window.BD2Gap.reason('D8')) + '</p>' +
          '<p class="bd-drawer-kv"><b>生命周期</b> ' + esc(l.lifecycle || window.BD2Gap.reason('D8')) + ' · gen' + esc(l.generation == null ? window.BD2Gap.reason('D8') : l.generation) + '</p>' +
          '<p class="bd-drawer-kv"><b>最近活跃</b> ' + esc(l.lastSeen ? new Date(l.lastSeen).toLocaleString('zh-CN', { hour12: false }) : window.BD2Gap.reason('D8')) + '</p>' +
          '<p class="bd-drawer-kv"><b>章程来源</b> ' + esc(w.source || window.BD2Gap.reason('D8')) + '</p>' +
          '<p class="bd-drawer-kv"><b>定位</b> ' + esc(sec.positioning || window.BD2Gap.reason('D8') + '（缺 charter）') + '</p>' +
          '<p class="bd-drawer-note">只读 · 不挂 L3 任务（L3 见任务页/大任务详情）</p>')
      })
    })
  }

  var TASK_STATUS = { done: '完成', active: '进行中', paused: '暂停', cancelled: '已取消' }
  function taskBadge(status) {
    var cls = status === 'done' ? 'bd-badge-ok' : status === 'paused' ? 'bd-badge-paused' : status === 'cancelled' ? 'bd-badge-muted' : 'bd-badge-info'
    return '<span class="bd-badge ' + cls + '">' + esc(TASK_STATUS[status] || window.BD2Gap.reason('D8')) + '</span>'
  }
  function renderRecentMessages(data) {
    var host = $('#bd-tasks-recent-list'); if (!host) return
    var recent = (data && data.lineTasks && Array.isArray(data.lineTasks.recent)) ? data.lineTasks.recent : null
    if (!recent) { host.innerHTML = '<p class="bd-empty">最近消息流' + window.BD2Gap.reason('D8') + '（lineTasks.recent 不可得）</p>'; return }
    if (!recent.length) { host.innerHTML = '<p class="bd-empty">暂无消息</p>'; return }
    host.innerHTML = '<ol class="bd-tasks-recent-ol">' + recent.slice(0, 10).map(function (m) {
      var st = String(m.state || window.BD2Gap.reason('D8'))
      var ref = m.taskRef ? '<span class="bd-tasks-ref">' + esc(m.taskRef) + '</span>' : '<span class="bd-tasks-ref bd-ov-na">无 taskRef</span>'
      return '<li class="bd-tasks-recent-item"><span class="bd-tasks-recent-time num">' + esc(fmtDateTime(m.createdAt)) + '</span>' +
        '<span class="bd-tasks-recent-flow">' + esc(m.from) + ' -> ' + esc(m.to) + '</span>' + ref +
        '<span class="bd-badge bd-badge-muted">' + esc(st) + '</span>' +
        '<span class="bd-tasks-recent-summary">' + esc(m.summary || '（无摘要）') + '</span></li>'
    }).join('') + '</ol>'
  }
  function renderHistoryPane(by) {
    var host = $('#bd-tasks-history-list'); if (!host) return
    if (!by) { host.innerHTML = '<p class="bd-empty">历史任务' + window.BD2Gap.reason('D8') + '（byTaskRef 不可得）</p>'; return }
    var closed = []
    by.forEach(function (t) {
      var states = t.byState || {}
      var open = false
      Object.keys(states).forEach(function (k) { if (k !== 'acked' && Number(states[k]) > 0) open = true })
      if (!open) closed.push(t)
    })
    if (!closed.length) { host.innerHTML = '<p class="bd-empty">暂无历史任务（按消息终态近似 · 非任务完成态）</p>'; return }
    host.innerHTML = '<ul class="bd-tasks-history-ul">' + closed.slice(0, 20).map(function (t) {
      return '<li class="bd-tasks-history-item"><span class="bd-tasks-ref">' + esc(t.taskRef) + '</span>' +
        '<span class="bd-meta">消息 ' + (t.messageCount == null ? window.BD2Gap.reason('D8') : t.messageCount) + ' 条 · 最近 ' + esc(fmtDateTime(t.latestAt)) + ' · 按消息终态近似 · 非任务完成态</span></li>'
    }).join('') + '</ul>'
  }
  function renderTasksSource(data) {
    var el = $('#bd-tasks-source'); if (!el) return
    el.textContent = ['数据时刻 ' + fmtDateTime(data && data.generatedAt), '任务数=distinct taskRef / 消息数单列', '历史任务=按消息终态近似 · 非任务完成态（仅事实陈述）', '最近消息流=lineTasks.recent（摘要截断 120 字，不含正文全文）', '只读 · 无写控件'].join(' · ')
  }
  function renderTasks(data) {
    var host = $('#bd-tasks-list'); if (!host) return
    var demo = demoOn()
    var by = (data && data.lineTasks && data.lineTasks.byTaskRef) || []
    var byMap = {}; by.forEach(function (x) { byMap[x.taskRef] = x })
    var byLine = (data && data.lineTasks && data.lineTasks.byLine) || []
    var openN = 0, blockedN = 0, latest = 0
    by.forEach(function (x) {
      Object.keys(x.byState || {}).forEach(function (k) {
        var n = x.byState[k] || 0
        if (['queued', 'claimed', 'delivered'].indexOf(k) >= 0) openN += n
        if (k === 'failed' || k === 'expired') blockedN += n
      })
      latest = Math.max(latest, x.latestAt || 0)
    })
    if ($('#bd-tasks-kpi-total')) $('#bd-tasks-kpi-total').textContent = String(by.length)
    if ($('#bd-tasks-kpi-doing')) $('#bd-tasks-kpi-doing').textContent = openN + ' 条'
    if ($('#bd-tasks-kpi-blocked')) $('#bd-tasks-kpi-blocked').textContent = blockedN + ' 条'
    // 0.14.3 P3：第 5 个 KPI「完成」（status=done 计数，与线任务列表同源口径）
    if ($('#bd-tasks-kpi-done')) $('#bd-tasks-kpi-done').textContent = String(by.filter(function (t) { return t.status === 'done' }).length)
    if ($('#bd-tasks-kpi-latest')) $('#bd-tasks-kpi-latest').textContent = latest ? new Date(latest).toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5) : window.BD2Gap.reason('D8')
    if ($('#bd-tasks-summary')) $('#bd-tasks-summary').textContent = '线任务 ' + by.length + ' 个 · 消息 ' + by.reduce(function (a, x) { return a + (x.messageCount || 0) }, 0) + ' 条（消息口径）· 最近 ' + (latest ? new Date(latest).toLocaleString('zh-CN', { hour12: false }) : window.BD2Gap.reason('D8'))
    function avatar(name) {
      var key = String(name || '?'); var c = key.trim().charAt(0).toUpperCase()
      return '<span class="bd-avatar bd-avatar-20 bd-av-c' + (key.length % 9) + '" aria-hidden="true">' + esc(c) + '</span>'
    }
    function l2card(w, ref) {
      var hit = byMap[ref]
      var lines = hit && hit.byLine ? hit.byLine.map(function (b) { return b.line }).join(' / ') : window.BD2Gap.reason('D8')
      var l3 = w.l3list ? w.l3list.length : null
      return '<div class="bd-task-card bd-tasks-group" data-ref="' + esc(ref) + '"><div class="bd-tasks-grow"><div class="bd-tasks-ghead" role="button" tabindex="0">' +
        '<span class="bd-pill bd-badge-l2">L2 线</span>' + avatar(lines.split(' / ')[0]) +
        '<span class="bd-tasks-ref">' + esc(ref) + '</span><span class="bd-tasks-title">' + esc(ref) + ' 线任务</span>' +
        '<span class="bd-badge ' + (hit ? 'bd-badge-info' : 'bd-badge-muted') + '">' + (hit ? '按消息状态' : window.BD2Gap.reason('D8')) + '</span>' +
        '<span class="bd-tasks-gmeta"><span class="bd-tasks-metric">参与线 ' + esc(lines) + '</span>' +
        '<span class="bd-tasks-metric">消息 ' + (hit ? (hit.messageCount || 0) : window.BD2Gap.reason('D8')) + ' 条</span>' +
        '<span class="bd-tasks-metric-note bd-tasks-recent-time">最近 ' + (hit ? new Date(hit.latestAt).toLocaleTimeString('zh-CN', { hour12: false }).slice(0, 5) : window.BD2Gap.reason('D8')) + '</span></span>' +
        '</div><div class="bd-tasks-gacts">' + (l3 == null ? '<span class="bd-tasks-toggle bd-tasks-toggle-empty">L3 ' + window.BD2Gap.reason('D5') + '</span>' : '<button type="button" class="bd-btn bd-tasks-toggle" data-l3="' + esc(ref) + '" aria-expanded="false">L3 ' + l3 + ' ▸</button>') + '</div></div>' +
        (l3 ? '<div class="bd-tasks-l3wrap" data-l3wrap="' + esc(ref) + '" hidden>' + (w.l3list || []).map(function (x) { return '<div class="bd-tasks-l3"><span class="mono">' + esc(x) + '</span>' + (demo ? ' <span class="bd-badge bd-badge-warn">示例 · 待 0.13 契约</span>' : '') + '</div>' }).join('') + '</div>' : '') +
        '</div>'
    }
    function draw(items) {
      var groups = items.filter(function (w) { return w.status !== 'cancelled' }).map(function (w) {
        var refsAll = w.linked || []
        var cards = refsAll.map(function (r) { return l2card(w, r) }).join('')
        var head = '<div class="bd-tasks-wihead" role="button" tabindex="0" data-wi="' + esc(w.id) + '" data-title="' + esc(w.title) + '">' +
          '<span class="bd-pill bd-badge-l15">L1.5 大任务</span><b class="bd-tasks-wi-title">' + esc(w.title) + '</b>' +
          '<span class="bd-badge ' + (w.status === 'active' ? 'bd-badge-info' : 'bd-badge-muted') + '">' + esc(L15_STATUS[w.status] || window.BD2Gap.reason('D8')) + '</span>' +
          '<span class="bd-meta">来源' + window.BD2Gap.reason('D8') + ' · 目标归属' + window.BD2Gap.reason('D8') + ' · ' + (demo ? '示例关联' : '关联') + ' ' + refsAll.length + ' 个 L2</span>' +
          (demo ? '<span class="bd-badge bd-badge-warn">示例 · 待 0.13 契约</span>' : '') +
          '<span class="bd-tasks-wi-go">查看大任务甘特 ▸</span></div>'
        return '<div class="bd-tasks-wisection" data-wi="' + esc(w.id) + '" data-l3="' + (w.l3list && w.l3list.length ? 1 : 0) + '">' + head + (cards || '<p class="bd-tasks-wi-empty">暂无 L2；点开大任务详情查看甘特。</p>') + '</div>'
      }).join('')
      var linked = {}; items.forEach(function (w) { (w.linked || []).forEach(function (r) { linked[r] = true }) })
      var unlinked = by.filter(function (x) { return !linked[x.taskRef] })
      var unlinkedHtml = unlinked.length ? '<div class="bd-tasks-unlinked"><b>未关联 L1.5</b>' + unlinked.map(function (x) {
        return '<div class="bd-task-card bd-tasks-group bd-tasks-line"><div class="bd-tasks-grow"><div class="bd-tasks-ghead" role="button" tabindex="0">' +
          '<span class="bd-pill bd-badge-l2">L2 线</span><span class="bd-tasks-ref">' + esc(x.taskRef) + '</span>' +
          '<span class="bd-badge bd-badge-info">按消息状态</span><span class="bd-tasks-metric">消息 ' + (x.messageCount || 0) + ' 条</span></div></div></div>'
      }).join('') + '</div>' : ''
      host.innerHTML = groups + unlinkedHtml + '<div class="bd-tasks-official" hidden><p class="bd-tasks-empty-l3">官方·L3 任务：' + window.BD2Gap.reason('D5') + '（0.13 契约后提供，不伪造）</p></div>'
      renderRecentMessages(data)
      renderHistoryPane(by)
      renderTasksSource(data)
      // L3 展开
      $$('.bd-tasks-toggle[data-l3]', host).forEach(function (btn) {
        btn.addEventListener('click', function (e) {
          e.stopPropagation()
          var ref = btn.getAttribute('data-l3'); var wrap = host.querySelector('[data-l3wrap="' + ref + '"]')
          if (!wrap) return
          var open = btn.getAttribute('aria-expanded') !== 'true'
          btn.setAttribute('aria-expanded', String(open)); wrap.hidden = !open
          btn.textContent = 'L3 ' + wrap.children.length + (open ? ' ▾' : ' ▸')
        })
      })
      // 行点击抽屉
      $$('.bd-tasks-ghead', host).forEach(function (row) {
        row.addEventListener('click', function () {
          var ref = row.closest('.bd-tasks-group').getAttribute('data-ref'); var hit = byMap[ref]
          openDrawer(ref || '任务', hit
            ? '<p class="bd-drawer-kv"><b>消息数</b> ' + esc(hit.messageCount || 0) + ' 条</p>' +
              '<p class="bd-drawer-kv"><b>参与线</b> ' + esc((hit.byLine || []).map(function (b) { return b.line }).join(' / ') || window.BD2Gap.reason('D8')) + '</p>' +
              '<p class="bd-drawer-kv"><b>首末消息</b> ' + esc(new Date(hit.firstAt).toLocaleString('zh-CN', { hour12: false })) + ' → ' + esc(new Date(hit.latestAt).toLocaleString('zh-CN', { hour12: false })) + '</p>'
            : '<p class="bd-drawer-note">该 taskRef ' + window.BD2Gap.reason('D8') + '。</p>')
        })
      })
      // 大任务跳转
      $$('.bd-tasks-wihead', host).forEach(function (h) {
        h.addEventListener('click', function () { location.href = '/workitem?id=' + encodeURIComponent(h.getAttribute('data-wi')) })
      })
      // tabs: 线/历史/官方
      $$('.bd-tasks-tab', document).forEach(function (tab) {
        tab.addEventListener('click', function () {
          $$('.bd-tasks-tab').forEach(function (x) { x.setAttribute('aria-selected', String(x === tab)) })
          var pane = tab.getAttribute('data-pane')
          var linePane = host
          linePane.hidden = pane === 'official'
          var off = host.querySelector('.bd-tasks-official'); if (off) off.hidden = pane !== 'official'
          var hw = $('#bd-tasks-history')
          if (pane === 'history') {
            $$('.bd-tasks-wisection', host).forEach(function (s) { s.hidden = true })
            $$('.bd-tasks-recent', host).forEach(function (x) { x.hidden = true })
            if (hw) hw.hidden = false
          } else if (pane === 'line') {
            $$('.bd-tasks-wisection', host).forEach(function (s) { s.hidden = false })
            $$('.bd-tasks-recent', host).forEach(function (x) { x.hidden = false })
            if (hw) hw.hidden = true
          } else if (hw) hw.hidden = true
        })
      })
      // chips: 全部/进行中/阻塞/未关联
      $$('#bd-tasks-status .bd-chip').forEach(function (chip) {
        chip.addEventListener('click', function () {
          $$('#bd-tasks-status .bd-chip').forEach(function (x) { x.setAttribute('aria-pressed', String(x === chip)) })
          var mode = chip.getAttribute('data-status')
          $$('.bd-tasks-wisection', host).forEach(function (s) { s.hidden = mode === 'unlinked' || mode === 'blocked' })
          $$('.bd-tasks-unlinked', host).forEach(function (u) { u.hidden = mode !== 'unlinked' && mode !== 'blocked' })
          if (mode === 'doing') { $$('.bd-tasks-wisection', host).forEach(function (s) { s.hidden = false }) }
        })
      })
      // 下拉：大任务 / 线
      var wiSel = $('#bd-tasks-wi-select'); if (wiSel && wiSel.options.length === 1) items.forEach(function (w) { var o = document.createElement('option'); o.value = w.id; o.textContent = w.title; wiSel.appendChild(o) })
      var lnSel = $('#bd-tasks-line-select'); if (lnSel && lnSel.options.length === 1) byLine.forEach(function (b) { var o = document.createElement('option'); o.value = b.line; o.textContent = b.line; lnSel.appendChild(o) })
      if (wiSel) wiSel.onchange = function () { var v = wiSel.value; $$('.bd-tasks-wisection', host).forEach(function (s) { s.hidden = v ? s.getAttribute('data-wi') !== v : false }) }
      if (lnSel) lnSel.onchange = function () { var v = lnSel.value; $$('.bd-tasks-group', host).forEach(function (g) { g.hidden = v ? g.textContent.indexOf(v) < 0 : false }) }
      var hasl3 = $('#bd-tasks-hasl3'); if (hasl3) hasl3.onchange = function () { $$('.bd-tasks-wisection', host).forEach(function (s) { s.hidden = hasl3.checked ? s.getAttribute('data-l3') !== '1' : false }) }
      var reset = $('#bd-tasks-reset'); if (reset) reset.onclick = function () { $$('.bd-tasks-wisection', host).forEach(function (s) { s.hidden = false }); if (wiSel) wiSel.value = ''; if (lnSel) lnSel.value = ''; if (hasl3) hasl3.checked = false; $$('.bd-tasks-unlinked', host).forEach(function (u) { u.hidden = false }); $$('.bd-tasks-wisection', host).forEach(function (s) { s.hidden = false }) }
    }
    fetch('/api/work-items', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null }).then(function (j) {
      // demo：惰性构造示例；默认：只认 available:true 的 items，否则空数组（下拉只剩「全部大任务」）
      var items = demo ? demoWorkItems() : ((j && j.available && Array.isArray(j.items)) ? j.items : [])
      draw(items)
    }).catch(function () { draw(demo ? demoWorkItems() : []) })
  }

  function renderPlaceholders(data) {
    var g = (data && data.teamGoal) || {}
    var goal = $('#bd-ov-goal-body')
    if (goal) goal.innerHTML = g.objective
      ? '<p class="bd-ov-goal-obj">' + esc(g.objective) + '</p>' +
        (g.intro ? '<p class="bd-ov-prose">' + esc(g.intro) + '</p>' : '<p class="bd-empty">简介' + window.BD2Gap.reason('D8') + '（TEAM.md）</p>') +
        '<div class="bd-ov-goal-meta"><span><span class="bd-ov-k">来源</span>TEAM.md</span>' +
        '<span><span class="bd-ov-k">数据时刻</span><span class="num">' + esc(data && (data.generatedAt || data.snapshotAt) ? new Date(data.generatedAt || data.snapshotAt).toLocaleString('zh-CN', { hour12: false }) : window.BD2Gap.reason('D8')) + '</span></span></div>'
      : '<p class="bd-empty">目标' + window.BD2Gap.reason('D8') + '（TEAM.md）</p>'
    var plan = $('#bd-ov-plan-body')
    var sub = $('#bd-ov-plan-sub')
    var items = parsePlan(g.plan)
    if (sub) sub.textContent = items.length ? ('teamGoal.plan · ' + items.length + ' 步') : 'teamGoal.plan'
    if (plan) plan.innerHTML = items.length
      ? '<ol class="bd-ov-plan">' + items.map(function (it, i) {
          return '<li class="bd-ov-plan-row"><span class="bd-ov-plan-no" aria-hidden="true">' + (i + 1) + '</span><div class="bd-ov-plan-main"><b>' + esc(it.title) + '</b><span class="bd-ov-plan-desc">' + esc(it.desc) + '</span></div></li>'
        }).join('') + '</ol>'
      : '<p class="bd-empty">计划' + window.BD2Gap.reason('D4') + '（TEAM.md 规划）</p>'
    var team = $('#bd-ov-team')
    if (team) team.textContent = (data && data.teamName) || ''
    renderWorkflow(data)
    renderRhythm(data)
    renderL15(data)
    renderRuntime(data)
    renderOrg(data)
    renderTasks(data)
    if (window.BD2Data) window.BD2Data.render(data)
    if (window.BD2Cost) window.BD2Cost.render(data)
  }
  function render(data) { renderHeader(data); renderPlaceholders(data) }
  function load() {
    if (state.loading) return
    state.loading = true
    fetch('/api/health', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null }).then(function (h) { if (h && h.version) { state.version = h.version; renderHeader(state.live) } }).catch(function () {})
    fetch('/api/live', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('live ' + r.status)
      return r.json()
    }).then(function (data) { clearError(); if (!data || data.available === false) { degradeAll("数据不可得"); } else { render(data) } }).catch(function (e) { degradeAll("数据不可得"); showError('数据不可得：' + String(e && e.message || e) + '（只读，不伪造）'); var t = $('#bd-data-time'); if (t) t.textContent = window.BD2Gap.reason('D8') }).then(function () { state.loading = false })
  }
  function startAuto() {
    var sel = $('#bd-period'); var ms = parseInt((sel && sel.value) || '30000', 10)
    if (state.timer) clearInterval(state.timer)
    state.timer = setInterval(load, ms)
  }
  function stopAuto() { if (state.timer) { clearInterval(state.timer); state.timer = null } }
  function openDrawer(title, html) {
    var d = $('#bd-drawer'); if (!d) return
    $('#drawer-title').textContent = title
    $('#drawer-body').innerHTML = html
    d.hidden = false; d.setAttribute('aria-hidden', 'false')
  }
  function closeDrawer() { var d = $('#bd-drawer'); if (d) { d.hidden = true; d.setAttribute('aria-hidden', 'true') } }
  window.bdOpenDrawer = openDrawer
  window.bdCloseDrawer = closeDrawer
  function applyDemoChrome() {
    var demo = demoOn()
    // 0.14.2 C3.1：页面级横幅（首屏）。HTML 若未提供则由核心脚本兜底创建，避免依赖页面外壳改动。
    var banner = document.getElementById('bd-demo-banner')
    if (!banner) {
      banner = document.createElement('div')
      banner.id = 'bd-demo-banner'
      banner.textContent = '示例数据（非真实）'
      if (document.body && document.body.firstChild) document.body.insertBefore(banner, document.body.firstChild)
      else if (document.body) document.body.appendChild(banner)
    }
    banner.className = 'bd-demo-note bd-demo-banner'
    banner.hidden = !demo
    var badge = document.getElementById('bd-ov-l15-badge'); if (badge) badge.hidden = !demo
    var sub = document.getElementById('bd-ov-l15-sub')
    if (sub) sub.textContent = demo ? '用户意图 · 示例 · 待 0.13 契约' : '用户意图 · 契约未实现（D1）'
  }
  function install() {
    applyDemoChrome()
    $$('.bd-tab').forEach(function (b) { b.addEventListener('click', function () { setView(b.getAttribute('data-view')) }) })
    var refresh = $('#bd-refresh'); if (refresh) refresh.addEventListener('click', load)
    var auto = $('#bd-auto'); if (auto) auto.addEventListener('click', function () { var on = auto.getAttribute('aria-pressed') !== 'true'; auto.setAttribute('aria-pressed', String(on)); if (on) startAuto(); else stopAuto() })
    var period = $('#bd-period'); if (period) period.addEventListener('change', function () { if (state.timer) startAuto() })
    var density = $('#bd-density'); if (density) density.addEventListener('click', function () { var on = density.getAttribute('aria-pressed') !== 'true'; density.setAttribute('aria-pressed', String(on)); document.documentElement.setAttribute('data-density', on ? 'compact' : 'comfortable') })
    var close = $('#bd-drawer-close'); if (close) close.addEventListener('click', closeDrawer)
    var qv = (new URLSearchParams(location.search).get('view') || '').trim(); if (['overview','org','tasks','data','cost'].indexOf(qv) >= 0) setView(qv); else setView('overview')
    load()
    startAuto()
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install); else install()
})()
