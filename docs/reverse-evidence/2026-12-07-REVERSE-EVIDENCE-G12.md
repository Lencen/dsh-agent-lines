# 反向证据：B2 0.15.2 G12 急缓插队（w13 八模式）

- 日期：2026-12-07（B2 施工期）
- 判据文件：`test/w13-priority.test.js`（正向 10/10 rc=0；反向 8 模式各 rc=0）
- 反向开关：`DSH_W13_REVERSE=1..8`，每个模式在整树副本（外置盘）内改实现，再以子进程跑本判据文件，
  断言「实际红集」与「登记红集」完全一致（多红少红都算失败）——所以每条既是**实测**也是精确到判据名。

## 八模式与实测红集

| 模式 | 变异（实现侧） | 目标判据 | 实测红集 |
|---|---|---|---|
| 1 | enabled 分支退回 0.15.1 单键 FIFO（整段双键被跳过） | G12-a | G12-a / G12-b / G12-c / G12-f1（单键回归必然连坐：开启态四条全红） |
| 2 | 配额常量失效（quota 拉到极大，急件永不降级） | G12-b | 仅 G12-b |
| 3 | 超龄插队分支删除（starvation_jump 记账面消失） | G12-c | 仅 G12-c |
| 4 | claim 不再记 claimed 事件（状态台账断裂） | G12-d | 仅 G12-d |
| 5 | tools.js enum 自抄一份并塞第四档 URGENT | G12-e | 仅 G12-e |
| 6 | KNOWN_ISSUES 只改英文行（中文已关闭、英文仍不排期） | G12-g | 仅 G12-g |
| 7 | 外层 ORDER BY 退回单键 created_at（双键回滚） | G12-f1 | G12-a / G12-b / G12-f1（排序敏感三条连坐） |
| 8 | priority.enabled 默认翻成 true（默认行为不再与 0.15.1 一致） | G12-off | 仅 G12-off |

## 复跑命令（实测输出见下）

```bash
node --test test/w13-priority.test.js                      # 正向 10/10 rc=0
for m in 1 2 3 4 5 6 7 8; do DSH_W13_REVERSE=$m node --test test/w13-priority.test.js; echo "mode=$m rc=$?"; done
```

## 实测记录（2026-12-07 13:38 施工机）

```
正向：RC=0，tests 10 / pass 10 / fail 0
mode=1 rc=0 红集=G12-a、G12-b、G12-c、G12-f1（与登记一致）
mode=2 rc=0 红集=G12-b（与登记一致）
mode=3 rc=0 红集=G12-c（与登记一致）
mode=4 rc=0 红集=G12-d（与登记一致）
mode=5 rc=0 红集=G12-e（与登记一致）
mode=6 rc=0 红集=G12-g（与登记一致）
mode=7 rc=0 红集=G12-a、G12-b、G12-f1（与登记一致）
mode=8 rc=0 红集=G12-off（与登记一致）
```

## 口径说明

1. 「实测」= 每条模式都在副本里真改实现并真跑判据，红集由子进程 TAP 输出解析，不是人工声称。
2. 模式 1/7 有多条红是**必然连坐**（单键回归与双键回滚都会打掉排序面），已逐条登记在 `coRed`，
   判据要求红集与登记**完全相等**，所以连坐不是漏洞而是被写死的契约。
3. G12-c 在自库态的可观测面是 `starvation_jump` 记账一次性 + 配额轮数界；超龄插队对**顺序**不可观测
   （rank0 内仍按 created_at，超龄件必然更旧），外部 cursor 面属 f2 未检（随外部依赖落地复验）。

## 引用

- 机制台账：`criteria/mechanism-ledger.json` → `m-lease-claim.reverse[]`（八条 R-G12-1..8）
- 判据文件：`test/w13-priority.test.js`
- 实现落点：`lib/store.js`（claim 双键分支）、`lib/index.js`（priority 配置块）、`lib/tools.js`（prio 入站）
