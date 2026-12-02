# 阶段 4 第一刀报告：wipeAll + TC-SEC 收口

| 项 | 内容 |
|----|------|
| 日期 | 2026-12-02 |
| 范围 | FR-SET-003 `settings:wipeAll`；TC-SEC-05/06、TC-DATA-04；设置页二次确认 |
| 不做 | 置顶、打包/asarUnpack、QUIZ-09～12、OCR |
| 命令 | `pnpm check:wipe` → `electron . --wipe-check` |
| 环境 | Windows；临时 userData；假模型 |

## 结论

自动项 **ALL PASS**。TC-SEC-01～04 经 `pnpm check:settings` 未回退。`MANUAL-FR-SET-003-UI` 建议抽验（不阻塞）。

---

## 用例矩阵

| 用例 | 结果 | 证据 |
|------|------|------|
| TC-SEC-05 | PASS | 学习 + 出题 outbound origin 均等于已配置 endpoint；旁路 probe 0 命中 |
| TC-SEC-06 | PASS | wipe 后检索命中 0、资料 0、`files/` 已删 |
| TC-DATA-04 | PASS | 空库、`hasKey=false`、人群 `self`；ask → `E_MODEL_NOT_CONFIGURED`；关库重开仍空 |
| FR-SET-003-wipeAll | PASS | `{ wiped: true }`；幂等二次 wipe 成功 |
| TC-SEC-01～04 | PASS | `pnpm check:settings` ALL PASS |
| MANUAL-FR-SET-003-UI | MANUAL | 二次确认取消仍保留；确认后空学习台；失败不伪造成功 |

## 实现摘要

- IPC §7.1 / DATABASE §10.1：删库文件 + `files/`；先取消 learning/解析；`default_audience`→`self`；失败 `E_DELETE_FAILED`
- Main `wipeAllLocalData`；Preload `settings.wipeAll`；设置页 Modal 二次确认 + Store 全量刷新
- 入口：`src/main/gate/wipeCheck.ts`

## 回归

| 命令 | 结果 |
|------|------|
| `pnpm check:wipe` | ALL PASS |
| `pnpm check:settings` | ALL PASS |
| `pnpm check:stage2` | ALL PASS |
| `pnpm gate:stage1` | 15/15 PASS |
| typecheck / eslint（相关） | PASS / 0 error |

`check:stage3` 本刀未强制串跑（wipe 不改学习/练习契约）；阶段 3 门禁此前已 ALL PASS。

## 未做（阶段 4 后续）

- 完整 §16.1 / 卸载残留记录
- 打包器选定与 asarUnpack
- 置顶 Schema
