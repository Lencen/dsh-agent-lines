# REVERSE-EVIDENCE P1 UNVERIFIED（2026-12-06 · B1 施工）

被测版本: 0.15.1（p9/0.15.1 树，P1 落地提交内）。复跑命令与红原文（实测，2026-12-06 20:04）：

```text
$ DSH_UNVERIFIED_REVERSE=1 node --test test/w12-doc.test.js
R1_RC=1
not ok 5 - G-P1-a 未登记缺对象 ⇒ UNVERIFIED 行 + rc=2 + --json unverified=1（不进 PASS 计数）
# tests 6 / # pass 5 / # fail 1

$ DSH_UNVERIFIED_REVERSE=2 node --test test/w12-doc.test.js
R2_RC=1
not ok 5 - G-P1-a 未登记缺对象 ⇒ UNVERIFIED 行 + rc=2 + --json unverified=1（不进 PASS 计数）
# tests 6 / # pass 5 / # fail 1
```

- R-P1-1（=1）：UNVERIFIED 回写装绿 ⇒ G-P1-a 断言 rc=2/unverified=1 实际 0/0，实测必红。
- R-P1-2（=2）：exit 改回不看 unverified ⇒ G-P1-a 断言 rc=2 实际 0，实测必红。
- 正向基线（实测）：node --test test/w12-doc.test.js ⇒ rc=0，6/6 全绿（G-P1-a/b 含）。
- 门禁联动（实测）：check-docs-consistency 主仓 PASS(24) rc=0；--json unverified=0 skips=0 ok=True。
