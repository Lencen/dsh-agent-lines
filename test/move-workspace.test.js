import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { LineStore } from '../lib/store.js'

// W9 / tool:line_move_workspace —— 0.14.4 零迁移口径：不改 lib/，只把「已实现」的校验与可观测面钉住。
//
// 正向：node --test test/move-workspace.test.js
// 反向（在临时副本上改 lib/index.js，仓库零改动）：
//   DSH_MIGRATION_REVERSE=2 node --test test/move-workspace.test.js
//
// 工作单 W9-(iv) 要求「失败后工作区回到原位并留 line_events 事件」。现取 lib/index.js:275-288：
//   - moveLineWorkspace 只调用 target.attachSession；attach 抛错即 WORKSPACE_ATTACH_FAILED；
//   - 没有任何回滚点，也没有写 line_events（成功/失败都没有）。
// 因此「留 line_events 事件」这条必须改 lib 才能成立 -> 按红线不修实现，登记为 0.14.4 不可满足，
// 建议归 0.14.5；本文件只把可判的部分（校验、失败可见、失败后工作区未被改动、成功时绑定变化）
// 写成绿判据，并用两条「现状证据」用例把缺口钉成可复跑的实测，不冒充已完成。
//
// 指定的反向「去掉回滚点 -> (iv) 必红」在本实现上不可执行（没有回滚点可删）。这里用等价强度的
// R-2 反向：把 attach 失败吞掉、不再抛 WORKSPACE_ATTACH_FAILED -> 失败可见性用例必红。
const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const reverseMode = process.env.DSH_MIGRATION_REVERSE || ''
const tmpDirs = []

const AGENT = 'agent-move'
const LINES = [
  { label: 'manager', sessionId: 'sess-manager', role: '负责人' },
  { label: 'worker', sessionId: 'sess-worker', role: '执行' },
]

const REVERSE_MUTATIONS = {
  2: {
    name: 'R-2 line_move_workspace 吞掉 attach 失败（不再抛 WORKSPACE_ATTACH_FAILED）',
    expect: 'W9 失败可见性：吞掉 attach 失败后，失败可见性判据必须红（至少 1 条断言失败）',
    from: [
      '    } catch (error) {',
      "      throw new LineError('WORKSPACE_ATTACH_FAILED', \`Cannot attach \${row.session_id} to \${target.path}: \${error?.message ?? String(error)}\`, {",
      '        line: label, sessionId: row.session_id, workspaceId: target.id, path: target.path,',
      '      })',
      '    }',
    ].join(String.fromCharCode(10)),
    to: [
      '    } catch (error) {',
      "      // R-2 变异：失败不再抛错（失败被吞掉）",
      "      return { line: label, sessionId: row.session_id, workspaceId: target.id, path: target.path, attached: false, attachError: String(error?.message ?? String(error)) }",
      '    }',
    ].join(String.fromCharCode(10)),
  },
}
function tmpBase() {
  return process.env.DSH_PLUGIN_HARNESS_TMP || tmpdir()
}

// S10 挂载守卫（fail-closed）：DSH_PLUGIN_HARNESS_TMP 若指外置盘，未挂载时 mkdirSync 会静默落系统盘。
const REQUIRED_MOUNT = '/media/xiaoqi/数据'
function assertExternalDiskMounted(base) {
  // 非 /media 基址不覆盖：本件默认基址是本地 tmp（DB 不允许落 FUSE），只守「基址指 /media 而未挂载」这一种。
  // （QA 14:51 指出：把「所有入参都必须 exit(1)」当标准是误判；守的是调用点的非法基址，不是全部路径。）
  if (!String(base).startsWith('/media/')) return
  // 例：/mnt/not-mounted 也会被判「挂载了」，所以排除根挂载点 '/' 后按目标挂载点精确比对
  const points = readFileSync('/proc/mounts', 'utf8').split('\n')
    .map((line) => line.split(' ')[1])
    .filter((mp) => typeof mp === 'string' && mp.length > 0 && mp !== '/')
  if (!points.includes(REQUIRED_MOUNT)) {
    console.error('FATAL 外置盘未挂载: ' + REQUIRED_MOUNT + '（/proc/mounts 中无该挂载点）')
    console.error('       拒绝把副本写到系统盘，fail-closed 退出（先 . scripts/lib/ext-disk-guard.sh）')
    process.exit(1)
  }
}

function newDir() {
  assertExternalDiskMounted(tmpBase())
  const dir = mkdtempSync(join(tmpBase(), 'dsh-move-workspace-'))
  tmpDirs.push(dir)
  return dir
}

async function loadHarnessFactory() {
  if (reverseMode === '') return (await import('../scripts/lib/plugin-harness.mjs')).createPluginHarness
  const mutation = REVERSE_MUTATIONS[reverseMode]
  assert.ok(mutation, '未知的 DSH_MIGRATION_REVERSE=' + reverseMode + '（本文件只认 2）')
  const dir = newDir()
  cpSync(join(root, 'lib'), join(dir, 'lib'), { recursive: true })
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true })
  cpSync(join(root, 'scripts', 'lib', 'plugin-harness.mjs'), join(dir, 'scripts', 'lib', 'plugin-harness.mjs'))
  const file = join(dir, 'lib', 'index.js')
  const source = readFileSync(file, 'utf8')
  assert.equal(source.split(mutation.from).length - 1, 1, '反向变异点（' + mutation.name + '）未唯一命中')
  writeFileSync(file, source.replace(mutation.from, mutation.to))
  return (await import(pathToFileURL(join(dir, 'scripts', 'lib', 'plugin-harness.mjs')).href)).createPluginHarness
}

const createPluginHarness = await loadHarnessFactory()

after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

/** 假 workspace 记录：记录 attachSession 调用；reject 模拟 DSH 拒绝；mutateBeforeThrow 模拟「先改后抛」。 */
function workspaceRecord(id, path, { reject = null, mutateBeforeThrow = false } = {}) {
  const record = {
    id,
    path,
    sessions: [],
    attachCalls: [],
    async attachSession(sessionId) {
      const sid = String(sessionId)
      record.attachCalls.push(sid)
      if (mutateBeforeThrow) { record.sessions.push(sid); throw new Error('harness: partial attach') }
      if (reject !== null) throw new Error(reject)
      record.sessions.push(sid)
      return { id, path, sessionId: sid }
    },
  }
  return record
}

function workspaceRegistry(workspaces) {
  return {
    get(id) { return workspaces.find(workspace => workspace.id === id) },
    async resolveByPath(path) { return workspaces.find(workspace => workspace.path === path) },
  }
}

async function boot(workspaces) {
  const harness = createPluginHarness({
    agentId: AGENT,
    lines: LINES,
    liveSessions: ['sess-manager'],
    workspaceRegistry: workspaceRegistry(workspaces),
    tmpBase: tmpBase(),
  })
  await harness.activate({ transport: 'sqlite', instanceId: 'inst-move', allowCreate: true })
  return harness
}

function move(harness, workspace, callerSession = 'sess-manager') {
  return harness.tools.invoke(
    'line_move_workspace',
    { line: 'worker', workspace },
    { agent: harness.agentFor(callerSession) },
  )
}

function lineEventsOf(dbPath) {
  const store = new LineStore(dbPath)
  try {
    return store.lineEvents({ agentId: AGENT, line: 'worker', limit: 50 })
  } finally {
    store.close()
  }
}

test('line_move_workspace 成功路径：attach 绑定变化 + 返回值形状', async () => {
  const workspace = workspaceRecord('ws-ok', '/media/xiaoqi/数据/tmp-work/ws-ok')
  const harness = await boot([workspace])
  try {
    const result = await move(harness, 'ws-ok')
    assert.equal(result.line, 'worker', '返回值 line 必须是 worker')
    assert.equal(result.sessionId, 'sess-worker', '返回值 sessionId 必须是该线的 Session')
    assert.equal(result.workspaceId, 'ws-ok', '返回值 workspaceId 必须是目标工作区')
    assert.equal(result.path, '/media/xiaoqi/数据/tmp-work/ws-ok', '返回值 path 必须是目标工作区路径')
    assert.equal(result.attached, true, '成功路径 attached 必须为 true')
    assert.deepEqual(workspace.attachCalls, ['sess-worker'], 'attachSession 必须且只能拿该线的 Session 调用一次')
    assert.deepEqual(workspace.sessions, ['sess-worker'], '工作区绑定必须真的发生变化')
  } finally {
    await harness.close()
  }
})

test('line_move_workspace 校验：workspace 不存在 -> WORKSPACE_NOT_FOUND，且不调用 attach', async () => {
  const workspace = workspaceRecord('ws-known', '/media/xiaoqi/数据/tmp-work/ws-known')
  const harness = await boot([workspace])
  try {
    await assert.rejects(move(harness, 'ws-missing'), (error) => {
      assert.equal(error.code, 'WORKSPACE_NOT_FOUND', '未知 workspace 必须报 WORKSPACE_NOT_FOUND，实际=' + error.code)
      return true
    })
    assert.equal(workspace.attachCalls.length, 0, 'workspace 解析失败时不得调用 attachSession')
    assert.equal(workspace.sessions.length, 0, 'workspace 解析失败时不得产生绑定')
    const store = new LineStore(harness.dbPath)
    try {
      assert.equal(store.getLine(AGENT, 'worker').session_id, 'sess-worker', '失败不得改线行')
    } finally {
      store.close()
    }
  } finally {
    await harness.close()
  }
})

test('line_move_workspace 失败路径：attach 拒绝 -> WORKSPACE_ATTACH_FAILED，工作区保持原状', async () => {
  const workspace = workspaceRecord('ws-reject', '/media/xiaoqi/数据/tmp-work/ws-reject', { reject: 'harness: cwd mismatch' })
  const harness = await boot([workspace])
  try {
    await assert.rejects(move(harness, 'ws-reject'), (error) => {
      assert.equal(error.code, 'WORKSPACE_ATTACH_FAILED', 'attach 拒绝必须报 WORKSPACE_ATTACH_FAILED，实际=' + error.code)
      assert.equal(error.detail?.line, 'worker', '错误 detail 必须带 line')
      assert.equal(error.detail?.sessionId, 'sess-worker', '错误 detail 必须带 sessionId')
      assert.equal(error.detail?.workspaceId, 'ws-reject', '错误 detail 必须带 workspaceId')
      assert.equal(error.detail?.path, '/media/xiaoqi/数据/tmp-work/ws-reject', '错误 detail 必须带 path')
      return true
    })
    assert.equal(workspace.sessions.length, 0, 'attach 拒绝后工作区绑定必须保持原状')
    const store = new LineStore(harness.dbPath)
    try {
      assert.equal(store.getLine(AGENT, 'worker').session_id, 'sess-worker', '失败不得改线行')
    } finally {
      store.close()
    }
  } finally {
    await harness.close()
  }
})

test('line_move_workspace 仅管理线可调用：非 manager 被拒且不调用 attach', async () => {
  const workspace = workspaceRecord('ws-guard', '/media/xiaoqi/数据/tmp-work/ws-guard')
  const harness = await boot([workspace])
  try {
    await assert.rejects(move(harness, 'ws-guard', 'sess-worker'), (error) => {
      assert.equal(error.code, 'LINE_CREATE_FORBIDDEN', '非 manager 调用必须被拒，实际=' + error.code)
      return true
    })
    assert.equal(workspace.attachCalls.length, 0, '无权限时不得调用 attachSession')
    assert.equal(workspace.sessions.length, 0, '无权限时不得产生绑定')
  } finally {
    await harness.close()
  }
})

test('W9-(iv) 现状证据（非判据）：成功迁移也不写 line_events —— 0.14.4 事件条款不可满足', async () => {
  const workspace = workspaceRecord('ws-event', '/media/xiaoqi/数据/tmp-work/ws-event')
  const harness = await boot([workspace])
  try {
    await move(harness, 'ws-event')
    const events = lineEventsOf(harness.dbPath)
    assert.equal(events.length, 0, '0.14.4 现状：line_move_workspace 成功路径不写 line_events（W9-(iv) 不可满足）')
    assert.equal(events.filter(event => event.action === 'move_workspace').length, 0, '0.14.4 现状：没有 move_workspace 事件')
  } finally {
    await harness.close()
  }
})

test('W9-(iv) 现状证据（非判据）：attach 中途抛错后无回滚点，工作区留在半迁移状态', async () => {
  const workspace = workspaceRecord('ws-half', '/media/xiaoqi/数据/tmp-work/ws-half', { mutateBeforeThrow: true })
  const harness = await boot([workspace])
  try {
    await assert.rejects(move(harness, 'ws-half'), (error) => {
      assert.equal(error.code, 'WORKSPACE_ATTACH_FAILED', '半迁移路径仍然必须把失败报出来')
      return true
    })
    assert.equal(workspace.sessions.length, 1, '0.14.4 现状：无回滚点，attach 先改后抛时工作区仍留下绑定（W9-(iv) 不可满足）')
    const events = lineEventsOf(harness.dbPath)
    assert.equal(events.length, 0, '0.14.4 现状：失败路径同样不写 line_events（无回滚留痕）')
  } finally {
    await harness.close()
  }
})

if (reverseMode === '') {
  test('W9 反向 ' + REVERSE_MUTATIONS[2].name + ' 后失败可见性判据必须红', () => {
    const { NODE_TEST_CONTEXT: _ignored, ...baseEnv } = process.env
    const result = spawnSync(process.execPath, ['--test', fileURLToPath(import.meta.url)], {
      cwd: root,
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...baseEnv, DSH_MIGRATION_REVERSE: '2' },
    })
    // S11：被信号杀（result.status === null）既不是红也不是绿 —— 显式判「不可判」，不得当成反向证据
    if (result.status === null) {
      throw new Error('[不可判] 反向子进程被信号 ' + (result.signal || 'null') + ' 终止（timeout=120000ms），本轮结论不可用')
    }
    const output = String(result.stdout ?? '') + String(result.stderr ?? '')
    assert.notEqual(result.status, 0, REVERSE_MUTATIONS[2].name + ' 竟然全绿 —— 判据对它不敏感，作废重写 ' + output)
    assert.match(output, /# fail [1-9]/, REVERSE_MUTATIONS[2].name + ' 应至少有一条断言失败 ' + output)
  })
}
