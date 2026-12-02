# 知伴 PC（KnowMate）开发任务与阶段路线

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | 开发任务清单 / 阶段路线 |
| 对应需求 | [PRD.md](./PRD.md) 第 18 章 |
| 测试说明 | [TESTING.md](./TESTING.md) |
| 文档状态 | **文档体系 P0 已完成**；阶段 1～4 均已完成；**V1.0（MVP）工程签核：YES**（2026-12-02） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-12-02（阶段 4 第三刀 §16.1 签核） |

原则：按阶段推进；单次只做一个可验证切片；不一口气做完 V1.0。  
非阻塞 TODO 不得阻止整个项目启动。

---

## 2. 阶段总览

| 阶段 | 目标 | 状态 |
|------|------|------|
| 0 确认范围 | PRD 作为开发基线 | **已完成**（2026-11-16） |
| 文档体系（P0 工程化） | 选型/架构/库表/IPC/安全/测试说明可指导阶段 1 | **已完成**（2026-11-16） |
| 1 资料可学习 | 全局知识库、对话范围、导入、解析、章节、FTS | **完成**（切片 1～5；门禁 2026-11-30：自动 15/15 PASS + 手工项 PASS，**允许进入阶段 2**） |
| 2 对着教材学 | 技能、来源、资料不足、AI 说明 | **完成**（门禁 2026-11-30：`pnpm check:stage2` ALL PASS，**允许进入阶段 3**） |
| 3 复述练习回顾 | 复述、练习、需要再看、回顾 | **完成**（门禁 2026-12-02：`pnpm check:stage3` ALL PASS，**允许进入阶段 4**） |
| 4 异常隐私验收 | 设置验收、密钥、删除、第 16 章 | **完成**（2026-12-02）：wipeAll/TC-SEC → 打包 → **§16.1 签核 YES**（`pnpm check:stage4` ALL PASS；报告 [stage4-v1-signoff-20261202.md](./test-reports/stage4-v1-signoff-20261202.md)） |

---

## 3. 阶段 0（已完成）

- [x] PRD 1.5 确认为当时的开发基线  
- [x] 技术选型锁定 electron-vite / Ant Design / FTS5 等  
- [x] 2026-11-18 PRD 1.6：废弃工作区资料容器。技术文档改为本机唯一知识库、对话 scope、全局默认人群 + 对话覆盖

---

## 4. 文档准备（已完成）

- [x] PRD 基线状态更新  
- [x] TECH_STACK（含原生模块、safeStorage、中文 FTS 门禁）  
- [x] ARCHITECTURE（含安全基线、单窗口）  
- [x] DATABASE（阶段 1 Schema、FTS 同步、index_generation）  
- [x] IPC_API（阶段 1 类型契约、openExternal、解析订阅）  
- [x] AI_DESIGN  
- [x] README  
- [x] Cursor Rules  
- [x] TESTING.md  
- [x] ROADMAP（本文件状态已统一）  

下一工程动作：阶段 1 切片 1（脚手架），须满足下方 **阶段 1 文档门禁** 中的「已满足」项；门禁中的「验证任务」可与切片并行，但 **完成 FTS 验收前** 必须关闭中文检索决策项。

---

## 5. 阶段 1 开始前的文档门禁

| 门禁项 | 状态 | 说明 |
|--------|------|------|
| Electron 安全基线已确定 | **已满足** | ARCHITECTURE §4 |
| 原生模块构建方案已明确 | **已满足** | TECH_STACK §4（脚本原文待脚手架回写，不阻塞空窗） |
| 阶段 1 数据 Schema 可执行 | **已满足** | DATABASE §8 |
| FTS 中文检索方案 | **已满足** | TECH_STACK §7.3：方案 A（CJK bigram + unicode61）；探针 `scripts/fts-cjk-probe.mjs` |
| 阶段 1 IPC 类型契约完整 | **已满足** | IPC_API §5～6 |
| 最小测试夹具列入任务 | **已满足（任务级）** | 见 §5.1；夹具文件尚未入库（预期） |

### 5.1 与阶段 1 并行的夹具任务

按 TESTING.md 制作至少：`FX-TOC`、`FX-EMPTY`、`FX-NOTOC`（其余按 TC-EX 在解析切片补齐）。  
目录建议：`fixtures/pdf/`。

---

## 6. 阻塞 vs 非阻塞（相对阶段 1）

| 问题 | 是否阻塞阶段 1 开工（切片 1） | 是否阻塞阶段 1 完成（可学习验收） |
|------|------------------------------|-----------------------------------|
| 无 package.json / 未脚手架 | 否（切片 1 正是做它） | — |
| PDF 具体 npm 库未定 | 否 | 是（阻塞解析切片完成） |
| 中文 FTS 最终方案未定 | 否 | **已关闭**（方案 A） |
| better-sqlite3 重建脚本未写入 package.json | 否 | 是（阻塞 DB 切片跑通） |
| 打包器 / asarUnpack | 否 | **已关闭**（阶段 4 第二刀；见 DEPLOYMENT） |
| Prompt 全文 / 学习 IPC 详型 | 否 | 否（阶段 2） |
| Playwright | 否 | 否 |

---

## 7. 阶段 1：资料能够被学习

**交付物：** 全局知识库、学习人群（全局默认 + 对话可覆盖）、PDF 校验与导入、解析状态机、章节树、已发布 FTS（按 document / chapter / 全库 + published 召回）、对话壳（New Chat 默认全库，`/` 或 `+` 指定教材、章节或本地目录入库设范围）。

**切片顺序：**

1. ~~electron-vite + React + Ant Design 空窗；落实安全 webPreferences；pnpm 工程初始化~~ **完成**（2026-11-16；`sandbox` 见 TECH_STACK §10.1）  
2. ~~SQLite 初始化（DATABASE §8）+ documents / conversations（含 scope，无 workspaces）+ 左栏 New Chat / Search Chat / 知识库；落实 better-sqlite3 Electron 重建~~ **完成**（2026-11-18；其后补丁：rename/remove；置顶仍待 Schema）  
3. ~~导入校验 + 落盘到 `{userData}/files/{document_id}/` + documents 状态；导入不接收 workspaceId~~ **完成**（2026-11-19；`status=queued` 占位，解析 worker 未跑；`pdf-lib` 仅校验）  
4. ~~解析管线（文本、章节、切块、cancel/interrupted）+ parse progress IPC；消费 `parse_tasks` queued 行~~ **完成**（2026-11-19；`pdfjs-dist` 抽正文；已发布 chapters/chunks + `active_generation`；**无** `chunks_fts`）  

5. ~~**先完成中文 FTS 决策/验证任务** → FTS 双写/召回自检~~ **完成**（2026-11-19；方案 A；`chunks_fts` + `retrieval:search`；章节「扩大一次」已实现，2026-11-30 门禁 FR-IDX-002-expand PASS）

**人群：** 全局 `default_audience` 属于阶段 1（TC-MAIN-01 会在设置里选择人群）。模型 endpoint / 密钥仍不是阶段 1 交付物，允许在阶段 2 前实现。完整 TC-SEC 在阶段 4。

**进入阶段 2：** TC-MAIN-01、TC-EX-01～07、TC-DATA-02 通过（TESTING / PRD）。

**门禁记录（2026-11-30）：** `pnpm gate:stage1` 自动用例 15/15 PASS（报告 [stage1-gate-20261130.md](./test-reports/stage1-gate-20261130.md)）。TC-MAIN-01 在门禁内用 `setDefaultAudience` 等价代替设置页操作；手工项「设置页选在校学生并重启后仍在」已由用户确认 PASS。**结论：允许进入阶段 2。**

---

## 8. 阶段 2～4（摘要）

- **阶段 2：** 设置前置 → 直接解答 → 引用 → 费曼/西蒙 → 资料不足与 AI 说明。门禁见 PRD TC-MAIN-02/03/07/08、TC-CITE。  
  - **切片 1 模型设置（已完成，2026-11-30）：** `settings:get/save/test/deleteKey`、设置页、未配置聊天入口。报告 [stage2-slice1-settings-20261130.md](./test-reports/stage2-slice1-settings-20261130.md)。  
  - **切片 2 前置（文档定案，2026-11-30）：** 流式选定 **方案 B**（[ADR](./adr/ADR-20261130-learning-stream.md)）；`messages`/`citations` DDL 与 `learning:*` / `listMessages` / `citation:get` 类型写入 IPC_API §8、DATABASE §9.1。  
  - **直接解答（已完成，2026-11-30）：** `user_version=3`、`learning:*`、流式 B、UI 发送/停止/来源。报告 [stage2-direct-answer-20261130.md](./test-reports/stage2-direct-answer-20261130.md)。  
  - **资料不足 + AI 说明（已完成，2026-11-30）：** `user_version=4`、`web_references`、`shell.openExternal`、`general_knowledge`（TC-CITE-07）。报告 [stage2-ai-explain-20261130.md](./test-reports/stage2-ai-explain-20261130.md)。  
  - **费曼 / 西蒙（已完成，2026-11-30）：** `user_version=5`；FR-SKILL-002/003/004；TC-MAIN-03/07。报告 [stage2-skills-feynman-simon-20261130.md](./test-reports/stage2-skills-feynman-simon-20261130.md)。  
  - **阶段 2 门禁（已完成，2026-11-30）：** `pnpm check:stage2`；TC-MAIN-02/03/07～11、TC-CITE-01～07、TC-EX-08/09/10。报告 [stage2-gate-20261130.md](./test-reports/stage2-gate-20261130.md)。**允许进入阶段 3。**  

- **阶段 3：** 复述、练习、回顾。  
  - **第一刀 复述反馈 FR-UND-001（已完成，2026-11-30）：** `user_version=6` `need_review`；`skillAction:'self_explain'`；反馈引擎与费曼共用；`needReview:list|remove`；UI 入口 + 分区反馈。`pnpm check:self-explain` 8/8；回归 stage2/learning/settings/stage1 未回退。报告 [stage3-self-explain-20261130.md](./test-reports/stage3-self-explain-20261130.md)。  
  - **第二刀 练习 FR-QUIZ-001～004（已完成，2026-11-30）：** `user_version=7` 练习三表；同步 `practice:*`；单文档出题 + 基础检查；单选本地判分 / 简答复用自述；错题 `need_review(quiz)`；UI 生成/作答/结束页。`pnpm check:quiz` 11/11；回归 self-explain/stage2/learning/settings/stage1 未回退。报告 [stage3-quiz-20261130.md](./test-reports/stage3-quiz-20261130.md)。  
  - **第三刀 回顾 FR-SKILL-005（已完成，2026-12-02）：** 接通 `learningMode:'review'`；`needReview:startReview`；gather/replay/optional_quiz/source_gone；不升 version。`pnpm check:review` 5/5；回归 quiz/self-explain/learning/stage2/settings/stage1 未回退。报告 [stage3-review-20261202.md](./test-reports/stage3-review-20261202.md)。  
  - **阶段 3 整包门禁（已完成，2026-12-02）：** `pnpm check:stage3`；TC-MAIN-04～06、TC-QUIZ-01～08。报告 [stage3-gate-20261202.md](./test-reports/stage3-gate-20261202.md)。**允许进入阶段 4。**  
- **阶段 4：** TC-SEC、16.1 完成定义、打包。  
  - **第一刀 wipeAll + TC-SEC 收口（已完成，2026-12-02）：** `settings:wipeAll`；设置页二次确认；TC-SEC-05/06、TC-DATA-04；SEC-01～04 未回退。`pnpm check:wipe` ALL PASS。报告 [stage4-wipe-sec-20261202.md](./test-reports/stage4-wipe-sec-20261202.md)。  
  - **第二刀 打包落地（已完成，2026-12-02）：** 选定 **electron-builder**；`asarUnpack` 解开 `better-sqlite3`/`*.node`；排除 fixtures/scripts/docs；[DEPLOYMENT.md](./DEPLOYMENT.md)；`build:unpack` + NSIS 产物冒烟；门禁打包忽略已实机确认。报告 [stage4-packaging-20261202.md](./test-reports/stage4-packaging-20261202.md)。  
  - **第三刀 §16.1 完成定义签核（已完成，2026-12-02）：** `pnpm check:stage4` 串跑 stage1→settings→stage2→stage3→wipe **ALL PASS**；§16.1 六条举证 PASS；最小补测 TC-EX-11（`E_REPLY_SAVE_FAILED`）。**V1.0（MVP）工程完成：YES**。报告 [stage4-v1-signoff-20261202.md](./test-reports/stage4-v1-signoff-20261202.md)。置顶仍为非 P0 技术债，不阻塞签核。

---

## 9. 进度记录

| 日期 | 说明 |
|------|------|
| 2026-11-16 | 阶段 0 完成 |
| 2026-11-16 | 文档体系 P0 工程化修订完成；仍无业务代码；阶段 1 未开始 |
| 2026-11-16 | 阶段 1 切片 1：electron-vite react-ts 脚手架 + Ant Design 空窗 + knowmate.ping；下一步切片 2 SQLite |
| 2026-11-18 | 产品变更写入技术文档：废弃工作区容器，改为全局知识库 + 独立对话 scope。未改业务代码。切片 2 按新 Schema 实现，不建 workspaces |
| 2026-11-18 | 阶段 1 切片 2：better-sqlite3（Electron ABI）+ knowmate.sqlite §8 + conversation/app/document.list/chapter.list IPC + 左栏接线；对话种子 Mock 不再作主数据源 |
| 2026-11-18 | 切片 2 补丁：conversation.rename / remove；置顶因无 pinned 列未纳入 |
| 2026-11-18 | 切片 3 前 P2 清理：lint errors、导入壳文案、固定 userData=knowmate、删对话后 open(next) 对齐 last、IPC ping 写入 §3 |
| 2026-11-19 | 阶段 1 切片 3：`pdf-lib` 校验 + document.import/resolveDuplicate/remove + 知识库真实导入；资料 `queued`（等待解析），解析管线留给切片 4 |
| 2026-11-19 | 阶段 1 切片 4：`pdfjs-dist` 抽文本 + 解析队列/状态机/progress + cancel/reparse/interrupted；chapters/chunks 已发布；FTS 留给切片 5 |
| 2026-11-19 | 阶段 1 切片 5：CJK bigram FTS 决策与双写；retrieval IPC；召回自检脚本；阶段 1 索引完成 |
| 2026-11-30 | 阶段 1 门禁收尾：门禁入口仅开发可用，ready 前切临时 userData；夹具补齐（真加密、FX-LARGE / FX-SLOW 运行时生成、真实单页失败、中文字体）；TC-EX-05/06/07、TC-DATA-02 用例加严，TC-EX-06 自动两阶段；修复空文件错误码，以及重新解析失败 / 取消 / 中断后的状态回退；lint 0 error。自动门禁 15/15 PASS；手工项（设置页选人群并重启后仍在）经用户确认 PASS，允许进入阶段 2 |
| 2026-11-30 | 阶段 2 切片 1（模型设置）：Main `SettingsService`（safeStorage Async API，密文 base64 存 `app_settings.key_ciphertext`）+ `settings:get/save/test/deleteKey` + 设置页「模型服务」+ 聊天区未配置入口（保留输入）。`pnpm check:settings` 19/19 PASS，UI 驱动检查 24/24 PASS，`pnpm gate:stage1` 仍 15/15 PASS。未做发送 / 学习 / `wipeAll` |
| 2026-11-30 | 阶段 2 切片 2 前置（只改文档）：流式方案 B；messages/citations 可执行 DDL（建议 user_version=3）；learning ask/cancel/progress、listMessages、citation.get 类型契约；下一刀「直接解答」 |
| 2026-11-30 | 阶段 2 直接解答实现：v3 迁移；LearningOrchestrator + ModelClient stream；Renderer 发送/停止/listMessages/右栏来源；`pnpm check:learning` 8/8；gate:stage1 与 check:settings 未回退 |
| 2026-11-30 | 阶段 2 资料不足 + AI 说明：v4/`web_references`；`shell.openExternal`；方案 A 一般知识分支；UI「AI 说明」+ 未核验链接；`check:learning` 13/13；settings/stage1 未回退。报告 stage2-ai-explain-20261130.md |
| 2026-11-30 | 阶段 2 费曼/西蒙完成：v5 skill 表；learningMode/skillAction；UI 接通；check:learning 18/18；settings/stage1 未回退。报告 stage2-skills-feynman-simon-20261130.md |
| 2026-11-30 | 阶段 2 门禁：`pnpm check:stage2` ALL PASS（MAIN-09/10/11、CITE-01～07、EX-08/09/10）；settings/stage1 未回退。**允许进入阶段 3**。报告 stage2-gate-20261130.md |
| 2026-11-30 | 阶段 3 第一刀文档定案：DATABASE §9.4 / IPC §8.4.3～8.6 / AI_DESIGN §5.6；收口 citation 校验、upsert 键、result_type、short_input、软删 list |
| 2026-11-30 | 阶段 3 第一刀实现完成：v6/`need_review`、自述引擎、费曼双写、UI、`check:self-explain` 8/8；报告 stage3-self-explain-20261130.md |
| 2026-11-30 | 阶段 3 第二刀：v7 练习表；practice IPC 同步生成；QuizPanel；`check:quiz` 11/11；报告 stage3-quiz-20261130.md |
| 2026-12-02 | 阶段 3 第三刀：回顾技能；needReview:startReview；`check:review` 5/5；报告 stage3-review-20261202.md |
| 2026-12-02 | 阶段 3 整包门禁：`pnpm check:stage3` ALL PASS（MAIN-04～06、QUIZ-01～08）；settings/stage2/stage1 未回退。**允许进入阶段 4**。报告 stage3-gate-20261202.md |
| 2026-12-02 | 阶段 4 第一刀：`settings:wipeAll`；TC-SEC-05/06、TC-DATA-04；`check:wipe` ALL PASS；settings/stage2/stage1 未回退。报告 stage4-wipe-sec-20261202.md |
| 2026-12-02 | 阶段 4 第二刀：electron-builder + asarUnpack + DEPLOYMENT；`build:unpack`/`build:win` 冒烟；check:wipe/stage3/gate:stage1 未回退。报告 stage4-packaging-20261202.md |
| 2026-12-02 | 阶段 4 第三刀：§16.1 签核；`pnpm check:stage4` ALL PASS；补 TC-EX-11；**V1.0（MVP）工程完成：YES**。报告 stage4-v1-signoff-20261202.md |

---

## 10. 修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-11-16 | 按 PRD 18 章展开阶段 |
| 0.2 | 2026-11-16 | P0：统一文档体系状态；增加阶段 1 门禁与阻塞矩阵 |
| 0.3 | 2026-11-18 | 对应 PRD 1.6：阶段 1 交付物从工作区改为全局知识库、对话范围与人群默认/覆盖 |
| 0.4 | 2026-11-30 | 阶段 1 门禁记录；更正「章节扩大一次未做」 |
| 0.5 | 2026-11-30 | 阶段 2 状态改为进行中；记录切片 1（模型设置）范围与未做项 |
| 0.6 | 2026-11-30 | 切片 2 前置文档定案：流式 B、messages/citations、learning IPC；下一实现切片=直接解答 |
| 0.7 | 2026-11-30 | 资料不足 + AI 说明完成；下一刀=费曼/西蒙 |
| 0.8 | 2026-11-30 | 费曼/西蒙完成（v5 DDL、skillAction、状态机、TC-MAIN-03/07） |
| 0.9 | 2026-11-30 | 阶段 2 门禁通过；允许进入阶段 3；第一刀=FR-UND-001 |
| 1.0 | 2026-11-30 | 阶段 3 第一刀文档定案（need_review / self_explain）；实现与报告待回写 |
| 1.1 | 2026-11-30 | 阶段 3 第一刀完成：FR-UND-001 + need_review；第二刀=FR-QUIZ |
| 1.2 | 2026-12-02 | 阶段 3 整包门禁通过；允许进入阶段 4 |
| 1.3 | 2026-12-02 | 阶段 4 第一刀：wipeAll + TC-SEC-05/06、DATA-04 |
| 1.4 | 2026-12-02 | 阶段 4 第二刀：打包器/asarUnpack/DEPLOYMENT 关闭 |
| 1.5 | 2026-12-02 | 阶段 4 第三刀：§16.1 签核 YES；阶段 4 完成 |
