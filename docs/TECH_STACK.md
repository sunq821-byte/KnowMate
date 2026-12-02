# 知伴 PC（KnowMate）技术选型

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | 知伴 PC 技术选型 |
| 对应产品 | 知伴 PC（KnowMate）V1.0 |
| 对应需求 | [PRD.md](./PRD.md) 文档版本 1.6（2026-11-18 已确认：全局知识库，废弃工作区容器） |
| 文档状态 | 已确认（开发基线；2026-11-18 同步容器模型，技术栈不变） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-12-02（阶段 4 打包：electron-builder + asarUnpack） |
| 范围 | 桌面壳、主语言、UI、本地存储、PDF 与检索、模型调用、原生模块与密钥约定。不代替 PRD |

产品「做什么、验收什么」以 PRD 为准。本文只回答「用什么实现、为什么这样选」。更换技术须先改本文并征得同意，再改代码。

相关文档：[ARCHITECTURE.md](./ARCHITECTURE.md)、[DATABASE.md](./DATABASE.md)、[IPC_API.md](./IPC_API.md)、[AI_DESIGN.md](./AI_DESIGN.md)、[DEPLOYMENT.md](./DEPLOYMENT.md)

**仓库现状（事实）：** 切片 5：中文 FTS **已决策方案 A（CJK bigram + unicode61）**；`chunks_fts` 已建并与发布/删除双写；`knowmate:retrieval:search` 可按 scope 召回。Main：`pdf-lib` + `pdfjs-dist` + SQLite FTS5。Renderer 不得引用 pdf / sqlite。userData 固定 `knowmate`。

---

## 2. 已确认选型

| 层级 | 选定方案 | 说明 |
|------|----------|------|
| 桌面壳 | Electron | Windows 个人学习应用 |
| 主语言 | TypeScript | 主进程与渲染进程统一 |
| 脚手架 / 构建 | **electron-vite** | 开发与打包前构建 |
| 包管理 | **pnpm** | 与 electron-vite 常用组合 |
| UI | React + **Ant Design** | MVP 交付速度优先 |
| 本地数据库 | SQLite（仅 Main） | 见 DATABASE |
| SQLite 驱动 | **better-sqlite3** | 同步 API；须按 Electron ABI 重建 |
| 检索 | **SQLite FTS5 关键词检索** | V1.0 不做向量库；中文方案见 §7 |
| PDF 与切块 | 应用内管线 | **校验：`pdf-lib`**；**抽正文/书签：`pdfjs-dist`（legacy，切片 4）**；切块默认按页+字符窗（待验证）；不做 OCR；FTS 见切片 5 |
| 模型调用 | 用户自备 OpenAI 兼容 Chat Completions | 含流式降级 |
| 密钥存储 | Electron **safeStorage**（优先 Async API） | 见 §6；非绝对防恶意软件 |

综合形态（三层与 ARCHITECTURE 一致）：

```text
Renderer（React + Ant Design）
        │ contextBridge（白名单 API）
Preload（薄封装，无 DB / 无长期明文 Key）
        │ ipcRenderer.invoke / on
Main（Electron + TS）
  · 业务服务 · better-sqlite3 · PDF/FTS · 模型 HTTP · safeStorage · shell 校验打开
```

---

## 3. 为何这样选（摘要）

| 决策 | 采用 | 主要权衡 |
|------|------|----------|
| Electron | 是 | 生态成熟；包体与内存偏大，V1.0 接受 |
| electron-vite | 是 | 开发快；相对 forge 配置面更小 |
| Ant Design | 是（MVP） | 树/表单快；视觉偏后台可接受 |
| SQLite + FTS5 | 是 | 简单可测；**不是**语义向量检索 |
| better-sqlite3 | 是 | Main 内同步事务清晰；代价是原生重建 |
| 无独立向量库 | V1.0 | 降低依赖与验收复杂度 |

---

## 4. better-sqlite3 与 Electron 原生模块（工程约定）

### 4.1 ABI 问题（原因）

`better-sqlite3` 含原生 `.node` 插件。Electron 内置的 Node ABI **通常不等于** 开发机系统 Node 的 ABI。  
若按系统 Node 编译，启动 Main 时常见错误：`NODE_MODULE_VERSION` mismatch（「compiled against a different Node.js version」）。

**影响范围：** 所有依赖该原生绑定的开发与打包流程。  
**适用范围：** Windows 本机开发与后续 Windows 安装包。

### 4.2 开发期重建方案（设计约定，待脚手架落地回写脚本名）

脚手架已有 `package.json`，且 `postinstall` / `rebuild:native` 使用 `electron-builder install-app-deps`。DB 切片加入 `better-sqlite3` 时必须遵守下列流程（禁止只写针对系统 Node 的 `pnpm rebuild`）：

1. 使用 **pnpm** 安装依赖（`better-sqlite3` 放在 `dependencies`，供 Main 使用）。
2. **不要**指望 `pnpm rebuild better-sqlite3` 单独解决 Electron 运行问题——它通常按**当前系统 Node**重建，而不是 Electron。
3. 安装后必须执行 **面向 Electron 的原生依赖安装/重建**，任选其一作为项目标准（脚手架时二选一写死并回写本文附录）：
   - **推荐默认：** `electron-builder install-app-deps`（常见于 `postinstall`）
   - **等价备选：** `@electron/rebuild`（或历史包名 `electron-rebuild`）针对 `better-sqlite3` 重建
4. 将上述命令写入 `postinstall`（或显式 `pnpm rebuild:native`），保证每次 `pnpm install` 后 Main 能加载正确 ABI。
5. **pnpm 注意：**
   - 原生模块在 pnpm 严格隔离下偶发链接/构建问题；若安装失败，优先查官方/社区对 pnpm + native 的惯例（如 `onlyBuiltDependencies`、必要时的 hoist 配置），**具体字段以脚手架实测为准，此处不虚构 `.npmrc` 全文**。
   - Windows 上需可用的构建工具链（常见为已安装的 VS Build Tools）；缺失时安装失败，不得改用「把 DB 放进 Renderer」绕过。

### 4.3 electron-vite 与 external

依据 electron-vite 依赖处理文档的默认行为：

- Main / Preload：`package.json` 的 `dependencies` **默认 external，不打进 bundle**。
- 原生 addon **禁止**被完整 bundle；若关闭 `externalizeDeps` 全量打包，必须把 `better-sqlite3` 列入 `rollupOptions.external`。

**本项目约定：**

- `better-sqlite3` **仅**在 Main 引用。
- 保持 Main 对 dependencies 的 external 默认行为；若自定义打包策略，必须显式 external `better-sqlite3`。
- Renderer **禁止** import `better-sqlite3`。

### 4.4 打包期处理

| 项 | 状态 | 约定 |
|----|------|------|
| 打包器 | **已选定 electron-builder**（版本以 `pnpm-lock.yaml` 为准；附录快照见 §10） | 与现有 `postinstall` / `rebuild:native`（`install-app-deps`）一致；脚本：`build:unpack`、`build:win` |
| 原生模块 | **已约定** | 打包前须已按**目标 Electron 版本**重建（`pnpm rebuild:native`）。yml 中 `npmRebuild: false`，打包阶段不再自动 rebuild，避免与 ABI 流程打架 |
| asarUnpack | **已落地** | `electron-builder.yml`：`**/better-sqlite3/**`、`**/*.node`（另保留 `resources/**`）。细则与验收见 [DEPLOYMENT.md](./DEPLOYMENT.md) |

**阶段 1 开发标准不变：** `pnpm dev` 能开窗并读写 SQLite。安装包冒烟按 DEPLOYMENT §7。

---

## 5. 逻辑架构图（与 ARCHITECTURE 统一）

见 [ARCHITECTURE.md](./ARCHITECTURE.md) §3。本文不重复画第二套不一致的图。

原则（与架构文档一致）：

1. UI 不直连数据库；密钥不以长期明文留在 Renderer。
2. 检索先于生成；禁止整本 PDF 送模型。
3. 召回范围在数据层强制执行：仅已发布片段；New Chat 默认全库；对话可收窄到教材或章节。没有工作区隔离条件。
4. 技术选型不改变 PRD 产品规则。

---

## 6. safeStorage（密钥）

### 6.1 用途与流程（设计约定）

1. 用户在设置页提交 endpoint、model、API Key，并确认送出说明（PRD FR-SET）。
2. Main 在 **`app.whenReady()` 之后** 调用 safeStorage，将 Key 加密为密文字节，写入本地配置存储（见 DATABASE `app_settings`，存密文而非明文）。
3. 发起模型请求前，Main 解密得到明文，仅用于构造 HTTP `Authorization`，用后不落盘、不写日志、不经 IPC 回传全文给 Renderer。
4. 设置页只显示「已配置」掩码；更换 Key 须重新输入完整 Key。

### 6.2 何时可调用

- 必须在应用 **ready 之后**（官方：Windows 上同步可用性与 ready 相关；异步 API 亦应在 ready 后初始化）。
- 不得在模块顶层、ready 前同步加密导致失败却被当成「未配置成功」。

### 6.3 Windows 保护边界（官方语义）

Electron 文档：Windows 使用 **DPAPI**。通常仅**同一 Windows 用户**可解密；**不能**防止**同一用户会话下其他应用/进程**读取并解密。  
因此：safeStorage 是「防其他用户、防明文落盘」的合理默认，**不是**「抵御本机恶意程序」的完整方案。与 PRD「密钥掩码、不进日志」叠加使用。

### 6.4 同步 vs 异步 API

| 事项 | 约定 |
|------|------|
| 官方趋势 | Electron 文档标明同步 API（`isEncryptionAvailable` / `encryptString` / `decryptString`）**已弃用**，并写明将在 **Electron 46** 移除；推荐 Async：`isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync` |
| 本项目 | **优先实现 Async API**。脚手架锁定的 Electron 主版本若仍提供同步 API，也勿新增同步调用路径 |
| 版本钉扎 | 已安装 Electron **44.11.3**；其 `electron.d.ts` 含 `isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync`（返回 `{ shouldReEncrypt, result }`）。同步 API 在 45 起弃用、46 移除，本项目没有同步调用路径 |

若 `isAsyncEncryptionAvailable()` 为 false：不得宣称已安全保存；学习功能保持未配置（对齐 PRD）。

### 6.5 阶段 2 切片 1 落地约定

**密钥保存（`src/main/services/secretStore.ts`、`settingsService.ts`）**

- 只用 Async API；`app` 未 ready 时视为不可用。
- `save` 先加密、后写库。不可用、加密抛错、结果为空或含明文，一律 `E_SAVE_FAILED`「密钥未能安全保存，本次配置未保存」，**不写入任何字段**，`modelConfigured` 保持原状。
- 密文 base64 存 `app_settings.key_ciphertext`；`apiKey` 不传表示不更换，首次保存必须传。
- 解密发现 `shouldReEncrypt` 时，尽力用新密钥重新加密；失败不影响本次使用。解密失败抛 `E_MODEL_NOT_CONFIGURED`「已保存的密钥无法读取，请重新输入密钥」。
- 模型是否已配置（`modelConfigured`）= 地址、模型名、密钥、送出说明确认四项齐全（`src/shared/modelConfig.ts`）。

**测试连接请求形态（假设，待验证）**

- `POST {endpoint 去掉末尾 /}/chat/completions`，endpoint 自带的查询串保留。
- 请求头 `Authorization: Bearer <key>`；请求体 `{ "model", "messages": [{ "role": "user", "content": "ping" }], "max_tokens": 1, "stream": false }`。
- 使用 `net.fetch`，`redirect: 'error'`（不跟随重定向，避免把 Authorization 带到别处）；超时 15 秒；响应体最多读 1 MB。
- 2xx 且 `choices[0]` 含 `message` 对象或 `text` 字符串才算成功。
- **待验证：** 目前只用本地假服务（`scripts/mock-model-server.mjs`）验证，没有用任何真实服务商验证。部分兼容服务不接受 `max_tokens`，或使用不同路径；遇到时按实际情况调整本约定，不要静默放宽。

**错误码映射（沿用 PRD 第 13 章，没有新增码）**

| 情形 | code | 面向用户的提示 |
|------|------|----------------|
| 未配置完整 | `E_MODEL_NOT_CONFIGURED` | 尚未配置模型：请先保存服务地址、模型名和密钥 |
| 连接失败 / 断开 | `E_NETWORK` | 地址无法连接：请检查服务地址和网络 |
| HTTP 401 / 403 | `E_MODEL_UNAVAILABLE` | 认证失败：服务拒绝了该密钥，请检查或更换密钥 |
| 其他非 2xx | `E_MODEL_UNAVAILABLE` | 服务返回异常：请检查服务地址和模型名（HTTP n） |
| 15 秒无响应 | `E_MODEL_TIMEOUT` | 连接超时：服务在 15 秒内没有响应 |
| 2xx 但无法识别 | `E_OUTPUT_INVALID` | 返回无法识别：请确认地址指向兼容 Chat Completions 的接口 |

认证失败与「服务异常」共用 `E_MODEL_UNAVAILABLE`（第 13 章没有单独的认证错误码），靠 message 文案区分。

**日志与泄漏防护**

- 失败只记录 `safeTarget`（origin + path，不含查询串）和状态类别；响应体、请求头永不写入日志，也永不进入 IPC message。
- `redact()` 对残余文本剥除已知密钥、`Bearer …`、`sk-…`、`key/token` 类查询参数。
- IPC handler 只放行带 message 的受控 `E_*` 错误；其他异常统一为「操作失败，请重试」。

**已知限制：硬杀进程可能使刚保存的密钥失效**

首次加密时 Chromium 会生成 DPAPI 保护的主密钥，写入 `{userData}/Local State`，该文件是延迟写盘。若在**首次保存后几秒内**进程被强制结束（崩溃、任务管理器结束进程），主密钥可能没落盘，重启后旧密文无法解开。表现为：设置页仍显示「已配置」，测试连接和后续学习请求提示「已保存的密钥无法读取，请重新输入密钥」，用户用「更换密钥」重新输入即可恢复。正常退出或等待十几秒后再退出不受影响（`scripts/ui-check-settings.mjs` 复现并验证过）。当前不做额外缓解，因为没有公开 API 可以强制刷新该文件。

---

## 7. 中文 FTS5（阶段 1 索引前必须决策）

### 7.1 问题事实

SQLite FTS5 内置 **`unicode61`** 按 Unicode 字母/数字连续段切词。连续汉字常被当成**一个超长 token**，导致「查询子串无法命中句中词」——对中文教材召回风险高。

因此：

- DATABASE / 本文中的任何 `tokenize = 'unicode61'` **仅为示意或对照，不是最终实现**。
- **未完成中文检索技术决策与最小验证之前，不得将 unicode61 直接定为生产索引方案。**

### 7.2 候选方案

| 方案 | 适用条件 | 限制 | 最小验证方式 |
|------|----------|------|--------------|
| A. 应用层 CJK bigram 预处理后再进 FTS | 可接受索引略增；希望沿用 FTS MATCH | 需查询侧同样 bigram 化；英文混排要测 | 用 3～5 段中文教材片段：二字词命中率肉眼可接受 |
| B. FTS5 `trigram` | 需要子串；可接受三字粒度 | 二字词弱；索引更大 | 同上用例对比 A |
| C. 范围内 `LIKE %词%`（可作兜底或首版） | 用户已选定的教材或章节，范围小 | 不能当全库扫描方案。New Chat 默认是全库，此方案不得充当默认路径 | 选定范围内延迟可接受 |
| D. 自定义/第三方 CJK tokenizer | 愿维护原生扩展 | 复杂度与打包成本高，**不适合当 MVP 默认** | 仅当 A/B/C 验证失败再评估 |

### 7.3 **已决策（切片 5，2026-11-19）= 方案 A**

**验证脚本：** `scripts/fts-cjk-probe.mjs`（5 段中文教材句 + 英文混排）。

| 对照 | 二字词「牛顿/郡县/勾股」 | 多字「第二定律/光合作用」 | 英文 API/OpenAI |
|------|--------------------------|---------------------------|-----------------|
| 原文 + `unicode61`（对照） | 全 MISS | 全 MISS | — |
| `tokenize='trigram'` | 二字 MISS | 可 HIT | — |
| **A：CJK bigram 后再 `unicode61`** | **全 HIT** | **HIT** | **HIT** |

**生产约定：**

1. FTS 表 `tokenize='unicode61'`，但**入库与查询的 `text` 必须先经同一套 CJK bigram 变换**（实现：`src/main/services/cjkBigram.ts`）。对连续汉字做邻接二字；长度为 1 的汉字单独成 token；`[A-Za-z0-9]+` 整词小写保留。标点丢弃。
2. 查询侧：对用户 query 做相同变换，再把各 token 以 FTS 短语 `"…"` AND 连接后 `MATCH`。
3. **禁止**把「未预处理的原文 + unicode61」当作生产方案；表中 `unicode61` 仅切分预处理后的 Latin/CJK-gram token。
4. **禁止** New Chat 全库路径使用 `LIKE` 扫库。方案 C 不采用。
5. 章节「扩大一次」本轮未做（严格章内）；债务见 ROADMAP。

**决策门禁：已关闭。**

### 7.4 与验收的关系

PRD 不规定召回率百分比，但要求能按对话范围返回片段：默认全库只命中已发布内容；指定教材或章节时不越出该范围。方案 A 已通过最小验证，切片 5 可宣称索引完成。

---

## 8. 与 PRD 能力对应 / 非范围

全局知识库 → SQLite；PDF 落在 `{userData}/files/{document_id}/`；导入 → Main 文件；解析检索 → 队列 + FTS（按 document / chapter / 全库 + published）；学习 → Main Prompt + HTTP；设置与全局默认人群 → safeStorage 以外的 `app_settings`（密钥仍只走 safeStorage）。  
V1.0 不做：非 Windows 验收、OCR、云同步、向量库、离线大模型、提示词 IDE、把工作区当作资料容器。

---

## 9. 仍待落地回写

| 项 | 阻塞？ | 说明 |
|----|--------|------|
| Electron / 依赖精确版本 | 否（脚手架时定） | 回写附录 |
| PDF npm 库 | 切片 4 已闭环 | `pdf-lib` 校验；`pdfjs-dist` 抽正文 |
| 切块大小 | 否（待验证） | 默认约 1200 字/块、重叠 100；见 parsePipeline 常量 |
| 学习上下文 TopK / 截断 | 否（待验证） | TopK=6；单片段 800 字；见 `directAnswer.ts` / `RETRIEVAL_MAX_HITS` |
| **中文 FTS** | **已关闭** | §7.3 方案 A；脚本 `scripts/fts-cjk-probe.mjs` |
| 切块大小 | 解析切片 | 默认可调 |
| **中文 FTS 最终方案** | **阻塞索引完成验收** | §7 |
| 打包器与 asarUnpack | **已关闭（阶段 4）** | electron-builder + DEPLOYMENT；见 §4.4 |
| postinstall 脚本原文 | 脚手架时 | 按 §4.2 |

---

## 10. 附录：已落地依赖

以 `pnpm-lock.yaml` 为准；下表为切片 3 回写快照（2026-11-19）：

| 依赖 | 版本 | 用途 |
|------|------|------|
| electron | 44.11.3 | 桌面壳 |
| electron-vite | 6.0.0 | Main/Preload/Renderer 构建 |
| electron-builder | 26.18.0 | 打包与 `install-app-deps`（含 Electron ABI 重建） |
| better-sqlite3 | 13.2.0 | Main 侧 SQLite（须 `rebuild:native`） |
| pdf-lib | 1.17.1 | Main：PDF 魔数后结构校验、加密探测、页数；不抽正文 |
| pdfjs-dist | 6.5.438 | Main：legacy build 按页抽文本 + outline 书签；不渲染 UI |
| react / react-dom | 19.3.1 | UI |
| antd | 5.29.3 | 组件库 |
| typescript | 5.9.3 | 类型检查 |
| vite | 8.3.8 | 由 electron-vite 调用 |

### 10.1 BrowserWindow `sandbox` 说明（切片 1）

| 项 | 约定 |
|----|------|
| `contextIsolation` | `true`（强制） |
| `nodeIntegration` | `false`（强制） |
| `sandbox` | **当前为 `false`** |

**原因：** 使用 electron-vite 默认将 preload 打包为 CJS（`require('electron')`）。切片 1 实测在 `sandbox: true` 时 preload 未能完成 `contextBridge.exposeInMainWorld('knowmate', …)`，Renderer 侧 `window.knowmate` 为 `undefined`。按 [ARCHITECTURE.md](./ARCHITECTURE.md) §4.1，关闭 sandbox 须记录原因；硬性隔离仍由 contextIsolation + 无 nodeIntegration 保证。

**后续：** 评估 electron-vite isolated/sandbox 推荐配置后，可再改为 `sandbox: true` 并删除本条例外。

---

## 11. 修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-11-16 | 初选 Electron + TS + React + SQLite + OpenAI 兼容 |
| 0.2 | 2026-11-16 | 锁定 electron-vite、pnpm、Ant Design、FTS5、better-sqlite3、safeStorage |
| 0.3 | 2026-11-16 | P0：原生 ABI 重建、electron-vite external、safeStorage 边界与 Async、中文 FTS 决策门禁；架构图与 ARCHITECTURE 对齐 |
| 0.4 | 2026-11-16 | 脚手架落地：回写依赖版本；记录 sandbox=false 原因 |
| 0.5 | 2026-11-18 | 对应 PRD 1.6：检索约束从工作区隔离改为全库默认 + 对话范围。Electron / SQLite / FTS5 / safeStorage 不变 |
| 0.6 | 2026-11-19 | 切片 3：选定 `pdf-lib` 做导入校验/加密/页数（Main only）；完整抽文本留给切片 4 |
| 0.7 | 2026-11-19 | 切片 4：选定 `pdfjs-dist` legacy 抽正文/书签；切块默认待验证；FTS 仍切片 5 |
| 0.8 | 2026-11-19 | 切片 5：中文 FTS 决策方案 A（CJK bigram）；关闭门禁 |
| 0.9 | 2026-11-30 | 阶段 2 切片 1：回写 Electron 44.11.3 的 safeStorage Async 核对结果；新增 §6.5（落地约定、测试连接请求假设、硬杀进程风险） |
| 1.0 | 2026-11-30 | 直接解答：学习上下文 TopK/截断待验证项 |
| 1.1 | 2026-12-02 | 阶段 4：§4.4 选定 electron-builder；asarUnpack 指向 yml；链到 DEPLOYMENT |
