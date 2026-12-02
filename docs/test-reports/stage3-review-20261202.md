# 阶段 3 第三刀：回顾技能 FR-SKILL-005 — 测试报告

| 项 | 内容 |
|----|------|
| 日期 | 2026-12-02 |
| 切片 | 回顾复习真逻辑 + FR-REC-003 入口 |
| 环境 | Windows；临时 userData 门禁；假模型 `scripts/mock-model-server.mjs` |
| Schema | **不升** `user_version`（仍为 7）；`skill='review'` 列沿用 v5 |

## 自动化

| 命令 | 结果 |
|------|------|
| `pnpm check:review` | **5/5 PASS** |
| `pnpm check:quiz` | **ALL PASS** |
| `pnpm check:self-explain` | **ALL PASS** |
| `pnpm check:learning` | **ALL PASS**（INTENT 改为接受 review） |
| `pnpm check:settings` | **ALL PASS** |
| `pnpm check:stage2` | **ALL PASS** |
| `pnpm gate:stage1` | **自动 ALL PASS** |
| `pnpm typecheck` | PASS |

### `check:review` 明细

| 用例 ID | 结果 | 备注 |
|---------|------|------|
| unit-intent-review | PASS | 显式/短句→review；费曼压过复习；人群默认不选 review |
| TC-QUIZ-06-start-from-need-review | PASS | startReview → review 会话；点名历史；无日历/到期文案 |
| FR-SKILL-005-no-history | PASS | 「还没有这个点的学习记录」 |
| FR-SKILL-005-source-gone | PASS | 「来源已删除」；不走 AI 说明 |
| optional-quiz-or-note | PASS | need_review 可查 |

## 对照 FR / TC

| 项 | 期望 | 证据 |
|----|------|------|
| FR-SKILL-005 | 有历史点名；无历史说明；无日历；从需要再看收窄范围 | gatherReviewHistory + setScope + UI |
| FR-REC-003 | 「回顾这个知识点」启动技能非仅开旧聊天 | `needReview:startReview` |
| TC-QUIZ-06 | 从错误记录进入回顾；可选新题经检查 | check:review + 首轮 optional Practice |
| 最近回顾时间 | 不改表 | completed review session.`updated_at` |

## 交付摘要

- 取消 `learning:ask` 对 `review` 的拒绝；短句「复习\|回顾」可解析
- `skill_sessions.skill='review'`；步骤 gather→replay→optional_quiz→completed / source_gone
- IPC：`needReview:startReview`；`LearningAskInput` 增 knowledgePoint/documentId/chapterId/needReviewId
- UI：顶栏回顾、需要再看/练习结束页「回顾这个知识点」
- Prompt：`src/main/ai/prompts/review.ts`

## 未做

wipeAll、置顶、间隔复习算法、阶段 3 整包门禁脚本、改流式方案。

## 手工抽验（可选）

TC-MAIN-06：重启后 need_review / 练习 / 回顾会话仍在。

## 结论

阶段 3 第三刀 **可验收通过**；回归未回退。阶段 3 切片目标（复述+练习+回顾）已齐，可另开整包门禁或进入阶段 4。
