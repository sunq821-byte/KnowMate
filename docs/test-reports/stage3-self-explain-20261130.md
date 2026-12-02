# 阶段 3 第一刀：复述反馈 FR-UND-001 — 测试报告

| 项 | 内容 |
|----|------|
| 日期 | 2026-11-30 |
| 切片 | 自述反馈 + 需要再看最小持久化 |
| 环境 | Windows；临时 userData 门禁；假模型 `scripts/mock-model-server.mjs` |
| Schema | `user_version=6`（`need_review`） |

## 自动化

| 命令 | 结果 |
|------|------|
| `pnpm check:self-explain` | **8/8 PASS** |
| `pnpm check:learning` | **ALL PASS**（含 `DB-v5` 改为 `user_version≥5`） |
| `pnpm check:settings` | **ALL PASS** |
| `pnpm check:stage2` | **ALL PASS** |
| `pnpm gate:stage1` | **自动 15/15 PASS** |
| `pnpm typecheck` | PASS |
| `eslint --quiet`（改动相关） | 0 error |

### `check:self-explain` 明细

| 用例 ID | 结果 | 备注 |
|---------|------|------|
| schema-v6 | PASS | user_version=6 |
| unit-short-input | PASS | SHORT_INPUT_MAX=20（待验证） |
| unit-citation-filter | PASS | 未知 id 丢弃；空类保持空 |
| unit-kp-priority | PASS | 会话 → 章名 → 自述截断 → 占位 |
| unit-need-review-upsert-soft-remove | PASS | hit_count 累加；软删后默认 list 不可见 |
| TC-MAIN-04-self-explain | PASS | answered + missing + 来源 + 非测评声明 + need_review |
| TC-MAIN-04-insufficient-no-feedback-json | PASS | insufficient 且无 selfExplainFeedback |
| persist-user-on-failure-path | PASS | 用户原文仍在 |

## 对照 FR / TC

| 项 | 期望 | 证据 |
|----|------|------|
| TC-MAIN-04 | 故意遗漏 → 卡壳 + 来源 + 非测评声明 | mock 自述缺质量 → missing + citations + disclaimer |
| FR-UND-001 | 分类反馈；资料不足不对错；无掌握百分比 | 三类分区；insufficient 无 JSON；正文无掌握度 |
| 需要再看 | 有遗漏落库，重启可查 | upsert + list；软删 remove |
| 流式 | 仍方案 B | 未改 progress 语义 |

## 交付摘要

- 触发：`learningMode:'direct'` + `skillAction:'self_explain'`；费曼 `await_retell` 共用引擎
- 表：`need_review`；双写 skill_session_items（费曼卡壳）
- IPC：`needReview:list` / `remove`；`MessageDto.selfExplainFeedback`
- UI：顶栏「用自己的话解释」；反馈三区 + 声明；学习记录「需要再看」列表可移除

## 未做（本刀边界）

FR-QUIZ、回顾技能真逻辑、wipeAll、置顶、练习记录完整 UI。

## 结论

阶段 3 第一刀 **可验收通过**；回归门禁未回退。下一刀建议：练习 FR-QUIZ。
