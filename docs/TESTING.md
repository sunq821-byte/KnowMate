# 知伴 PC（KnowMate）测试说明

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | 测试计划与执行说明 |
| 对应用例真相源 | [PRD.md](./PRD.md) 第 16 章（TC-*） |
| 阶段门禁 | [ROADMAP.md](./ROADMAP.md) |
| 文档状态 | 已确认初稿（夹具落地后回写路径；2026-11-18 补充知识库口径） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-12-02（阶段 4 第三刀：§16.1 签核 §4.4.3） |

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

执行：TC-MAIN-02、03、07、08、09、10、11；TC-CITE-01～07；回归 TC-EX-08/09/10。  
（对齐 PRD §18.3 进入阶段 3 条件。）

**自动门禁入口：** `pnpm check:stage2`（先 `pnpm build`，再 `electron . --stage2-gate`）。

- 临时 userData 规则与阶段 1 门禁相同（`km-stage1-gate-*`）。
- 内含完整 `check:learning`，并补 MAIN-09/10/11、CITE-01～06、EX-09、MAIN-08 parsing。
- 退出码 0 = 自动项全部 PASS → **允许进入阶段 3**；1 = 否。
- MANUAL：`/`/`+` UI 范围选择器（自动化已用 `setScope` / conversation 导入等价，不阻塞自动结论）。

**门禁记录（2026-11-30）：** 自动 ALL PASS。报告 [stage2-gate-20261130.md](./test-reports/stage2-gate-20261130.md)。**允许进入阶段 3：YES。**

**切片归档：**

| 切片 | 命令 / 报告 |
|------|-------------|
| 模型设置 | `pnpm check:settings`；[stage2-slice1-settings-20261130.md](./test-reports/stage2-slice1-settings-20261130.md) |
| 直接解答 | `pnpm check:learning`；[stage2-direct-answer-20261130.md](./test-reports/stage2-direct-answer-20261130.md) |
| AI 说明 | 含于 `check:learning`；[stage2-ai-explain-20261130.md](./test-reports/stage2-ai-explain-20261130.md) |
| 费曼/西蒙 | 含于 `check:learning`；[stage2-skills-feynman-simon-20261130.md](./test-reports/stage2-skills-feynman-simon-20261130.md) |

额外检查：一次学习请求上下文未含整本文档（日志 `[learning.context] no_full_pdf=true`；门禁 TC-CITE-06）。

### 4.3 阶段 3

执行：TC-MAIN-04～06；TC-QUIZ-01～08。  
不将 TC-QUIZ-09～12 作为 V1.0 门禁。

#### 4.3.1 第一刀：复述反馈（FR-UND-001）

| 项 | 说明 |
|----|------|
| 主验收 | **TC-MAIN-04**：故意遗漏要点的自述 → 指出具体卡壳 + 来源 + 非测评声明 |
| 补充对照 | FR-UND-001：分类反馈；资料不足不给对错；失败重试原文仍在；无掌握百分比 |
| 需要再看 | 有遗漏/卡壳时落库；`needReview:list` 重启可查；`remove` 软删后默认 list 不可见 |
| 回归 | `pnpm check:stage2`、`check:learning`、`check:settings`、`gate:stage1` 不回退 |
| 工程 | typecheck；`lint --quiet` 0 error |
| 报告 | `docs/test-reports/stage3-self-explain-YYYYMMDD.md` |
| 自动化 | `pnpm check:self-explain`（2026-11-30：8/8 PASS）；报告 [stage3-self-explain-20261130.md](./test-reports/stage3-self-explain-20261130.md) |

常量待验证：`SHORT_INPUT_MAX=20`（字）、知识点截断 `N=40`。

#### 4.3.2 阶段 3 整包门禁

对齐 PRD 18.4 进入条件（TC-MAIN-04～06、TC-QUIZ-01～08；**不含** QUIZ-09～12）。

| 项 | 说明 |
|----|------|
| 命令 | `pnpm check:stage3` → `electron . --stage3-gate` |
| 实现 | `src/main/gate/stage3Check.ts`：子进程串跑 self-explain / quiz / review / learning；本进程 TC-MAIN-06 关库重开 |
| 覆盖映射 | MAIN-04→self-explain；MAIN-05→quiz；MAIN-06→关库重开；QUIZ-01～05/08→quiz；QUIZ-06→review；QUIZ-07→learning（费曼 direct_answer） |
| 回归（门禁外或随后执行） | `check:settings`、`check:stage2`、`gate:stage1`；typecheck；相关 lint 0 error |
| MANUAL | `MANUAL-TC-MAIN-06-UI`：真退出再打开抽验；**不阻塞**自动结论 |
| 通过标准 | 自动项全部 PASS → **允许进入阶段 4：YES** |
| 报告 | `docs/test-reports/stage3-gate-YYYYMMDD.md` |
| 排除 | TC-QUIZ-09～12；wipeAll / TC-SEC；置顶 |

**门禁记录（2026-12-02）：** 自动 ALL PASS。报告 [stage3-gate-20261202.md](./test-reports/stage3-gate-20261202.md)。**允许进入阶段 4：YES。**（`MANUAL-TC-MAIN-06-UI` 建议抽验，不阻塞。）

三刀切片报告：[stage3-self-explain-20261130.md](./test-reports/stage3-self-explain-20261130.md)、[stage3-quiz-20261130.md](./test-reports/stage3-quiz-20261130.md)、[stage3-review-20261202.md](./test-reports/stage3-review-20261202.md)。

### 4.4 阶段 4

执行：TC-SEC-01～06；补跑第 16 章未跑项；对照 PRD 16.1 完成定义。

#### 4.4.1 第一刀：删除全部数据 + TC-SEC 收口（FR-SET-003）

| 项 | 说明 |
|----|------|
| 主验收 | **TC-SEC-06** / **TC-DATA-04**：wipe 后旧 chunk 不可召回；重启（关库重开）仍空库、`hasKey=false`；`learning:ask` → `E_MODEL_NOT_CONFIGURED` |
| 补强 | **TC-SEC-05**：学习/出题 HTTP 仅打到已配置 endpoint；旁路端口无请求；无第三方统计 URL |
| 回归 | `pnpm check:settings`（TC-SEC-01～04）不回退；`check:stage3` / `check:stage2` / `gate:stage1` |
| FR-SET-003 UI | 二次确认文案含知识库/资料/对话/练习/记录/密钥不可恢复；取消则数据仍在；失败不伪造成功 |
| 自动化 | `pnpm check:wipe` → `electron . --wipe-check`（含 SEC-05/06、DATA-04；内嵌或随后跑 settings） |
| 报告 | `docs/test-reports/stage4-wipe-sec-YYYYMMDD.md` |
| 不做 | 置顶、打包/asarUnpack、QUIZ-09～12 |

**切片记录（2026-12-02）：** `pnpm check:wipe` ALL PASS；`check:settings` 未回退。报告 [stage4-wipe-sec-20261202.md](./test-reports/stage4-wipe-sec-20261202.md)。

#### 4.4.2 第二刀：Windows 打包（electron-builder + DEPLOYMENT）

| 项 | 说明 |
|----|------|
| 主验收 | `asarUnpack` 后 Main 可加载 better-sqlite3；`build:unpack` 启动建库；包内无 fixtures/scripts/docs |
| 门禁 | 打包进程 `--stage1-gate` 等无效（`app.isPackaged`） |
| 文档 | [DEPLOYMENT.md](./DEPLOYMENT.md)；TECH_STACK §4.4 |
| 回归 | 开发态 `check:wipe` / `check:stage3` / `gate:stage1` |
| 报告 | `docs/test-reports/stage4-packaging-YYYYMMDD.md` |
| 不做 | 置顶、真自动更新、§16.1 全文、mac/linux 实机、QUIZ-09～12 |

**切片记录（2026-12-02）：** unpack + NSIS 产出；冒烟建库与门禁忽略 PASS；三门禁回归 PASS。报告 [stage4-packaging-20261202.md](./test-reports/stage4-packaging-20261202.md)。

#### 4.4.3 第三刀：PRD §16.1 完成定义签核

| 项 | 说明 |
|----|------|
| 命令 | `pnpm check:stage4`：先 `pnpm build`，再串跑既有自动门禁（`--stage1-gate` → `--settings-check` → `--stage2-gate` → `--stage3-gate` → `--wipe-check`）。**不**新建断言；任一步非 0 即失败 |
| 脚本 | `scripts/check-stage4.mjs` |
| 签核报告 | `docs/test-reports/stage4-v1-signoff-YYYYMMDD.md` |
| 通过标准 | PRD §16.1 六条均有 **PASS 证据**（自动或已记录 MANUAL）；排除项标明「不进入 V1.0」 |
| 结论句 | **V1.0（MVP）工程完成：YES/NO**；若 YES → ROADMAP 阶段 4 **完成** |
| 排除（勿当缺陷） | 置顶、签名/SmartScreen、真自动更新、mac/linux、P1 QUIZ-09～12；OCR / 坐标高亮 / DOCX / 复习日历 / 账号付费 / 自制技能 / 网络题 / 网页核验 / 复杂改题（见 PRD §16.1 与 §6.6） |
| MANUAL | 仅允许 §16.1 未覆盖且无法自动的 UI 抽验；须写步骤；**默认不阻塞** YES，除非触及完成定义正文 |
| 不做 | 置顶 Schema、无证据写 PASS、把 P1 写成 V1.0 完成条件 |

**切片记录（2026-12-02）：** `pnpm check:stage4` ALL PASS；§16.1 六条 PASS；**V1.0（MVP）工程完成：YES**。报告 [stage4-v1-signoff-20261202.md](./test-reports/stage4-v1-signoff-20261202.md)。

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
| 0.6 | 2026-11-30 | §4.2 阶段 2 门禁：`pnpm check:stage2`；MAIN-09/10/11 与 CITE 全表；允许进入阶段 3 |
| 0.7 | 2026-11-30 | §4.3.1 阶段 3 第一刀复述反馈验收（TC-MAIN-04、need_review、回归命令） |
| 0.8 | 2026-12-02 | §4.3.2 阶段 3 整包门禁：`pnpm check:stage3`；允许进入阶段 4 |
| 0.9 | 2026-12-02 | §4.4.1 阶段 4 第一刀：wipeAll / TC-SEC-05/06、TC-DATA-04；`pnpm check:wipe` |
| 1.0 | 2026-12-02 | §4.4.2 打包刀记录；§4.4.3 §16.1 签核：`pnpm check:stage4` |
