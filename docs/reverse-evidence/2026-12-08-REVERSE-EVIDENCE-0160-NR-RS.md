# 反向证据：0.16.0 ②③（needsRecovery 改名 + reasonCode 四码）

- 日期：2026-12-08（0.16.0 施工期，分支 p9/0.16.0）
- 判据文件：`test/w20-needs-recovery.test.js`（J-NR-a/b/c、J-RS-a/b/c + 四反向）
- 反向开关：`DSH_NEEDS_RECOVERY_REVERSE=1|2`（源码内存变异）；`DSH_RECOVERY_CODE_REVERSE=1|2`（产品代码内反向开关，行为面）

## 正向实测（2026-12-08 20:26）

```
node --test test/w20-needs-recovery.test.js  ⇒ # pass 6 / # fail 0 / rc=0
J-RS-a 实测：{"unbound":"session-unbound","gone":"session-gone","outOfProcess":"session-out-of-process","lease":"lease-missing"}
J-RS-b 实测：{"unbound":"session-missing","gone":"session-missing","oop":"session-missing","lease":"lease-not-held"}
```

## 四条反向（各红在登记锚）

| 模式 | 变异 | 实测红原文 |
|---|---|---|
| R-NR-1 `DSH_NEEDS_RECOVERY_REVERSE=1` | 删 `needsRecovery:true` / `deprecatedAction` | `J-NR-a：必须带 needsRecovery:true；反向 1 删掉即红` |
| R-NR-2 `=2` | 让 `action:'none'` 分支也带兼容位 | `J-NR-b：已恢复分支不得带兼容位；反向 2 即此形态` |
| R-RS-3 `DSH_RECOVERY_CODE_REVERSE=1` | 把 `session-out-of-process` 判成 `session-gone` | `J-RS-a：盘上有但不在进程 ⇒ session-out-of-process；实际="session-gone"` |
| R-RS-4 `=2` | `legacyReasonCode` 不映射（恒 `session-missing`） | `J-RS-b：lease-missing 回填 lease-not-held；实际="session-missing"` |

## 口径说明

1. 「实测」= 真改实现/真置开关、真跑判据、真解析 TAP 失败名。
2. 判定优先级 unbound > gone > out-of-process > lease-missing：空 `session_id` 必须先判 unbound（否则会当 gone 逼出重建）。
3. `lease-missing` 的 hint 明确「不要抢租约（会 `LINE_LEASE_HELD`）」——0.15.3 的 hint 在这一档也劝 rebind，是错的（J-NR-c 钉住）。
4. 兼容位只留一版（`deprecatedAction` / `legacyReasonCode`），0.17.0 删；CHANGELOG 中英各写 BREAKING 段。

## 端到端补强（QA 21:06：真跑工具拿返回体，不 mock 返回体）

- 语料：真 harness（真 store + 真工具 `line_wake`），只 mock `persistence.stat`（构造 on-disk / gone 态）。
- J-NR-e2e 正向实测：`{"action":"needsRecovery","needsRecovery":true,"deprecatedAction":"needsRestart","reasonCode":"lease-missing","legacy":"lease-not-held"}`；醒着分支（manager）实测 `action:'none'` 且 `needsRecovery`/`deprecatedAction` 均为 undefined。
- J-RS-e2e 正向实测：`{"unbound":["session-unbound","session-missing"],"gone":["session-gone","session-missing"],"oop":["session-out-of-process","session-missing"],"lease":["lease-missing","lease-not-held"]}`；hint 分叉：lease 不含 line_rebind 且含 LINE_LEASE_HELD，out-of-process 含 line_rebind。
- 反向 1（`DSH_RECOVERY_COMPAT_REVERSE=1` 删兼容位）⇒ 红原文：`J-NR-e2e：needsRecovery 必须 true（反向 1 删兼容位即红）`。
- 反向 2（`=2` lease hint 改劝 rebind）⇒ 红原文：`J-RS-e2e：lease-missing 的 hint 不得劝 rebind（反向 2 即红）；实际="Session 可用但本实例没有有效租约：先 line_rebind(line, oldSessionId) 绑回再试"`。
- 口径：这两条与 ④a 的 J-ST-a-3 一起构成「端到端三件套」——源码面断言防「源码被改」，端到端防「源码在、运行时没接上」。
