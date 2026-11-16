# 知伴 PC（KnowMate）系统架构

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | 系统架构设计 |
| 对应需求 | [PRD.md](./PRD.md) 1.5 |
| 对应选型 | [TECH_STACK.md](./TECH_STACK.md) 0.3 |
| 文档状态 | 已确认初稿（含 P0 安全基线；无代码前为设计约定） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-11-16 |
| 范围 | 进程边界、安全基线、模块职责、数据流、任务模型。表字段见 DATABASE；通道见 IPC_API |

**仓库现状：** 无业务代码。本文描述目标架构，不描述已实现行为。

---

## 2. 目标与约束

1. 实现 PRD V1.0：本地教材、技能驱动、有出处、无账号。
2. 仅 Windows；数据默认本机。
3. UI 不直连 SQLite；密钥仅 Main + safeStorage 管理。
4. 检索先于生成；禁止整本 PDF 送模型。
5. 按 [ROADMAP.md](./ROADMAP.md) 分阶段交付。

---

## 3. 进程分层（与 TECH_STACK 统一）

```text
┌──────────────────────────────────────────────────────────┐
│ Renderer（React + Ant Design）                             │
│  页面：HOME / STUDIO / IMPORT / …（随阶段增加）            │
│  仅通过 window.knowmate.* 调用白名单 API                   │
└────────────────────────────▲─────────────────────────────┘
                             │ contextBridge
┌────────────────────────────┴─────────────────────────────┐
│ Preload                                                    │
│  暴露最小 API；转发 invoke/on；不持有 DB、不长期明文 Key     │
└────────────────────────────▲─────────────────────────────┘
                             │ IPC（校验后的载荷）
┌────────────────────────────┴─────────────────────────────┐
│ Main（Electron + TypeScript）                              │
│  窗口生命周期 · 业务服务 · better-sqlite3 · PDF/FTS         │
│  模型 HTTP · safeStorage · 校验后 openExternal             │
└──────────────────────────────────────────────────────────┘
```

建议源码分区（electron-vite 模板落地后若目录名不同，回写本节，职责不变）：

```text
src/main/
src/preload/
src/renderer/
src/shared/          # IPC 类型等（路径见 IPC_API TODO）
```

---

## 4. Electron 安全基线（阶段 1 起强制）

下列为 **硬性约定**。AI Coding 与人工实现均不得擅自改弱。

### 4.1 BrowserWindow.webPreferences

| 项 | 要求 | 说明 |
|----|------|------|
| `contextIsolation` | **`true`** | Renderer 与 preload 隔离 |
| `nodeIntegration` | **`false`** | Renderer 无 Node |
| `sandbox` | **默认建议 `true`** | 提高 Renderer 隔离。若与某 preload 依赖冲突，可改为 `false`，但必须在 TECH_STACK 附录记录原因，且仍保持 contextIsolation=true、nodeIntegration=false |
| `preload` | 必须配置 | 唯一向 Renderer 暴露能力的桥 |

### 4.2 权限边界

| 角色 | 允许 | 禁止 |
|------|------|------|
| Renderer | UI、调用 `window.knowmate` | 直接 `require`/`fs`/`better-sqlite3`/`shell`；长期明文 API Key |
| Preload | `contextBridge.exposeInMainWorld` 白名单；`ipcRenderer.invoke/on` | 暴露任意 Node API；直接打开 DB |
| Main | 文件、DB、网络模型、safeStorage、校验后的外链 | 把未校验路径/URL 当可信输入 |

### 4.3 IPC 与外链

1. 所有 invoke handler **必须做参数校验**（类型、必填、workspace 归属等），失败返回统一错误包（见 IPC_API）。
2. 打开外链 **仅** 经 Main：协议限 **http/https**，解析校验后方可 `shell.openExternal`。Renderer **禁止**直接调用 `shell.openExternal`。
3. Preload 只暴露 [IPC_API.md](./IPC_API.md) 列出的 API。

### 4.4 数据访问

- SQLite **仅 Main** 使用 better-sqlite3。
- 开启 `PRAGMA foreign_keys = ON`（见 DATABASE）。
- 原生模块构建遵守 TECH_STACK §4。

---

## 5. 窗口与应用生命周期（阶段 1：单窗口）

### 5.1 单窗口模型

阶段 1 **只创建一个** `BrowserWindow`。不实现多窗口同步。IPC 进度事件发往该窗口的 `webContents`。

### 5.2 启动顺序（设计约定）

```text
app.whenReady()
  → 初始化 userData 路径下的 DB（migrations / schema）
  → 注册 ipcMain.handle
  → createMainWindow()（应用安全基线）
  → （可选）恢复 last_workspace_id
```

`safeStorage` 加解密仅在 ready 之后（TECH_STACK §6）。

### 5.3 关闭与异常

| 场景 | 策略 |
|------|------|
| 用户关闭窗口 | 取消进行中的解析任务（能取消则取消）；将未完成解析标为 `interrupted`（PRD）；flush DB |
| Main 未捕获异常 | 记录日志（脱敏）；尽量保持已写入数据；开发期可弹错，不得静默写半截「可学习」 |
| Renderer 崩溃 | 可重建窗口；DB 状态以 Main 为准 |

---

## 6. 核心模块

| 模块 | 进程 | 职责 | PRD |
|------|------|------|-----|
| WorkspaceService | Main | 工作区 CRUD、人群、last_opened | FR-WS、FR-USER |
| DocumentService | Main | 导入校验、落盘、移除、重复哈希 | FR-DOC |
| ParsePipeline | Main | 抽文本、章节、切块、状态机、取消 | FR-PRS |
| IndexService | Main | published + generation → FTS | FR-IDX-001 |
| RetrievalService | Main | 范围召回、最多扩大一次 | FR-IDX-002/003 |
| LearningOrchestrator | Main | 技能、Prompt、引用校验 | FR-SKILL/CHAT |
| ModelClient | Main | HTTP、流式、超时、去密钥日志 | FR-SET |
| PracticeService | Main | 出题与题面检查 | FR-QUIZ |
| RecordService | Main | 对话/练习/需要再看 | FR-REC |
| SettingsService | Main | 配置、safeStorage、wipe | FR-SET |
| Studio UI | Renderer | 三栏与各页面 | 第 7、10 章 |

通道映射见 [IPC_API.md](./IPC_API.md)。

---

## 7. 核心数据流

### 7.1 导入 → 可学习

```text
PDF 校验 → 落盘 + documents
  → parse_tasks：抽文本 / 章节 / chunks（新 index_generation）
  → 成功则事务内发布并切换 active_generation、写 FTS
  → ready | partial | …
不可学习状态禁止教材学习请求。
```

详情见 [DATABASE.md](./DATABASE.md)（FTS 同步与 reparse）。

### 7.2 学习 / 练习

与修订前一致：检索 →（资料不足 | 生成）→ 引用校验 → 落库；练习仅教材片段。见 AI_DESIGN。

---

## 8. 任务与并发

| 任务 | 行为 |
|------|------|
| 解析/索引 | Main **队列**；同 Document 同时仅一个进行中任务 |
| 耗时 PDF | **阶段 1：在 Main 队列中同步/分步执行**，通过 IPC 推送进度。若实测严重卡顿 UI，再评估拆分（**现阶段不引入 utilityProcess**） |
| 学习生成 | 同一次发送一个进行中回复；停止则不保留半截成功回答 |
| 退出 | 未完成解析 → `interrupted` |

---

## 9. 安全与隐私（摘要）

1. API Key：safeStorage（边界见 TECH_STACK）；IPC 不回传全文。
2. 学习请求仅发必要上下文与本轮片段。
3. 教材文件 V1.0 不静态加密（PRD DEC-06）；删除必须真实。
4. 外链：校验后的 http(s) + 默认浏览器。

---

## 10. 文档边界

| 文档 | 内容 |
|------|------|
| PRD | 验收与文案 |
| DATABASE | Schema、FTS、generation |
| IPC_API | 通道与类型 |
| AI_DESIGN | Prompt 与技能规则 |
| TESTING | 夹具与执行 |

---

## 11. 修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-11-16 | 初稿分层与模块 |
| 0.2 | 2026-11-16 | P0：安全基线、单窗口生命周期、耗时任务原则、三层图与 TECH_STACK 对齐 |
