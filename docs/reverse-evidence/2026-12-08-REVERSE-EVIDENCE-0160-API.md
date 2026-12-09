# 反向证据：0.16.0 C（/api/status 只读状态 API）

- 日期：2026-12-08（0.16.0 施工期，分支 p9/0.16.0）
- 判据文件：`test/w22-api-status.test.js`（J-API-a..d）；反向开关 `DSH_API_STATUS_REVERSE=1|2|3`（默认关闭）

## 正向实测（2026-12-08 21:58）

```
node --test test/w22-api-status.test.js ⇒ 4 tests / pass 4 / fail 0 rc=0
J-API-a 实测：{"ok":200,"single":200,"unknown":404,"post":405}
J-API-b 实测：reasons=["process-local-unavailable","persistence-unavailable"]；unavailable 覆盖 lines[].live/materialized/activity/cwd/workspaceId
J-API-c 实测：{"lifecycle":"active","generation":3,"sessionId":"sess-c","prev":["sess-b","sess-a"]}（与 store 真值一致）
J-API-d 实测：{"newFiles":[],"mtimeSame":true,"rows":1}（请求前后 DB mtime/行数不变，无新业务文件）
```

## 三条反向（各红在登记锚）

| 模式 | 变异 | 实测红原文 |
|---|---|---|
| 1 | live 面返回伪值 false | `J-API-b：live 必须 null（不许伪值）；实际={"value":false,"reason":"process-local-unavailable"}` |
| 2 | 请求路径写库（PRAGMA user_version） | `J-API-d：lines.db mtime 不得变（反向 2 写库即红）` |
| 3 | 放行非 GET | `J-API-a：非 GET 必须 405（反向 3 放行即红）；实际=200` |

## 口径

1. 进程内面（live/materialized/activity）与持久层面（cwd/workspaceId）在 board-server 独立进程不可达 ⇒ 一律 `{value:null, reason}`，并在 `unavailable[]` 汇总；reason 词表固定两个。
2. 只读实证（A2）：请求前后拍「目录文件清单 + mtime/size」；唯一允许变化的是 SQLite WAL 共享内存件 `lines.db-shm/-wal`（只读打开 WAL 库必然生成、不含业务数据），其余新文件一律红；`lines.db` 自身 mtime/size/行数必须不变。
3. DB 面（lifecycle/generation/sessionId/previousSessionIds）与 store 真值逐字段一致（J-API-c）。
4. 非 GET 的 405 沿用既有全局守卫（body `{error:'read-only'}`，与契约 §5.1 的 `method-not-allowed` 措辞不同但语义一致，已在 PROTOCOL 记录）。

## J-S3 补强（契约 §5.1 故障态不猜）

- 正向实测：DB 不存在 ⇒ `503 {"available":false,"error":"lines.db not found"}`，且响应体**无 lines 字段**（不编造空快照冒充成功）。
- 反向 4（`DSH_API_STATUS_REVERSE=4` 故障态编造 200 空快照）⇒ 红原文：`J-API-e：DB 不存在必须 503（不许 200）；实际=200 body={"schemaVersion":1,"readOnly":true,…}`。
- 口径：故障态要么明确 503 + error，要么明确 available:false；不许用「200 + 空数组」把「读不到」伪装成「就是空」。

## B/C/E 补强（Lead 22:24 裁决）

| 项 | 正向实测 | 反向（红原文） |
|---|---|---|
| B lines[] pending/lease/counts 给真值 | J-API-c 实测 pending=2、lease={instanceId:inst,expiresAt:…}、counts 含 queued≥2 | `DSH_API_STATUS_REVERSE=5`（pending 恒 0）⇒ `J-API-c：pending 必须是该线 queued+claimed 真值（反向 5 恒 0 即红）；实际=0` |
| C 非 GET 405 body 按契约 | J-API-a post=405 | （随 J-API-a） |
| E 2s 超时 503 | 注入 2500ms 延迟 ⇒ J-API-e 实测 `{"error":"timeout"}` | `DSH_API_STATUS_TIMEOUT_REVERSE=1`（去掉超时）⇒ `J-API-e：计算超 2s 必须 503；实际=200 body={"schemaVersion":1,…}` |

口径：延迟注入点必须在 work 内部（若在 race 之前 await，work 早已完成 ⇒ 永远拿到快照，测不到超时）——本次施工踩过并修正。
