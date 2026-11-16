# 知伴 PC（KnowMate）技术选型

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | 知伴 PC 技术选型 |
| 对应产品 | 知伴 PC（KnowMate）V1.0 |
| 对应需求 | [PRD.md](./PRD.md) 文档版本 1.5（已确认开发基线） |
| 文档状态 | 已确认（开发基线；P0 工程化修订 2026-11-16） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-11-16 |
| 范围 | 桌面壳、主语言、UI、本地存储、PDF 与检索、模型调用、原生模块与密钥约定。不代替 PRD |

产品「做什么、验收什么」以 PRD 为准。本文只回答「用什么实现、为什么这样选」。更换技术须先改本文并征得同意，再改代码。

相关文档：[ARCHITECTURE.md](./ARCHITECTURE.md)、[DATABASE.md](./DATABASE.md)、[IPC_API.md](./IPC_API.md)、[AI_DESIGN.md](./AI_DESIGN.md)

**仓库现状（事实）：** 尚无 `package.json`、无 lockfile、无业务代码。下文「已确认选型」是设计约定，不是已安装依赖。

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
| PDF 与切块 | 应用内管线 | 库名 TODO；不做 OCR |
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

在 **尚无 package.json** 的前提下，约定如下完整流程（实现脚手架时必须遵守，禁止只写 `pnpm rebuild`）：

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
| 打包器（electron-builder / 其他） | **TODO（未确定）** | 不虚构 `package.json` scripts |
| 原生模块 | 设计约定 | 打包前须已按**目标 Electron 版本**重建；打包工具通常需 **asarUnpack**（或等价）解开 `better-sqlite3` 原生文件，避免 asar 内无法加载 `.node` |
| 具体 asarUnpack 配置 | **TODO** | 打包器选定后写入后续 `DEPLOYMENT.md` 与本文附录 |

**阶段 1：** 以「`pnpm dev` 能打开窗并读写 SQLite」为重建成功标准；不阻塞于安装包。

---

## 5. 逻辑架构图（与 ARCHITECTURE 统一）

见 [ARCHITECTURE.md](./ARCHITECTURE.md) §3。本文不重复画第二套不一致的图。

原则（与架构文档一致）：

1. UI 不直连数据库；密钥不以长期明文留在 Renderer。
2. 检索先于生成；禁止整本 PDF 送模型。
3. 工作区隔离在数据层强制执行。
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
| 版本钉扎 | **TODO**：`package.json` 落地后回写确切 Electron 版本，并核对该版本官方 safeStorage 页面 |

若 `isAsyncEncryptionAvailable()` 为 false：不得宣称已安全保存；学习功能保持未配置（对齐 PRD）。

---

## 7. 中文 FTS5（阶段 1 索引前必须决策）

### 7.1 问题事实

SQLite FTS5 内置 **`unicode61`** 按 Unicode 字母/数字连续段切词。连续汉字常被当成**一个超长 token**，导致「查询子串无法命中句中词」——对中文教材召回风险高。

因此：

- DATABASE / 本文中的任何 `tokenize = 'unicode61'` **仅为示意或对照，不是最终实现**。
- **未完成中文检索技术决策与最小验证之前，不得将 unicode61 直接定为生产索引方案。**

### 7.2 候选方案（均未替你拍板）

| 方案 | 适用条件 | 限制 | 最小验证方式 |
|------|----------|------|--------------|
| A. 应用层 CJK bigram 预处理后再进 FTS | 可接受索引略增；希望沿用 FTS MATCH | 需查询侧同样 bigram 化；英文混排要测 | 用 3～5 段中文教材片段：二字词命中率肉眼可接受 |
| B. FTS5 `trigram` | 需要子串；可接受三字粒度 | 二字词弱；索引更大 | 同上用例对比 A |
| C. 范围内 `LIKE %词%`（可作兜底或首版） | 单工作区、章节范围小 | 不能当全库扫描方案；性能随语料变差 | 章节范围内延迟可接受 |
| D. 自定义/第三方 CJK tokenizer | 愿维护原生扩展 | 复杂度与打包成本高，**不适合当 MVP 默认** | 仅当 A/B/C 验证失败再评估 |

**决策门禁：** 见 [ROADMAP.md](./ROADMAP.md) 阶段 1 文档门禁——须有「已决策」或「已立项的验证任务 + 临时策略（如章节内 LIKE 兜底）」书面结论，才能宣称索引完成。

### 7.3 与验收的关系

PRD 不规定召回率百分比，但要求能按范围返回片段且不跨工作区。中文完全无法命中会导致主路径不可用——故本决策 **阻塞「FTS 可学习」切片**，不阻塞空窗脚手架。

---

## 8. 与 PRD 能力对应 / 非范围

与修订前相同：工作区→SQLite；导入→Main 文件；解析检索→队列+FTS；学习→Main Prompt+HTTP；设置→safeStorage。  
V1.0 不做：非 Windows 验收、OCR、云同步、向量库、离线大模型、提示词 IDE。

---

## 9. 仍待落地回写

| 项 | 阻塞？ | 说明 |
|----|--------|------|
| Electron / 依赖精确版本 | 否（脚手架时定） | 回写附录 |
| PDF npm 库 | 阻塞解析切片，不阻塞空窗 | 候选后测 |
| 切块大小 | 解析切片 | 默认可调 |
| **中文 FTS 最终方案** | **阻塞索引完成验收** | §7 |
| 打包器与 asarUnpack | 否（阶段 4） | |
| postinstall 脚本原文 | 脚手架时 | 按 §4.2 |

---

## 10. 附录：已落地依赖

以 `pnpm-lock.yaml` 为准；下表为脚手架切片 1 回写快照（2026-11-16）：

| 依赖 | 版本 | 用途 |
|------|------|------|
| electron | 44.11.3 | 桌面壳 |
| electron-vite | 6.0.0 | Main/Preload/Renderer 构建 |
| electron-builder | 26.18.0 | 打包与 `install-app-deps` |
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
