# 阶段 2：资料不足 + AI 说明（web_references + openExternal）验证报告

| 项目 | 内容 |
|------|------|
| 日期 | 2026-11-30 |
| 范围 | `user_version=4`（`web_references`）、`shell:openExternal`、`general_knowledge` 分支（方案 A）、UI「AI 说明」区块与未核验链接。**不含**费曼/西蒙、练习、`wipeAll`、抓取网页正文 |
| 模型 | 本地假服务 `learn-gk-ok` / `learn-gk-nolink`；**未**用真实服务商 |

## 命令结果

| 命令 | 结果 |
|------|------|
| `pnpm typecheck` | 通过 |
| `pnpm exec eslint src --quiet` | 0 errors |
| `pnpm check:learning` | 13/13 PASS |
| `pnpm check:settings` | ALL PASS（未回退） |
| `pnpm gate:stage1` | 15/15 PASS（未回退） |

## TC / FR 对照

| 用例 | 结论 | 证据 |
|------|------|------|
| TC-CITE-07（有合法链接） | PASS | insufficient →「用一般知识说说」→ `general_knowledge`，`citations=[]`，`webReferences≥1`，label=`网络来源，链接未核验` |
| TC-CITE-07（无有效链接） | PASS | → `failed`，文案含「不展示一般知识」，`webReferences` 空 |
| FR-IDX-003 | PASS | insufficient 后普通提问 → `answered`，无自动 AI 说明 / 无 webRefs |
| openExternal 拒绝非 http(s) | PASS | `file:` / `javascript:` / `data:` / 空 / 非法 → `E_VALIDATION`；https 校验通过 |
| 迁移 | PASS | `user_version=4`，存在 `web_references` 表 |
| 直接解答回归 | PASS | 既有 TC-MAIN-02/08、insufficient、停止、断网、孤儿等仍 PASS |
| 禁止「已核验的网络内容」 | PASS | 自检断言内容不含该文案；右栏/说明区固定未核验标签 |

## 实现要点

- 触发（方案 A）：最近助手为 `insufficient` **且** 用户正文匹配一般知识意图 → 不检索教材，走 AI 说明 Prompt。
- 模型 JSON：`{"explanation","web_links":[{"url","title?"}]}`；仅保留可解析 http(s)；零有效链接 → 不落 `general_knowledge`。
- 流式仍为方案 B；`shell.openExternal` 仅 Main 校验后调用。
- UI：固定标题「AI 说明，不是教材原文」；insufficient 气泡提供「用一般知识说说」快捷入口。

## 未做

费曼/西蒙/回顾、练习、`wipeAll`、置顶、抓取网页正文、改阶段 1 检索语义。
