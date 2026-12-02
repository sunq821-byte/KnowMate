# 阶段 2：费曼 / 西蒙技能 — 验收报告

| 项 | 内容 |
|----|------|
| 日期 | 2026-11-30 |
| 范围 | `user_version=5`（`skill_sessions` / `skill_session_items`）；`learningMode` 开放 `feynman`/`simon`；`skillAction`；UI 费曼/西蒙/直接看答案；回顾禁用 |
| 不做 | 回顾真逻辑、练习、`wipeAll`、置顶、改流式方案 B |

## 文档定案

- `docs/DATABASE.md` §9.3：可执行 DDL，`messages.skill_session_id` 仍无 FK  
- `docs/IPC_API.md` §8.4.0 / §8.4.2 / §8.5：mode/action 解析、技能分支、DTO  
- `docs/AI_DESIGN.md` §5：实现级步骤  
- `docs/ROADMAP.md`：本切片状态  

## 自动验收

| 命令 | 结果 |
|------|------|
| `pnpm check:learning` | **18/18 PASS**（含 TC-MAIN-03、TC-MAIN-07、FR-SKILL-003/004、既有直接解答/AI 说明回归） |
| `pnpm check:settings` | **19/19 PASS**（未回退） |
| `pnpm gate:stage1` | **15/15 PASS**（未回退） |
| typecheck | PASS |
| eslint（改动相关） | 0 error |

### `check:learning` 新增用例摘要

| ID | 期望 | 结果 |
|----|------|------|
| DB-v5-skill_sessions | `user_version=5` + 两表 | PASS |
| INTENT-resolve | 人群默认西蒙；费曼+直接告诉我；review 拒绝 | PASS |
| FR-SKILL-003-feynman-align | 对齐讲解 + 请复述 + citations | PASS |
| TC-MAIN-03-feynman-direct | 直接看答案 → 讲解+来源；再追问仍有出处 | PASS |
| FR-SKILL-004-simon-list | 知识点列表入库 + 单点 active | PASS |
| TC-MAIN-07-audience-override | 在职默认西蒙有说明；再要求费曼直接告诉我 → 不拆点 | PASS |

## 实现要点

- Main：`LearningOrchestrator` 按 mode/action 分流；短句检索回退章节标题；引用校验与直接解答同级  
- Prompt：`src/main/ai/prompts/feynman.ts`、`simon.ts`  
- UI：费曼/西蒙可点选；回顾禁用；顶栏显示实际方法；切换保留旧消息并说明  

## 残留 TODO（阶段 3）

- 回顾复习真逻辑、完整「需要再看」表、错题  
- 费曼卡壳已可写入 `skill_session_items`（payload），未接回顾入口  
