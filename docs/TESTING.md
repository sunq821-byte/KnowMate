# 知伴 PC（KnowMate）测试说明

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | 测试计划与执行说明 |
| 对应用例真相源 | [PRD.md](./PRD.md) 第 16 章（TC-*） |
| 阶段门禁 | [ROADMAP.md](./ROADMAP.md) |
| 文档状态 | 已确认初稿（夹具落地后回写路径；2026-11-18 补充知识库口径） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-11-30 |

原则：

- **不复制** PRD 全部用例正文；执行时打开 PRD 对应 TC。
- 本文规定：测什么阶段、用什么夹具、怎么记结果、自动化边界。
- 禁止使用受版权保护的正式教材作为仓库夹具；使用自造或明确可自由使用的 PDF。

---

## 2. 测试分层

| 层 | V1.0 策略 |
|----|-----------|
| 手工主路径 | 必须；对齐 TC-MAIN / TC-EX / TC-CITE / TC-QUIZ / TC-DATA / TC-SEC |
| 单元测试 | 有代码后优先：状态机、题面检查、引用 ID 过滤、校验规则 |
| 组件/E2E 自动化 | 非阶段 1 阻塞；TODO 是否引入 Playwright 等 |

---

## 3. PDF 夹具清单

目录：`fixtures/pdf/`。制作命令与细节见 [fixtures/pdf/README.md](../fixtures/pdf/README.md)。

| 夹具 ID | 内容要求 | 覆盖 | 状态 |
|---------|----------|------|------|
| FX-TOC | 带书签目录的文本 PDF（3 章中文正文，嵌入 Noto Sans SC 子集） | TC-MAIN-01、目录非推断、FR-IDX-002 扩大、TC-DATA-02 | 入库 |
| FX-NOTOC | 无书签但有正文标题的文本 PDF | TC-EX-02 | 入库 |
| FX-EMPTY | 0 字节 | TC-EX-01 / E_FILE_EMPTY | 入库 |
| FX-ENCRYPT | 真加密 PDF（pypdf RC4-128，公开密码 `fixture`；pdf-lib `isEncrypted=true`） | TC-EX-01 / E_PDF_ENCRYPTED | 入库 |
| FX-SCAN | 无文本层 | TC-EX-03 | 入库 |
| FX-PARTIAL | 3 页，第 2 页页树引用损坏，pdfjs 取页抛错 | TC-EX-04（实测 `partial`，`failed_pages=[2]`） | 入库 |
| FX-LARGE | `FX-LARGE-SIZE`（> 50 MB）与 `FX-LARGE-PAGES`（201 页） | E_FILE_TOO_LARGE / E_FILE_TOO_MANY_PAGES | 运行时生成，不入库 |
| FX-SLOW | 190 页英文正文，解析耗时足以在 `parsing` 中操作 | TC-EX-05、TC-EX-06 | 运行时生成，不入库 |
| FX-CORRUPT | 损坏无法打开 | E_FILE_CORRUPT；TC-DATA-02 用它让重新解析失败 | 入库 |
| FX-DUP | 与 FX-TOC 字节相同 | TC-EX-07 | 入库 |
| not-pdf.txt | 非 PDF | E_FILE_TYPE | 入库 |

制作状态：阶段 1 夹具已齐（2026-11-30）。入库夹具由 `pnpm fixtures:gen`（`scripts/generate-fixtures.mjs`）生成。运行时夹具由 `scripts/generate-gate-fixtures.mjs <outDir>` 写到临时目录，门禁会自动调用，跑完随临时目录删除。

---

## 4. 分阶段执行清单

### 4.0 知识库口径（PRD 1.6）

第 16 章已经改成知识库与对话范围。执行时打开 PRD 原文，不另写一套步骤，也不把废弃的 FR-WS-001～005 当通过条件。

阶段 1 额外做召回自检（不新编 TC 编号）：未发布片段不可召回；对话范围是指定教材或章节时不召回范围外已发布片段；未指定范围的新对话可召回全库已发布片段。移除一份资料后，引用它的对话范围失效，不得自动变成全库。

**切片 5 脚本：** `node scripts/fts-cjk-probe.mjs`（方案对比）；`node scripts/fts-recall-selfcheck.mjs`（scope/未发布/删除/集合一致）。应用内：知识库页「检索自检」+「FTS 集合自检」。

TC-MAIN-09、TC-MAIN-10、TC-MAIN-11 依赖对话与检索，随阶段 2 执行，不提前算作阶段 1 门禁。

### 4.1 阶段 1

执行：TC-MAIN-01、TC-EX-01～07、TC-DATA-02。TC-MAIN-01 的通过标准含「不出现工作区、资料在知识库中」。  
记录：日期、执行人、通过/失败、失败日志摘要（不含密钥与原文全文）。

**自动门禁入口：** `pnpm gate:stage1`（先 `pnpm build`，再 `electron . --stage1-gate`）。

- 只在未打包（`!app.isPackaged`）时识别 `--stage1-gate` 和内部子进程参数 `--stage1-gate-child=…`；打包版忽略这些参数，按正常启动。
- userData 在 app ready 之前就切到 `%TEMP%\km-stage1-gate-*\userData`，不读写 `%APPDATA%\knowmate`。门禁不 `registerIpc`、不 `createWindow`。结束时删除临时目录：Chromium 仍占用文件时，交给分离的清理进程在门禁进程退出后删除。
- 子进程的 `--gate-user-data` 必须位于系统临时目录下的 `km-stage1-gate-*` 中，否则在 ready 之前就以退出码 1 结束。
- 退出码：0 表示自动用例全部 PASS；1 表示有 FAIL、BLOCKED 或门禁异常。任一 FAIL 或 BLOCKED，结论都是不允许进入阶段 2。
- TC-EX-06 自动做两阶段：阶段 A 子进程导入 FX-SLOW，进入 `parsing` 后被强制结束；阶段 B 用同一个临时 userData 重新启动，断言 `interrupted`。
- 门禁用 `setDefaultAudience('student')` 等价代替 TC-MAIN-01 中「在设置页选人群」；UI 选择并重启的步骤须手工补测并记入报告。

### 4.2 阶段 2

执行：TC-MAIN-02、03、07、08；TC-CITE-01～07。  

**切片 1（模型设置，已完成）：** 提前覆盖 TC-SEC-01～04（完整 TC-SEC 仍在阶段 4 复验）。命令：`pnpm check:settings`、`node scripts/ui-check-settings.mjs`。报告 [stage2-slice1-settings-20261130.md](./test-reports/stage2-slice1-settings-20261130.md)。

**切片 2 前置（文档，2026-11-30）：** 流式方案 B 与 learning IPC / messages DDL 已写入 IPC_API §8、DATABASE §9.1、[ADR](./adr/ADR-20261130-learning-stream.md)。无新的自动化门禁命令（实现切片再补）。

**直接解答（已完成，2026-11-30）：** `pnpm check:learning`（临时 userData + 假模型）。报告 [stage2-direct-answer-20261130.md](./test-reports/stage2-direct-answer-20261130.md)。覆盖 TC-MAIN-02/08 子集、TC-EX-08/10、停止、孤儿修复、非整本上下文日志。TC-CITE-07 与费曼仍未做。

额外检查：一次学习请求上下文未含整本文档（日志 `[learning.context] no_full_pdf=true`）。

### 4.3 阶段 3

执行：TC-MAIN-04～06；TC-QUIZ-01～08。  
不将 TC-QUIZ-09～12 作为 V1.0 门禁。

### 4.4 阶段 4

执行：TC-SEC-01～06；补跑第 16 章未跑项；对照 PRD 16.1 完成定义。

---

## 5. 结果记录模板

```text
测试轮次：
阶段：
日期：
环境：Windows 版本 / 应用版本或 commit：
模型 Endpoint：（可写「已配置/未配置」，勿写密钥）

| 用例 ID | 结果 | 备注 |
|---------|------|------|
| TC-…    | PASS/FAIL | |

结论：是否允许进入下一阶段：
```

报告文件放在 `docs/test-reports/`；阶段 1 门禁报告：[stage1-gate-20261130.md](./test-reports/stage1-gate-20261130.md)。

---

## 6. 模型相关测试注意

1. 无有效模型时，仍须验证「不生成学习回答 + 可浏览资料」。  
2. 一般知识与链接用例依赖模型是否返回 URL；失败路径也要测。  
3. 不要把真实密钥写入报告或仓库。

---

## 7. 修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-11-16 | 独立测试说明；用例仍以 PRD 为准；夹具 TODO |
| 0.2 | 2026-11-18 | 对齐 PRD 1.6：阶段 1 按知识库用例执行，不再验收工作区；召回自检改为全库默认与对话范围 |
| 0.3 | 2026-11-30 | 阶段 1 夹具补齐（真加密 FX-ENCRYPT、FX-LARGE / FX-SLOW 运行时生成、FX-PARTIAL 真实单页失败、中文正文字体）；写明门禁入口 `pnpm gate:stage1` 及仅开发可用的限制；首份门禁报告 |
| 0.4 | 2026-11-30 | §4.2：切片 1 完成说明；切片 2 前置与「直接解答」验收草稿 |
| 0.5 | 2026-11-30 | 直接解答：`pnpm check:learning` 与报告路径 |
