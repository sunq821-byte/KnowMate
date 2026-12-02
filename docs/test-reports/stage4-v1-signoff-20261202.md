# 阶段 4 第三刀：PRD §16.1 完成定义签核

| 项 | 内容 |
|----|------|
| 日期 | 2026-12-02 |
| 基线 commit | `a3f40ff`（工作区含本刀改动，未单独提交） |
| 环境 | Windows 11；临时 `km-stage1-gate-*`；假模型 |
| 命令 | `pnpm check:stage4` → build + `scripts/check-stage4.mjs` |
| 串跑顺序 | `--stage1-gate` → `--settings-check` → `--stage2-gate` → `--stage3-gate` → `--wipe-check` |
| 本刀范围 | 举证矩阵 + 聚合门禁；**不做**置顶 / QUIZ-09～12 / OCR / 重新打包 |
| 本刀最小补测 | `E_REPLY_SAVE_FAILED` + `TC-EX-11-reply-save-failed`（FR-REC-001 验收第 4 条） |

## 结论

**V1.0（MVP）工程完成：YES**

依据：§16.1 六条均有可追溯 PASS 证据；`pnpm check:stage4` **ALL PASS**；明确排除项不计入缺陷。

---

## 1. `pnpm check:stage4` 摘要（本轮）

| 步骤 | 结果 |
|------|------|
| gate:stage1 | ALL PASS（15/15 自动） |
| check:settings | ALL PASS（含 TC-SEC-01～04） |
| check:stage2 | ALL PASS（含 learning / MAIN-02/03/07～11 / CITE / EX-08～10；含 **TC-EX-11**） |
| check:stage3 | ALL PASS（self-explain / quiz / review / learning / MAIN-04～06 / QUIZ-01～08） |
| check:wipe | ALL PASS（SEC-05/06、DATA-04） |
| **聚合** | **ALL PASS**（`gate:stage1=PASS → check:settings=PASS → check:stage2=PASS → check:stage3=PASS → check:wipe=PASS`） |

历史切片报告（仍有效）：[stage1-gate](./stage1-gate-20261130.md)、[stage2-gate](./stage2-gate-20261130.md)、[stage3-gate](./stage3-gate-20261202.md)、[stage4-wipe-sec](./stage4-wipe-sec-20261202.md)、[stage4-packaging](./stage4-packaging-20261202.md)；learning / self-explain / quiz / review / settings 切片报告见同目录。

---

## 2. §16.1 六条举证矩阵

| # | 完成定义摘要 | 结论 | 证据（命令 / 报告锚点） | 缺口 |
|---|--------------|------|------------------------|------|
| 1 | 导入 → 对话 → 全库/章节有出处讲解 → 复述反馈 → 重启仍在 | **PASS** | `gate:stage1`（MAIN-01/导入/章节）；`check:learning` / `check:stage2`（MAIN-02 出处）；`check:self-explain`（MAIN-04）；`check:stage3` **TC-MAIN-06**（关库重开） | 无。MANUAL「真退出再打开」建议抽验，不阻塞（自动化关库重开等价） |
| 2 | 各域 FR-* **P0** 验收；FR-WS 废弃不计 | **PASS** | 见下方 §3 P0 索引；本轮补齐 TC-EX-11 / FR-REC-001.4 | FR-WS-001～005 **废弃**，不计。残量 MANUAL（取消删除 UI、`/`/`+` 点选）不触及完成定义正文 |
| 3 | 空库 / 解析中 / 解析失败 / 模型不可用：不生成学习回答且文案不同 | **PASS** | `check:stage2` TC-MAIN-08（空库/失败/parsing 原因不同）；`check:learning` `TC-MAIN-model-required` → `E_MODEL_NOT_CONFIGURED`；settings 未配置入口 | 无 |
| 4 | 练习仅教材片段；无网络来源/AI出题/已核验；AI 说明链接不进练习 | **PASS** | `check:quiz` / TC-QUIZ-08；`check:stage3` QUIZ-01～05/08；`check:learning` CITE-07（AI 说明仅一般知识路径，与练习隔离） | QUIZ-09～12 为 P1，见排除清单 |
| 5 | 当次方法或「直接告诉我」优先于人群默认 | **PASS** | `check:learning` / `check:stage2` **TC-MAIN-07-audience-override**；INTENT-resolve | 无 |
| 6 | 扫描件不可学习；界面无 OCR | **PASS** | `gate:stage1` **TC-EX-03**（`no_text`、chunks=0）；UI/代码抽查：`DocumentTree`「首版不做 OCR」；`parsePipeline` 扫描警告；**无** OCR 入口/按钮 | 无 |

---

## 3. P0 FR 举证索引（§16.1 第 2 条）

| 域 | P0 FR | 首选证据 |
|----|-------|----------|
| FR-KB | 001～004 | stage1（唯一库/无工作区）；stage2 MAIN-09/10；MAIN-11 搜索不依赖模型 |
| FR-USER | 001 | settings / MAIN-01 人群；MAIN-07 当次意图优先 |
| FR-DOC | 001～007 | stage1 EX-01/07/05、DATA-02；stage2 CITE-04 + `fts-recall-selfcheck` remove |
| FR-PRS | 001～004 | stage1 MAIN-01/EX-02/03/04；无 OCR |
| FR-IDX | 001～003 | stage1 FR-IDX-002-expand；stage2 CITE/EX-10；CITE-07 AI 说明规则 |
| FR-SKILL | 001～005 | learning 费曼/西蒙；`check:review` 回顾 |
| FR-CHAT | 001～008 | stage2 MAIN-02/09/10/11；CITE；learning 直接解答 |
| FR-UND | 001 | `check:self-explain` MAIN-04 |
| FR-QUIZ | 001～004（P0 分支） | `check:quiz` + stage3；P1 网络题/改写不计 |
| FR-REC | 001～003 | stage3 MAIN-06；self-explain need_review 软删；**本轮 TC-EX-11**；review 入口 |
| FR-SET | 001～003 | `check:settings`；`check:wipe` SEC-05/06 DATA-04 |
| FR-WS | 001～005 | **废弃**，不作为完成条件（stage1 workspaceTables=0） |

---

## 4. 明确不进入 V1.0（勿当缺陷）

| 项 | 说明 |
|----|------|
| OCR | V2.0；§6.6 / DEC-02 |
| 内嵌 PDF 坐标高亮 | DEC-04 |
| DOCX / 非 Windows | 版本边界 |
| 间隔复习日历 | FR-REC-003 明确不做 |
| 账号 / 付费 / 自制技能 | 范围外 |
| 网络题 / 网页核验 / 复杂改题 | §6.6；TC-QUIZ-09～12 |
| 置顶 | 技术债，**非** §16.1 条件 |
| 签名 / SmartScreen / 真自动更新 | 打包刀已声明不做 |

支撑材料（非 §16.1 条件）：[DEPLOYMENT.md](../DEPLOYMENT.md)、[stage4-packaging-20261202.md](./stage4-packaging-20261202.md)。

---

## 5. MANUAL（默认不阻塞）

| 项 | 步骤摘要 | 阻塞？ |
|----|----------|--------|
| TC-MAIN-01 设置页选人群并重启 | 已于 2026-11-30 用户确认 PASS | 否 |
| TC-MAIN-06 真退出再打开 | 退出应用 → 再开 → 知识库/人群/上次对话/练习/需要再看仍在 | 否（关库重开已 PASS） |
| `/`/`+` UI 范围选择器 | 点选教材/章节；自动化用 setScope 等价 | 否 |
| FR-SET-003 二次确认取消 | 设置页删除全部 → 取消 → 数据仍在 | 否 |
| TC-DATA-05 切对话再回未完成练习 | 学习记录打开原练习集 → 未答题可续 | 否（`openPractice` + `in_progress`；非 §16.1 正文） |

---

## 6. 本刀工程变更

| 变更 | 说明 |
|------|------|
| `pnpm check:stage4` / `scripts/check-stage4.mjs` | 聚合既有门禁，失败即非 0 |
| `E_REPLY_SAVE_FAILED` | 消息落库失败可见「这次对话可能没有保存」；草稿回填；`check:learning` TC-EX-11 |
| TESTING §4.4.3 / ROADMAP | 本报告与阶段 4 完成状态 |

## 回归

本轮 `check:stage4` 串跑未回退既有门禁；typecheck 随 `pnpm build` 通过。
