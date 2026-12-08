/**
 * w14（B3 0.15.2 G9″）团队技能归档——插件侧判据与反向。
 *
 * 口径（PLAN §4 G9″）：skills/ 作为团队目录第七点五节，命名 skills/<topic>.md；
 * 状态词 ok | dir-missing（节缺失）| empty（空集）| read-error，空态按 P1 口径记「未采集」，不许 0 条全绿。
 *
 * 正向：node --test test/w14-skills-archive.test.js
 *   G-G9-a 落一份技能文件 ⇒ status=ok、collected=true、看板字段可见（skills[] 长度 1）；
 *   G-G9-b 目录缺失 ⇒ status=dir-missing 且 missing=['skills/']（不得静默空数组冒充「查过了没有」）；
 *   G-G9-c 空集 ⇒ status=empty、collected=false（未采集，不算全绿）。
 * 反向：DSH_SKILLS_ARCHIVE_REVERSE=1 node --test test/w14-skills-archive.test.js
 *   R-G9 把空目录映射成 [] 且判 PASS（status=ok/collected=true）⇒ G-G9-c 必红（其余两条仍绿）。
 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadSkillArchive } from '../lib/team-workspace.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const reverseMode = process.env.DSH_SKILLS_ARCHIVE_REVERSE || ''
const childMode = process.env.DSH_W14_CHILD || ''
const tmpDirs = []

const REQUIRED_MOUNT = '/media/xiaoqi/数据'
function assertExternalDiskMounted(base) {
  // 反向副本只许落外置盘：未挂载时 mkdirSync 会静默落到系统盘（平台硬规则：未挂载即失败、禁止回落）
  if (!String(base).startsWith(REQUIRED_MOUNT)) { console.error('FATAL 副本基址不是外置盘: ' + base); process.exit(1) }
  const points = readFileSync('/proc/mounts', 'utf8').split('\n').map((l) => l.split(' ')[1])
  if (!points.includes(REQUIRED_MOUNT)) { console.error('FATAL 外置盘未挂载: ' + REQUIRED_MOUNT); process.exit(1) }
}
const LOCAL_TMP = process.env.DSH_TEST_TMP_LOCAL || '/home/xiaoqi/.cache/dsh-test-tmp'
function newLocalDir(prefix) {
  mkdirSync(LOCAL_TMP, { recursive: true })
  const dir = mkdtempSync(join(LOCAL_TMP, prefix))
  tmpDirs.push(dir)
  return dir
}
after(() => {
  for (const dir of tmpDirs) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch (error) { console.error('W14 清理兜底（非判据）: ' + dir + ' -> ' + String(error && error.code || error)) }
  }
})

function makeTeam(withSkills) {
  const root = newLocalDir('w14-team-')
  if (withSkills === 'dir') mkdirSync(join(root, 'skills'), { recursive: true })
  if (withSkills === 'file' || withSkills === 'two') {
    mkdirSync(join(root, 'skills'), { recursive: true })
    writeFileSync(join(root, 'skills', 'release-cutover.md'), '# 发布切流\n\n步骤：对齐三环境 → 出包 → publish → 切流。\n')
    if (withSkills === 'two') writeFileSync(join(root, 'skills', 'incident-rollback.md'), '# 事故回滚\n\n回滚版本树 → 复跑门禁。\n')
  }
  return root
}

test('G-G9-a 落一份技能文件 ⇒ status=ok、collected=true、skills[] 可见（看板字段有值）', () => {
  const root = makeTeam('file')
  const sk = loadSkillArchive({ teamRoot: root })
  assert.equal(sk.status, 'ok', 'G-G9-a：有技能文件必须 status=ok；实际=' + JSON.stringify(sk.status))
  assert.equal(sk.collected, true, 'G-G9-a：collected 必须为 true（有数据才算采集到）')
  assert.equal(sk.skills.length, 1, 'G-G9-a：skills[] 长度必须 1；实际=' + JSON.stringify(sk.skills))
  assert.equal(sk.skills[0].source, 'skills/release-cutover.md', 'G-G9-a：source 必须是 skills/<topic>.md 形态')
  assert.equal(sk.skills[0].status, 'ok', 'G-G9-a：单文件状态 ok')
  assert.ok(String(sk.skills[0].bytes) !== 'null' && Number(sk.skills[0].bytes) > 0, 'G-G9-a：必须给出字节数（看板可见字段）')
  const two = loadSkillArchive({ teamRoot: makeTeam('two') })
  assert.equal(two.skills.length, 2, 'G-G9-a：两份技能文件必须都列出')
})

test('G-G9-b 目录缺失 ⇒ status=dir-missing 且 missing 点名 skills/（不得静默空数组冒充查过）', () => {
  const root = makeTeam('none')
  const sk = loadSkillArchive({ teamRoot: root })
  assert.equal(sk.status, 'dir-missing', 'G-G9-b：缺 skills/ 必须 status=dir-missing；实际=' + JSON.stringify(sk.status))
  assert.equal(sk.collected, false, 'G-G9-b：缺节不得 collected=true')
  assert.deepEqual(sk.skills, [], 'G-G9-b：缺节时 skills 允许为空数组，但必须靠 status/missing 区分「没查」与「查了没有」')
  assert.deepEqual(sk.missing, ['skills/'], 'G-G9-b：missing 必须点名 skills/；实际=' + JSON.stringify(sk.missing))
  assert.match(String(sk.reason || ''), /技能归档节缺失/, 'G-G9-b：reason 必须写明缺节；实际=' + String(sk.reason))
  // teamRoot 缺失（未启用团队目录）同族：不得抛错、不得当 ok
  const none = loadSkillArchive({ teamRoot: null })
  assert.equal(none.enabled, false, 'G-G9-b：无 teamRoot 时 enabled=false')
  assert.equal(none.status, 'dir-missing', 'G-G9-b：无 teamRoot 也要是 dir-missing 族（不是 ok）')
})

test('G-G9-c 空集 ⇒ status=empty、collected=false（未采集，不算 0 条全绿）', () => {
  const root = makeTeam('dir')
  const sk = loadSkillArchive({ teamRoot: root })
  assert.equal(sk.status, 'empty', 'G-G9-c：空目录必须 status=empty；实际=' + JSON.stringify(sk.status))
  assert.equal(sk.collected, false, 'G-G9-c：空集不得 collected=true（空=未采集，不是全绿）')
  assert.deepEqual(sk.skills, [], 'G-G9-c：空集 skills=[]')
  assert.match(String(sk.reason || ''), /未采集/, 'G-G9-c：reason 必须含「未采集」（P1 同一词表）；实际=' + String(sk.reason))
})

test('G-G9-d 看板接线：/api/live.teamWorkspace.skills 透传且总览有「技能归档」KPI（空态走 BD2Gap 机检节点）', () => {
  const server = readFileSync(join(ROOT, 'lib', 'board-server.js'), 'utf8')
  assert.match(server, /teamWorkspace: \{ enabled: workspace\.enabled, root: workspace\.root \?\? null, skills: workspace\.skills \?\? null/, 'G-G9-d：board-server 必须透传 skills')
  const core = readFileSync(join(ROOT, 'web', 'vendor', 'board2-core.js'), 'utf8')
  assert.match(core, /ovKpi\('技能归档'/, 'G-G9-d：总览必须有「技能归档」KPI')
  assert.match(core, /window\.BD2Gap\.auto\('D2', '技能归档'/, 'G-G9-d：空态必须走 BD2Gap 机检节点（禁裸未采集，E1.5）')
  assert.doesNotMatch(core, /技能归档[^\n]*\|\| 0/, 'G-G9-d：不得用 0 兜底冒充「0 份技能」')
})

// ---------------------------------------------------------------- 反向 R-G9
const REVERSE_ANCHOR = "  return { enabled: true, root, dir, status: collected ? 'ok' : 'empty', collected, skills, missing: [], reason: collected ? null : '技能归档为空（未采集）' }"

function copyTree(dir) {
  cpSync(ROOT, dir, { recursive: true, dereference: true, filter: (src) => !/[/\\](node_modules|\.git)([/\\]|$)/.test(src) })
}

test('R-G9 反向：把空目录映射成 [] 且判 PASS（status=ok/collected=true）⇒ G-G9-c 必红', { timeout: 600_000 }, (t) => {
  if (childMode !== '') return t.skip('子进程内不再跑反向（防递归）')
  if (reverseMode === '') return t.skip('未设置 DSH_SKILLS_ARCHIVE_REVERSE=1（正向跑不带反向）')
  const base = process.env.DSH_TEST_TMP_EXT || '/media/xiaoqi/数据/tmp-work'
  assertExternalDiskMounted(base)
  const dir = mkdtempSync(join(base, 'w14-rev-'))
  tmpDirs.push(dir)
  copyTree(dir)
  const p = join(dir, 'lib', 'team-workspace.js')
  const src = readFileSync(p, 'utf8')
  assert.equal(src.split(REVERSE_ANCHOR).length - 1, 1, 'R-G9 反向锚必须唯一命中 lib/team-workspace.js')
  writeFileSync(p, src.replace(REVERSE_ANCHOR, "  return { enabled: true, root, dir, status: 'ok', collected: true, skills, missing: [], reason: null }  // R-G9：空集也当 PASS"))
  const env = { ...process.env, DSH_W14_CHILD: '1' }
  delete env.DSH_SKILLS_ARCHIVE_REVERSE
  delete env.NODE_TEST_CONTEXT
  delete env.NODE_OPTIONS
  const r = spawnSync('node', ['--test', 'test/w14-skills-archive.test.js'], { cwd: dir, encoding: 'utf8', timeout: 300_000, env })
  const out = String(r.stdout || '') + String(r.stderr || '')
  const failed = []
  for (const ln of out.split('\n')) {
    const m = ln.match(/^not ok \d+ - (G-G9-[a-z]|G-G9-d)/)
    if (m) failed.push(m[1])
  }
  assert.notEqual(r.status, 0, 'R-G9：变异后子进程必须 rc!=0；尾巴=' + out.slice(-400))
  assert.deepEqual([...new Set(failed)].sort(), ['G-G9-c'], 'R-G9：只有 G-G9-c 应红（空集装绿被咬），其余三条仍绿；实际=' + JSON.stringify([...new Set(failed)]))
})
