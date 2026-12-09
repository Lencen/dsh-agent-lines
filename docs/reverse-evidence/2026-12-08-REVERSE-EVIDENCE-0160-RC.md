# 反向证据：0.16.0 ① line_recover（七级阶梯 / 四值 action / blocked / workspace）

- 日期：2026-12-08（0.16.0 施工期，分支 p9/0.16.0）
- 判据文件：`test/w21-line-recover.test.js`（J-RC-a..f + 四反向）；反向开关 `DSH_RECOVER_REVERSE=1|2|3|4`（产品代码内，默认关闭）

## 正向实测（2026-12-08 21:26）

```
node --test test/w21-line-recover.test.js ⇒ # pass 6 / # fail 0 / rc=0
J-RC-a 实测：{"action":"none","contextPreserved":true}
J-RC-b 实测：{"action":"rebound","sessionId":"sess-on-disk","contextPreserved":true}
J-RC-c 实测：{"action":"none","blocked":"restart-not-allowed"}
J-RC-d 实测：{"action":"restarted","contextPreserved":false,"needsHandoff":true,"workspace":{"attached":false,"workspaceId":null}}
```

## 四条反向（各红在登记锚）

| 模式 | 变异 | 实测红原文 |
|---|---|---|
| 1 | 跳过「醒着且持租约」阶梯 | `J-RC-a：none 不该有 blocked`（实际 `'restart-not-allowed'`） |
| 2 | 跳过「本行 Session 在盘」阶梯 | `J-RC-b：盘上 Session 必须 rebound；实际={"action":"none",…}` |
| 3 | 未授权时改为抛错 | `reverse: restart-not-allowed simulated as throw`（`LINE_LEASE_HELD`，J-RC-c 必红） |
| 4 | `restarted` 时 needsHandoff 恒 false | `J-RC-d：restart 必须提示需交接（反向 4 恒 false 即红）` |

## 口径

1. 阶梯顺序固定：醒着持租约 → 休眠 wake → 本行 Session 在盘 → 上一代在盘 → 只能重建（未授权返回 blocked；授权则 restart+归组）。
2. 未授权**不抛错**（抛错会被调用方当「恢复失败」重试）；`blocked:'restart-not-allowed'` 是本字段唯一取值。
3. ④b 实测「workspace.attached:false + workspaceId:null」——取不到旧 cwd 时明确不归组，**不伪造**。
4. ④c 通知文案分叉：绑回既有 Session 说「context preserved」，重建说「context NOT inherited; hand off …」。
