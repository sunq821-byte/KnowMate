# 知伴 PC（KnowMate）IPC / 前后端契约

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | IPC API 契约 |
| 对应架构 | [ARCHITECTURE.md](./ARCHITECTURE.md) 0.2 |
| 对应需求 | [PRD.md](./PRD.md) |
| 文档状态 | 已确认初稿（P0：阶段 1 类型级契约） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-11-16 |

无业务 REST。Main ↔ Preload ↔ Renderer 的 IPC 即接口边界。  
**仓库现状：** 无 `src/shared` 实现；下文类型为设计约定，落地时放入共享模块（路径 TODO，建议 `src/shared/ipc.ts`）。

---

## 2. 通用约定

### 2.1 通道与传输

- 通道前缀：`knowmate:`
- 请求/响应：`ipcMain.handle` ↔ `ipcRenderer.invoke`
- 事件：Main `webContents.send` ↔ Renderer `ipcRenderer.on`（经 Preload 包装）

### 2.2 统一响应

```ts
type IpcErrorCode = string; // 优先 PRD 第 13 章 E_* ；校验失败可用 E_VALIDATION

interface IpcOk<T> {
  ok: true;
  data: T;
}

interface IpcErr {
  ok: false;
  code: IpcErrorCode;
  message: string;
}

type IpcResult<T> = IpcOk<T> | IpcErr;
```

### 2.3 参数校验（所有 handler）

Main 必须校验：类型、必填、字符串长度、枚举、ID 格式、**资源属于声明的 workspace**（防跨工作区）。  
失败：`{ ok:false, code:'E_VALIDATION' | 对应 E_*, message }`，不抛未捕获异常到 Renderer。

### 2.4 阶段与 Settings（避免误读）

| 能力 | ROADMAP 验收阶段 | 实现允许 |
|------|------------------|----------|
| 工作区/资料/解析/FTS | 阶段 1 | 阶段 1 必须 |
| **Settings（模型配置等）** | 隐私与完整验收偏阶段 4；**学习功能前置依赖在阶段 2** | **允许在阶段 2 切片前实现**；通道定义见 §6。AI **不得**理解为「阶段 4 之前禁止写 settings 代码」 |
| 学习/练习等 | 阶段 2/3 | 通道可先列清单，类型详化随阶段补 |

本文 **§5 起完整类型化阶段 1**。阶段 2+ 仅列通道要点；Settings 因易误导，在 §6 给出完整类型。

---

## 3. Preload 暴露面（`window.knowmate`）

```ts
interface KnowmateApi {
  workspace: {
    list: () => Promise<IpcResult<{ workspaces: WorkspaceDto[] }>>;
    create: (input: WorkspaceCreateInput) => Promise<IpcResult<{ workspace: WorkspaceDto }>>;
    rename: (input: WorkspaceRenameInput) => Promise<IpcResult<{ workspace: WorkspaceDto }>>;
    delete: (input: WorkspaceDeleteInput) => Promise<IpcResult<{ deletedId: string }>>;
    open: (input: WorkspaceOpenInput) => Promise<IpcResult<{ workspace: WorkspaceDto }>>;
  };
  document: {
    import: (input: DocumentImportInput) => Promise<IpcResult<DocumentImportResult>>;
    list: (input: DocumentListInput) => Promise<IpcResult<{ documents: DocumentDto[] }>>;
    remove: (input: DocumentRemoveInput) => Promise<IpcResult<{ removedId: string }>>;
    cancelParse: (input: DocumentCancelParseInput) => Promise<IpcResult<{ taskId: string; status: string }>>;
    reparse: (input: DocumentReparseInput) => Promise<IpcResult<{ taskId: string }>>;
  };
  chapter: {
    list: (input: ChapterListInput) => Promise<IpcResult<{ chapters: ChapterDto[] }>>;
  };
  parse: {
    subscribe: (handler: (event: ParseProgressEvent) => void) => () => void; // 返回 unsubscribe
  };
  app: {
    getLastWorkspace: () => Promise<IpcResult<{ workspaceId: string | null }>>;
  };
  // 阶段 2 前置可实现：
  settings?: SettingsApi;
  shell?: {
    openExternal: (input: OpenExternalInput) => Promise<IpcResult<{ opened: true }>>;
  };
}

// contextBridge.exposeInMainWorld('knowmate', api)
```

禁止暴露：`require`、`fs`、`Buffer` 全量、未列出的 ipc 通道名。

---

## 4. 共享 DTO（阶段 1）

```ts
type Audience = 'student' | 'self' | 'exam' | 'professional';

interface WorkspaceDto {
  id: string;
  name: string;
  audience: Audience;
  createdAt: string;
  updatedAt: string;
  lastOpenedAt: string | null;
}

interface DocumentDto {
  id: string;
  workspaceId: string;
  fileName: string;
  byteSize: number | null;
  pageCount: number | null;
  status: string; // 对齐 PRD 状态机用户可见态
  warning: string | null;
  activeGeneration: number;
  importedAt: string;
  updatedAt: string;
  contentHash: string | null;
}

interface ChapterDto {
  id: string;
  documentId: string;
  parentId: string | null;
  title: string;
  level: number | null;
  pageStart: number | null;
  pageEnd: number | null;
  sourceType: 'toc' | 'inferred' | 'full' | 'manual';
}
```

---

## 5. 阶段 1 通道（类型级）

### 5.1 `knowmate:workspace:list`

| 项 | 内容 |
|----|------|
| 调用方 | Renderer via `knowmate.workspace.list` |
| 实现方 | Main WorkspaceService |
| PRD | FR-WS-005 |
| 请求 | 无（`void`） |
| 成功 data | `{ workspaces: WorkspaceDto[] }` 按 lastOpenedAt/updatedAt 倒序 |
| 失败 | `E_VALIDATION` 不适用；读取失败用可区分码（如 `E_SAVE_FAILED` 类推为读取失败，或专用 `E_DB_ERROR`——若引入须映射进 TESTING；**推荐** `code:'E_DB_ERROR'` 仅内部，对外 message 可读） |
| 校验 | 无入参 |

### 5.2 `knowmate:workspace:create`

```ts
interface WorkspaceCreateInput {
  name: string;
  audience?: Audience; // 默认 self
}
```

| 项 | 内容 |
|----|------|
| PRD | FR-WS-001 |
| 成功 | `{ workspace: WorkspaceDto }` |
| 失败 | 空名/超长 → `E_VALIDATION`；DB → 错误包 |
| 校验 | `name.trim().length` 1～40；audience 若存在须为四枚举之一 |

### 5.3 `knowmate:workspace:rename`

```ts
interface WorkspaceRenameInput { id: string; name: string; }
```

| PRD | FR-WS-003 |
| 成功 | `{ workspace: WorkspaceDto }` |
| 校验 | id 非空；name 同创建规则 |

### 5.4 `knowmate:workspace:delete`

```ts
interface WorkspaceDeleteInput { id: string; }
```

| PRD | FR-WS-004 |
| 成功 | `{ deletedId: string }` |
| 说明 | UI 负责二次确认；Main 执行级联删除 |
| 失败 | 删除失败 `E_DELETE_FAILED` |

### 5.5 `knowmate:workspace:open`

```ts
interface WorkspaceOpenInput { id: string; }
```

| PRD | FR-WS-002 |
| 成功 | `{ workspace: WorkspaceDto }`（更新 lastOpenedAt） |
| 失败 | 不存在或不可读：不得伪装成空工作区 |

### 5.6 `knowmate:document:import`

```ts
interface DocumentImportInput {
  workspaceId: string;
  filePaths: string[]; // 由 Main 对话框选出后传入，或 Renderer 仅传 workspaceId 由 Main 弹框——阶段 1 选定一种：
}
// 阶段 1 定案：Main 可提供「仅 workspaceId」重载；为类型清晰，采用：
// filePaths 由 Main showOpenDialog 得到后走内部调用；
// IPC 对外推荐：
interface DocumentImportDialogInput { workspaceId: string; }

type DocumentImportInput = DocumentImportDialogInput;
```

```ts
interface DocumentImportItemResult {
  fileName: string;
  ok: boolean;
  documentId?: string;
  code?: string; // E_FILE_* / E_DUPLICATE_FILE 等
  message?: string;
  duplicateOfDocumentId?: string; // 重复时供 UI 选择
  needsDuplicateChoice?: boolean;
}

interface DocumentImportResult {
  results: DocumentImportItemResult[];
}
```

| PRD | FR-DOC-001～003 |
| 说明 | 重复文件不静默覆盖；`needsDuplicateChoice` 时 UI 再调「打开已有」或「仍导入」——仍导入可用同一 import 通道加 flag（阶段 1 补充）： |

```ts
interface DocumentImportConfirmDuplicateInput {
  workspaceId: string;
  filePath: string;
  action: 'open_existing' | 'import_as_new';
}
```

通道：`knowmate:document:resolveDuplicate`（阶段 1 必须，附于导入流程）。

| Channel | `knowmate:document:resolveDuplicate` |
| 成功 | open_existing → `{ documentId }`；import_as_new → 新建结果 |
| 校验 | workspaceId、filePath、action 枚举 |

### 5.7 `knowmate:document:list`

```ts
interface DocumentListInput { workspaceId: string; }
```

| PRD | FR-DOC-004 |
| 成功 | `{ documents: DocumentDto[] }` |

### 5.8 `knowmate:document:remove`

```ts
interface DocumentRemoveInput { workspaceId: string; documentId: string; }
```

| PRD | FR-DOC-005 |
| 成功 | `{ removedId: string }` |
| 失败 | `E_DELETE_FAILED` |
| 校验 | document 属于 workspace |

### 5.9 `knowmate:document:cancelParse`

```ts
interface DocumentCancelParseInput { workspaceId: string; documentId: string; }
```

| PRD | FR-DOC-006 |
| 成功 | `{ taskId: string; status: 'cancelled' }` |
| 失败 | 已完成则提示无效 |

### 5.10 `knowmate:document:reparse`

```ts
interface DocumentReparseInput { workspaceId: string; documentId: string; }
```

| PRD | FR-DOC-007 |
| 成功 | `{ taskId: string }` |
| 规则 | 同文档仅一个进行中任务；新 generation 见 DATABASE |

### 5.11 `knowmate:chapter:list`

```ts
interface ChapterListInput {
  workspaceId: string;
  documentId: string;
}
```

| PRD | FR-PRS-001 |
| 成功 | `{ chapters: ChapterDto[] }` 仅 **active_generation** |
| 校验 | 归属 |

### 5.12 `knowmate:app:getLastWorkspace`

| 请求 | void |
| 成功 | `{ workspaceId: string \| null }` |
| PRD | FR-WS-002 启动恢复 |

---

## 6. 解析长任务协议（阶段 1）

### 6.1 事件通道 `knowmate:parse:progress`

```ts
interface ParseProgressEvent {
  workspaceId: string;
  documentId: string;
  taskId: string;
  status: string; // queued|parsing|indexing|ready|partial|… 对齐 PRD
  targetGeneration: number;
  errorCode?: string;
  message?: string;
  // 可选进度：
  pagesDone?: number;
  pagesTotal?: number;
}
```

| 项 | 约定 |
|----|------|
| 发送方 | Main → **当前唯一** BrowserWindow |
| 订阅 | Preload `parse.subscribe(handler)` 内部 `ipcRenderer.on('knowmate:parse:progress', …)` |
| 退订 | subscribe 返回的函数 `removeListener`；组件卸载必须退订 |
| 多窗口 | 阶段 1 无多窗口；若未来多窗口，须改为按 window 订阅，**禁止**无过滤广播敏感数据 |
| 取消 | `document.cancelParse`；成功后仍应收到终态 progress |
| 错误 | progress 带失败 status + errorCode；同时 cancel/reparse 的 invoke 返回 IpcErr（若适用） |

不提供「全局任意频道订阅」。

---

## 7. Settings 与 openExternal（阶段 2 前置可实现；类型完整）

### 7.1 Settings API

```ts
interface SettingsApi {
  get: () => Promise<IpcResult<SettingsPublicDto>>;
  save: (input: SettingsSaveInput) => Promise<IpcResult<SettingsPublicDto>>;
  test: () => Promise<IpcResult<{ okConnection: true }>>;
  deleteKey: () => Promise<IpcResult<{ deleted: true }>>;
  wipeAll: () => Promise<IpcResult<{ wiped: true }>>;
}

interface SettingsPublicDto {
  endpoint: string | null;
  modelName: string | null;
  hasKey: boolean;          // 永不回传明文或密文 Key
  dataDisclosureAccepted: boolean;
  updatedAt: string | null;
}

interface SettingsSaveInput {
  endpoint: string;
  modelName: string;
  apiKey?: string;          // 更换时传；未换可不传
  dataDisclosureAccepted: true; // 必须为 true 才能保存
}
```

| Channel | 说明 | PRD |
|---------|------|-----|
| `knowmate:settings:get` | 掩码视图 | FR-SET-001 |
| `knowmate:settings:save` | safeStorage 加密 Key | FR-SET-001/002 |
| `knowmate:settings:test` | 测试连接，响应不含 Key | FR-SET-001 |
| `knowmate:settings:deleteKey` | 删 Key | FR-SET-002 |
| `knowmate:settings:wipeAll` | 二次确认在 UI | FR-SET-003 |

**ROADMAP：** 阶段 2 学习前应已可用；阶段 4 跑完 TC-SEC。允许提前编码。

### 7.2 `knowmate:shell:openExternal`（安全硬性）

```ts
interface OpenExternalInput {
  url: string;
}
```

| 项 | 要求 |
|----|------|
| 调用方 | 仅 `knowmate.shell.openExternal` |
| 实现方 | Main：解析 URL → 校验 → `shell.openExternal` |
| 允许协议 | **仅 `http:` 与 `https:`** |
| 拒绝 | `file:`、`javascript:`、`data:`、空、非 URL、含异常字符的伪造 |
| 成功 | `{ opened: true }` |
| 失败 | `E_VALIDATION` |
| 禁止 | Renderer 直接 `shell.openExternal`；Preload 直接转调未校验 URL |

PRD：AI 说明中的链接用默认浏览器打开。

---

## 8. 阶段 2/3 通道清单（非完整类型，防范围膨胀）

阶段 2：`learning:*`、`conversation:*`、`citation:get`、`workspace:setAudience`、`shell:openExternal`、settings（§7）。  
阶段 3：`practice:*`、`record:*`、`learning:review`。  

进入对应阶段前，将本节升级为与 §5 同级的类型契约。

流式学习：二选一须在阶段 2 开工前写死——（A）invoke 返回最终结果 + event 增量；（B）仅 event 结束帧。TODO 选定。

---

## 9. 服务 ↔ Channel 映射（阶段 1）

| Main 模块 | Channels |
|-----------|----------|
| WorkspaceService | workspace:* 、 app:getLastWorkspace |
| DocumentService | document:* |
| ParsePipeline | cancel/reparse + parse:progress 事件 |
| IndexService | （无直接 IPC；由解析成功路径触发） |
| SettingsService | settings:* （可提前） |

---

## 10. 变更规则

1. 先改本文，再改 shared 类型、Main、Preload、Renderer。
2. 禁止只改一端。
3. 新增可选字段可兼容；改语义须升约定并同步 ROADMAP/测试。

---

## 11. 修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-11-16 | 通道清单初稿 |
| 0.2 | 2026-11-16 | P0：阶段 1 类型契约、Preload API、解析订阅协议、openExternal 校验、Settings 阶段澄清 |
