# 阶段 2 实现切片：直接解答（流式 B）验证报告

| 项目 | 内容 |
|------|------|
| 日期 | 2026-11-30 |
| 范围 | `user_version=3`（messages/citations）、`learning:ask/cancel/progress`、`listMessages`、`citation:get`、UI 发送/停止/来源右栏。**仅** `learningMode: 'direct'` |
| 模型 | 本地假服务 `learn-ok` / `learn-slow`；**未**用真实服务商 |

## 命令结果

| 命令 | 结果 |
|------|------|
| `pnpm typecheck` | 通过 |
| `pnpm lint --quiet` | 0 errors |
| `pnpm check:learning` | 8/8 PASS（[learning-check-20261130.stdout.txt](./learning-check-20261130.stdout.txt)） |
| `pnpm check:settings` | ALL PASS（未回退） |
| `pnpm gate:stage1` | 15/15 PASS（未回退） |

## TC 对照

| 用例 | 结论 | 证据 |
|------|------|------|
| TC-MAIN-02 | PASS（自检） | 全库问「学习牛顿第二定律」→ `answered` + 1 条 valid citation，文件名含「物理」 |
| TC-MAIN-08 | PASS（子集） | 不可学习范围 → `failed` + `E_SCOPE_UNAVAILABLE`，无 citation |
| TC-EX-10 | PASS | 无关问句 → `insufficient`，citations 空 |
| TC-EX-08 | PASS | 死端口 → `failed` + `E_NETWORK` |
| 停止生成 | PASS | `learn-slow` 中 cancel → `stopped`，citations 空 |
| 未配置模型 | PASS | `E_MODEL_NOT_CONFIGURED`，消息数不变 |
| 孤儿修复 | PASS | 补 `failed` + `E_REPLY_INTERRUPTED` |
| 上下文非整本 | PASS | 日志 `[learning.context] … no_full_pdf=true hits≤6` |
| TC-CITE-01～06 | 部分由自检覆盖快照字段；UI 右栏已接真实 citations | 完整人工视觉走查未做 |
| TC-CITE-07 / TC-MAIN-03/07 | **不做** | AI 说明 / 费曼 |

## 实现要点

- 流式方案 B；`delta` 不落库；终态落库 assistant。
- 模型输出 JSON：`{"answer","citation_ids"}`；未知 id 丢弃；无有效 citation → `insufficient`。
- 全库检索命中不足时 OR 放宽一次（与 documents 一致），否则「学习+知识点」会被 AND 掉。
- TopK = 6，单片段截断 800 字（待验证）。

## 未做

费曼/西蒙、练习、`general_knowledge`、`web_references`、`shell:openExternal`、`wipeAll`、置顶；真实服务商流式兼容性。
