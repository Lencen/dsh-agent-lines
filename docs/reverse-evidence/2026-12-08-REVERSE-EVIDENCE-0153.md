# 反向证据：0.15.3 三项判据（C22 去重 / rebind hint / chrome 锁路径）

- 日期：2026-12-08（0.15.3 施工期，分支 p9/0.15.3）
- 判据文件：`test/w12-doc.test.js`（R-C22-a/b）、`test/w17-rebind-hint.test.js`（G-RB-a/b/c + 反向 1/2）、`test/w18-chrome-lock-env.test.js`（G-LOCK-a/b + 反向 1/2）

## 一、C22 README 行/段去重（docs 门禁新判据）

| 项 | 内容 |
|---|---|
| 正向 | `DOCS_CONSISTENCY: PASS_WITH_SKIPS (28 checks, 2 skipped)`；`PASS C22 README line/section dedup (README ×2；重复=0 或已白名单登记 2)` |
| 反向 a | 在 README 尾部插一行已有 blockquote ⇒ 红原文：`README.md:3,773 重复 2 次: > **给 agent：第一次用先读 [docs/AI-USAGE.md](docs/AI-USAGE.md)**…` |
| 反向 b | 清空白名单 ⇒ 真实重复必红，红原文：`README.md:16,510,512,514 重复 4 次: > ; README.en.md:16,484,486,488 重复 4 次: >` |

## 二、rebind hint / line_status recoverable（0.15.3 第 2 项）

| 项 | 内容 |
|---|---|
| 正向 | `node --test test/w17-rebind-hint.test.js` ⇒ 3 pass / 0 fail（G-RB-a/b/c） |
| 反向 1（删 hint） | 红原文：`G-RB-a：hint 必须存在于实现中（反向 1 删掉即红）；实际={"hintPresent":false,"rebindHint":true}` |
| 反向 2（recoverable 恒 false） | 红原文：`G-RB-b：recoverable 不得恒 false（反向 2 即此形态）；实际=false` |

## 三、chrome 锁路径 env 覆写（0.15.3 第 3 项）

| 项 | 内容 |
|---|---|
| 正向 | `node --test test/w18-chrome-lock-env.test.js` ⇒ 2 pass（G-LOCK-a 同源、G-LOCK-b env 生效） |
| 反向 1（删 env 分支） | 红原文：`G-LOCK-a：门禁必须读 env（反向 1 删掉即红）` |
| 反向 2（默认改写死 /tmp） | 红原文：`G-LOCK-a：默认必须仍是 tmpdir()+文件名（反向 2 改写死即红）` |
| env 生效实测 | `DSH_EMPTY_STATE_CHROME_LOCK=/tmp/w18-custom.lock node --test --test-name-pattern='F15 \|F16 ' …` ⇒ `ok 1 F15` / `ok 2 F16` |

## 四、发布态自适应（0.15.3 首项）

| 项 | 内容 |
|---|---|
| 待发布态 | P4-2 / R-C15 / R-C21 三例绿；R-C15 红原文（故意写错版本）：`README.md: 0.0.1（expect 0.15.2——0.15.3 待发布，当前发布仍是上一个已发布版本）`；R-C21 红原文：`未登记: C14d npm truth (registry 对账已发布声明)` |
| 已发布态副本 | P6-1 断言 C15/C21/C14d 三条门禁判据绿（**只这三条**）；实测 `C15 README current release matches declared state (0.15.3)`、`C21 待发布豁免已登记 expected-skips.json（非待发布期，无需登记）`。R-C21 已发布态的自适应由本笔返工覆盖（见下方「R-C21 反档两态」） |
| 状态词反向 | P6-2（只翻 CHANGELOG 不改 README）⇒ 红原文：`README.md: 0.15.2（expect 0.15.3）; README.en.md: 0.15.2（expect 0.15.3）` |

### R-C21 反档两态（0.15.3 再返工，同笔）

- 待发布态反档：副本删 C14d 登记 ⇒ `C21` 红「未登记: C14d npm truth (registry 对账已发布声明)」，同时 `C14d` 落 `UNVERIFIED (缺对象:白名单登记…)`。
- 已发布态反档：副本把 CHANGELOG 中英节头翻回待发布但**不登记**豁免 ⇒ `C21` 红「未登记: C14d npm truth…」，且 `C14d` 判「待发布豁免失效：registry latest 已是 0.15.3，但 CHANGELOG 仍标「2026-12-08，待发布」」（比 UNVERIFIED 更强，绝不落回 SKIP-EXPECTED）。
- `R-C21-b` 在已发布态 `t.skip('已发布态由 R-C21 反档覆盖…')`（写明原因，不假绿）。
- 两态 rc 现取：待发布 w12 `24/23/0/1` rc=0、docs `28 checks, 2 skipped` rc=0；已发布副本 w12 `24/20/0/4` rc=0、docs `28 checks, 1 skipped` rc=0。

## 引用

- 台账：`criteria/mechanism-ledger.json` → `m-docs-dedup` / `m-rebind-hint` / `m-chrome-lock-env`
- 全链：`flock /media/xiaoqi/数据/tmp-work/fulltest.lock -c "npm test"` ⇒ rc=0，410/406/0/4
