# 知伴 PC（KnowMate）IPC / 前后端契约

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | IPC API 契约 |
| 对应架构 | [ARCHITECTURE.md](./ARCHITECTURE.md) |
| 对应需求 | [PRD.md](./PRD.md) 1.6 |
| 文档状态 | 已确认（P0：阶段 1 类型级契约；2026-11-18 废弃工作区通道） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-12-02（阶段 3 第三刀：`learningMode:'review'` + `needReview:startReview`） |

无业务 REST。Main ↔ Preload ↔ Renderer 的 IPC 即接口边界。  
**仓库现状：** 共享类型在 `src/shared/ipc.ts`；Preload 暴露 `window.knowmate`。阶段 2～3 已接通至回顾；阶段 4 第一刀：**`settings:wipeAll`（FR-SET-003）**。**未实现**置顶。Renderer 不得再实现 `workspace.*`。

**已废弃，禁止再实现：** `knowmate:workspace:*`、`knowmate:app:getLastWorkspace`、`workspace:setAudience`。知识库导入不接收 `workspaceId`。人群改由 `app.setDefaultAudience` 与 `conversation.setAudience`。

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

Main 必须校验：类型、必填、字符串长度、枚举、ID 格式、**资料与章节真实存在且章节属于所给 document 的 active generation**、**对话 scope 中的 id 均已入库**。  
失败：`{ ok:false, code:'E_VALIDATION' | 对应 E_*, message }`，不抛未捕获异常到 Renderer。

不再校验「资源属于某个 workspace」。隔离边界改为对话 scope（见 DATABASE §11）。

### 2.4 阶段与 Settings（避免误读）

| 能力 | ROADMAP 验收阶段 | 实现允许 |
|------|------------------|----------|
| 全局知识库 / 资料 / 解析 / FTS / 对话壳（create、list、search、open、setScope、setAudience） | 阶段 1 | 阶段 1 必须 |
| **Settings（模型配置等）** | 隐私与完整验收偏阶段 4；**学习功能前置依赖在阶段 2** | **允许在阶段 2 切片前实现**；通道定义见 §7。AI **不得**理解为「阶段 4 之前禁止写 settings 代码」 |
| 学习生成 / 练习等 | 阶段 2/3 | 通道可先列清单，类型详化随阶段补 |

本文 **§5 起完整类型化阶段 1**。阶段 2+ 仅列通道要点；Settings 因易误导，在 §7 给出完整类型。

---

## 3. Preload 暴露面（`window.knowmate`）

```ts
interface KnowmateApi {
  /** 切片 1 健康检查（兼容通道，Main `knowmate:ping`） */
  ping: () => Promise<IpcResult<{ pong: true }>>;
  conversation: {
    create: (input: ConversationCreateInput) => Promise<IpcResult<{ conversation: ConversationDto }>>;
    list: () => Promise<IpcResult<{ conversations: ConversationDto[] }>>;
    search: (input: ConversationSearchInput) => Promise<IpcResult<{ conversations: ConversationDto[] }>>;
    open: (input: ConversationOpenInput) => Promise<IpcResult<{ conversation: ConversationDto }>>;
    setScope: (input: ConversationSetScopeInput) => Promise<IpcResult<{ conversation: ConversationDto }>>;
    setAudience: (input: ConversationSetAudienceInput) => Promise<IpcResult<{ conversation: ConversationDto }>>;
    rename: (input: ConversationRenameInput) => Promise<IpcResult<{ conversation: ConversationDto }>>;
    remove: (input: ConversationRemoveInput) => Promise<IpcResult<{ removedId: string }>>;
    /** 阶段 2：见 §8.3；阶段 1 未实现 */
    listMessages?: (
      input: ConversationListMessagesInput
    ) => Promise<IpcResult<{ messages: MessageDto[] }>>;
  };
  document: {
    import: (input: DocumentImportDialogInput) => Promise<IpcResult<DocumentImportResult>>;
    resolveDuplicate: (
      input: DocumentImportConfirmDuplicateInput
    ) => Promise<IpcResult<DocumentImportItemResult>>;
    list: () => Promise<IpcResult<{ documents: DocumentDto[] }>>;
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
    getLastConversation: () => Promise<IpcResult<{ conversationId: string | null }>>;
    getDefaultAudience: () => Promise<IpcResult<{ audience: Audience }>>;
    setDefaultAudience: (input: SetDefaultAudienceInput) => Promise<IpcResult<{ audience: Audience }>>;
  };
  /** 阶段 2 切片 1 已实现（wipeAll 除外，见 §7） */
  settings?: SettingsApi;
  /**
   * 阶段 2 学习（类型见 §8；实现切片再暴露）。
   * 流式采用方案 B：ask/cancel 为 invoke；增量与终态仅经 subscribe 事件。
   */
  learning?: LearningApi;
  /** 阶段 2：按对话拉取已落库消息（含引用快照） */
  // conversation 上扩展 listMessages，见 §8.3；勿把 messages 塞进 open 的 ConversationDto
  citation?: CitationApi;
  /** 阶段 3：需要再看（见 §8.6） */
  needReview?: NeedReviewApi;
  /** 阶段 3 第二刀：练习（见 §8.7） */
  practice?: PracticeApi;
  /** 外链：仅 http/https；见 §7.2（AI 说明切片实现） */
  shell?: {
    openExternal: (input: OpenExternalInput) => Promise<IpcResult<{ opened: true }>>;
  };
}

// contextBridge.exposeInMainWorld('knowmate', api)
```

禁止暴露：`require`、`fs`、`Buffer` 全量、未列出的 ipc 通道名，以及任何 `workspace` 对象。

---

## 4. 共享 DTO（阶段 1）

```ts
type Audience = 'student' | 'self' | 'exam' | 'professional';

type ConversationScope =
  | { kind: 'library' }
  | { kind: 'documents'; documentIds: string[] }
  | { kind: 'chapters'; items: { documentId: string; chapterId: string }[] };

interface ConversationDto {
  id: string;
  title: string | null;
  /** null：未覆盖，生效人群取当前 default_audience */
  audience: Audience | null;
  scope: ConversationScope;
  lastOpenedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface DocumentDto {
  id: string;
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

没有 `WorkspaceDto`。`DocumentDto` 不含 `workspaceId`。

---

## 5. 阶段 1 通道（类型级）

### 5.1 `knowmate:conversation:create`

```ts
interface ConversationCreateInput {
  /** 省略或 null：不覆盖。生效人群随当前全局默认变化，创建时不抄一份快照 */
  audience?: Audience | null;
  /** 省略则为全库。新建不复制上一条对话的范围 */
  scope?: ConversationScope;
  /**
   * 阶段 2 起：若该对话存在且没有消息，不新建，原样返回它（FR-CHAT-006）。
   * 阶段 1 尚无 messages 表，忽略本字段，每次都新建。
   */
  currentConversationId?: string;
}
```

| 项 | 内容 |
|----|------|
| 调用方 | Renderer via `knowmate.conversation.create`。左栏 New Chat |
| 实现方 | Main ConversationService |
| PRD | FR-CHAT-006 |
| 成功 | `{ conversation: ConversationDto }`。默认 `scope.kind = 'library'`，`audience = null`，`title = null` |
| 副作用 | 写入 `app_settings.last_conversation_id`，并更新 `last_opened_at` |
| 失败 | scope 中的资料或章节不存在、章节不属于该教材的 active generation、空的 documents/chapters 列表 → `E_VALIDATION` |
| 校验 | audience 若出现须为四枚举之一或 null。`library` 不得带 id |

### 5.2 `knowmate:conversation:list`

| 项 | 内容 |
|----|------|
| 请求 | 无（`void`） |
| 成功 data | `{ conversations: ConversationDto[] }` 按 `updatedAt` 倒序 |
| 失败 | 读取失败推荐 `code:'E_DB_ERROR'`，对外 message 可读 |
| 说明 | 阶段 1 不分页。本通道不改 `last_conversation_id` |

### 5.3 `knowmate:conversation:search`

```ts
interface ConversationSearchInput {
  query: string;
}
```

| 项 | 内容 |
|----|------|
| 调用方 | 左栏 Search Chat（FR-CHAT-007） |
| 成功 | `{ conversations: ConversationDto[] }` 按 `updatedAt` 倒序 |
| 匹配 | 标题子串（大小写不敏感）。`messages` 表出现后，同一通道同时匹配用户消息正文，不另开通道，也不把资料正文算进对话搜索 |
| 阶段 1 | 尚无消息表，只匹配标题。空标题不会被标题命中 |
| 副作用 | 不修改范围。打开结果走 `conversation.open` |
| 校验 | `query.trim().length` 为 1～200，否则 `E_VALIDATION` |

### 5.4 `knowmate:conversation:open`

```ts
interface ConversationOpenInput {
  id: string;
}
```

| 项 | 内容 |
|----|------|
| 成功 | `{ conversation: ConversationDto }` |
| 副作用 | 写入 `last_conversation_id`，并更新该对话的 `last_opened_at`。不修改 scope |
| 失败 | 不存在时返回错误，不得新建一个空对话冒充 |

用户从列表或搜索结果点进某条对话时调用。New Chat 走 `create`，不走本通道。

### 5.5 `knowmate:conversation:setScope`

```ts
interface ConversationSetScopeInput {
  conversationId: string;
  scope: ConversationScope;
}
```

| 项 | 内容 |
|----|------|
| 调用方 | 对话内 `/` 或 `+` 选定知识库中已有教材或章节 |
| 成功 | 替换该对话的全部 scope 后返回 `{ conversation: ConversationDto }` |
| 校验 | 同 create 的 scope 规则。一次调用写完整范围，禁止只追加却在文档里叫「替换」 |
| 说明 | 选本地目录不走本通道，走 `document.import` 且带 `conversationId`（入库并设范围） |

### 5.6 `knowmate:conversation:setAudience`

```ts
interface ConversationSetAudienceInput {
  conversationId: string;
  /** null：取消覆盖，改回全局默认 */
  audience: Audience | null;
}
```

| 项 | 内容 |
|----|------|
| 成功 | `{ conversation: ConversationDto }` |
| 校验 | 对话存在；audience 为四枚举之一或 null |
| 说明 | 不修改 `default_audience`。其他对话不受影响 |

### 5.6a `knowmate:conversation:rename`

```ts
interface ConversationRenameInput {
  conversationId: string;
  title: string;
}
```

| 项 | 内容 |
|----|------|
| 调用方 | 左栏对话菜单「重命名」 |
| 成功 | `{ conversation: ConversationDto }`；写入 trim 后的 `title`，并更新 `updated_at` |
| 校验 | 对话存在；`title.trim().length` 为 1～40，否则 `E_VALIDATION` |
| 说明 | 不修改 scope / audience / `last_conversation_id`。空标题不允许（与搜索「空标题不命中」一致；需要「未命名」语义时保留 `null`，只能由创建路径产生） |

### 5.6b `knowmate:conversation:remove`

```ts
interface ConversationRemoveInput {
  conversationId: string;
}
```

| 项 | 内容 |
|----|------|
| 调用方 | 左栏对话菜单「删除」 |
| PRD | FR-REC-001（删除对话不影响资料与其他对话） |
| 成功 | `{ removedId: string }` |
| 副作用 | 删除该行；`conversation_scopes` CASCADE。若 `conversationId` 等于 `last_conversation_id`，将该设置置空（DATABASE §8.1 / §10） |
| 失败 | 不存在 → `E_NOT_FOUND` |
| 说明 | **不**删除知识库 PDF / documents。阶段 1 尚无 messages 表，无额外消息清理 |

### 5.7 `knowmate:document:import`

知识库导入 **没有** `workspaceId`。文件对话框由 Main 打开。

```ts
interface DocumentImportDialogInput {
  /**
   * `library`：知识库页或拖拽。只入库，不改任何对话的范围。
   * `conversation`：输入框 `/` 或 `+` 的「从本地目录选择」。
   * 用户选中的 PDF 入库，成功的资料替换该对话 scope 为 `documents`（FR-KB-004、FR-DOC-001）。
   * 此时 `conversationId` 必填；还没有对话时，Renderer 先 `conversation.create`。
   */
  origin?: 'library' | 'conversation';
  conversationId?: string;
}

interface DocumentImportItemResult {
  fileName: string;
  ok: boolean;
  documentId?: string;
  code?: string; // E_FILE_* / E_DUPLICATE_FILE 等
  message?: string;
  duplicateOfDocumentId?: string;
  needsDuplicateChoice?: boolean;
}

interface DocumentImportResult {
  results: DocumentImportItemResult[];
}
```

| 项 | 内容 |
|----|------|
| PRD | FR-DOC-001～003、FR-KB-004 |
| 对话框 | Main `showOpenDialog` 选 PDF 文件，可多选。这是「从本地目录选择」，不是把整个文件夹扫进库 |
| 落盘 | `{userData}/files/{document_id}/` |
| 个数 | 一次最多 10 个；超出部分拒绝并在对应结果里说明，不整批回滚已通过的文件 |
| 查重 | 在全库 `content_hash` 上发现重复则不静默覆盖，该项 `needsDuplicateChoice`；此时结果附带 `filePath`（供随后 `resolveDuplicate`），其余项可不带 |
| 设范围 | 仅 `origin = 'conversation'`：至少一条成功时，用这些 documentId **替换** 该对话 scope 为 `documents`。零条成功则不改原 scope。待用户处理重复的文件先不写入 scope。用户选择打开已有资料时，把该已有 documentId 纳入同一范围 |
| 校验 | `origin = 'conversation'` 时 `conversationId` 必填且对话存在。`origin` 省略视为 `library` |

重复项由 UI 再调 `resolveDuplicate`：

```ts
interface DocumentImportConfirmDuplicateInput {
  filePath: string;
  action: 'open_existing' | 'import_as_new';
  /** 若本次导入是在为某对话设范围，解决重复后也把最终 documentId 纳入该对话的 documents 范围 */
  conversationId?: string;
}
```

| Channel | `knowmate:document:resolveDuplicate` |
| 成功 | open_existing → 该项结果含已有 `documentId`；import_as_new → 新建资料（全库允许相同哈希的另一行） |
| 校验 | filePath、action 枚举；不接收 workspaceId |

### 5.8 `knowmate:document:list`

| 项 | 内容 |
|----|------|
| 请求 | 无。列出全局知识库 |
| PRD | FR-DOC-004 |
| 成功 | `{ documents: DocumentDto[] }` 按 `updatedAt` 倒序 |

### 5.9 `knowmate:document:remove`

```ts
interface DocumentRemoveInput {
  documentId: string;
}
```

| 项 | 内容 |
|----|------|
| PRD | FR-DOC-005 |
| 成功 | `{ removedId: string }` |
| 失败 | `E_DELETE_FAILED` |
| 校验 | document 存在。删除文件目录、索引与引用该资料的 scope 行，见 DATABASE §10 |

### 5.10 `knowmate:document:cancelParse`

```ts
interface DocumentCancelParseInput {
  documentId: string;
}
```

| 项 | 内容 |
|----|------|
| PRD | FR-DOC-006 |
| 成功 | `{ taskId: string; status: 'cancelled' }` |
| 失败 | 已完成则提示无效 |

### 5.11 `knowmate:document:reparse`

```ts
interface DocumentReparseInput {
  documentId: string;
}
```

| 项 | 内容 |
|----|------|
| PRD | FR-DOC-007 |
| 成功 | `{ taskId: string }` |
| 规则 | 同文档仅一个进行中任务；新 generation 见 DATABASE |

### 5.12 `knowmate:chapter:list`

```ts
interface ChapterListInput {
  documentId: string;
}
```

| 项 | 内容 |
|----|------|
| PRD | FR-PRS-001 |
| 成功 | `{ chapters: ChapterDto[] }` 仅 **active_generation** |
| 校验 | document 存在 |

### 5.13 应用级人群与上次对话

```ts
interface SetDefaultAudienceInput {
  audience: Audience;
}
```

| Channel | 请求 | 成功 | 说明 |
|---------|------|------|------|
| `knowmate:app:getLastConversation` | void | `{ conversationId: string \| null }` | 读 `last_conversation_id`。目标对话已不存在时返回 null，并清掉该键 |
| `knowmate:app:getDefaultAudience` | void | `{ audience: Audience }` | 无键时按 `self` 返回，并写回默认值 |
| `knowmate:app:setDefaultAudience` | `SetDefaultAudienceInput` | `{ audience: Audience }` | 只改全局默认，不改写已有对话上的覆盖值 |

### 5.14 `knowmate:retrieval:search`（切片 5）

阶段 1 最小召回通道；供自检与阶段 2 学习接入。不调用模型。

```ts
interface RetrievalSearchInput {
  query: string;
  /** 显式 scope；与 conversationId 二选一，同时给时以 scope 为准 */
  scope?: ConversationScope;
  conversationId?: string;
}

interface RetrievalHitDto {
  chunkId: string;
  documentId: string;
  chapterId: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  text: string; // chunks 原文，非 bigram
  fileName: string;
}

interface RetrievalExpansionChapter {
  documentId: string;
  chapterId: string;
  title: string;
}

interface RetrievalSearchResult {
  hits: RetrievalHitDto[];
  /** 是否发生过 FR-IDX-002 规定的「扩大一次」*/
  expanded: boolean;
  /** 章节扩大时：扩大后纳入检索的章节（含原章节与邻章/父章）*/
  expandedTo?: RetrievalExpansionChapter[];
  /** 可读说明，供阶段 2 UI 展示；不得静默跨资料或全库 */
  expansionNote?: string;
}
```

| 项 | 内容 |
|----|------|
| PRD | FR-IDX-001～002（范围召回子集）；不做 AI 说明 |
| 成功 | `{ hits, expanded, … }`，最多 6 条；无命中为空数组 |
| 失败 | `E_VALIDATION`（空 query / scope 无效）；`E_RETRIEVAL_FAILED`；对话不存在 `E_NOT_FOUND` |
| 规则 | 仅 `published=1` 且 `index_generation = documents.active_generation`；library=全库已发布且不自动扩大；documents 仅在这些教材内，不足时最多再检索 1 次（放宽 bigram AND→OR，仍不跨资料）；chapters 先严格章内，不足时最多一次扩大到同教材邻章或父章；禁止默默变全库或其他资料 |
| 不足判定 | 命中条数 `< RETRIEVAL_EXPAND_MIN_HITS`（Main 常量，默认 1，待验证） |
| 索引 | 查询侧与入库同用 CJK bigram（TECH_STACK §7.3） |

### 5.15 `knowmate:retrieval:integrityCheck`（切片 5，自检）

```ts
// 请求 void
// 成功 { ok: boolean; publishedActiveCount: number; ftsCount: number; missingInFts: string[]; extraInFts: string[] }
```

| 项 | 内容 |
|----|------|
| 用途 | 开发/验收：published+active 的 chunk_id 集合与 `chunks_fts` 是否一致 |
| 产品 UI | 可不暴露；本轮知识库可挂调试入口 |

---

## 6. 解析长任务协议（阶段 1）

### 6.1 事件通道 `knowmate:parse:progress`

```ts
interface ParseProgressEvent {
  documentId: string;
  taskId: string;
  status: string; // queued|parsing|indexing|ready|partial|… 对齐 PRD
  targetGeneration: number;
  errorCode?: string;
  message?: string;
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

事件载荷不含 `workspaceId`。不提供「全局任意频道订阅」。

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
  /** 回显 app_settings.default_audience。修改走 app.setDefaultAudience，不靠 save 顺带改写 */
  defaultAudience: Audience;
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
| `knowmate:settings:get` | 掩码视图，含全局默认人群回显 | FR-SET-001 |
| `knowmate:settings:save` | safeStorage 加密 Key | FR-SET-001/002 |
| `knowmate:settings:test` | 测试连接，响应不含 Key | FR-SET-001 |
| `knowmate:settings:deleteKey` | 删 Key | FR-SET-002 |
| `knowmate:settings:wipeAll` | 二次确认在 UI；清空知识库、对话与密钥 | FR-SET-003 |

**ROADMAP：** 阶段 2 学习前应已可用；阶段 4 跑完 TC-SEC。允许提前编码。全局人群不依赖模型配置是否已保存。

**实现状态（阶段 4 第一刀，2026-12-02）：** `get` / `save` / `test` / `deleteKey` / **`wipeAll`** 均已实现并暴露在 `window.knowmate.settings`。不新增通道；`wipeAll` 无入参（二次确认仅 UI）。

| 通道 | 语义（已实现） |
|------|------|
| `get` | 返回 `SettingsPublicDto`；`hasKey` 只表示库里有密文，不回传密文或明文。`updatedAt` 来自 `app_settings.model_settings_updated_at` |
| `save` | `dataDisclosureAccepted` 必须为 `true`；`endpoint` 只允许 `http:` / `https:` 且不含用户名密码；`modelName` 不能为空；`apiKey` 不传表示不更换，首次保存必须传。先加密后写库，加密失败不写任何字段 |
| `test` | 用已保存配置向 `{endpoint}/chat/completions` 发一次最小请求（形态见 TECH_STACK §6.5，待用真实服务验证）。不接收参数，因此必须先保存再测试；不返回密钥、请求头或响应体 |
| `deleteKey` | 只清密文并更新 `updatedAt`；`endpoint`、`modelName`、送出说明确认、资料与对话都保留 |
| `wipeAll` | **无入参**；Main **不**要求 confirm token。顺序：取消进行中的 learning 与解析 → `closeDatabase` → 删除 `knowmate.sqlite`（及 `-wal`/`-shm`）与 `{userData}/files/` → `openDatabase`+migrate 得到空库。删除范围含知识库、对话、练习、需要再看、记录、密钥密文、`endpoint`/`modelName`/`data_disclosure_accepted`/`model_settings_updated_at`、`last_conversation_id`。`default_audience` **重置为产品默认 `self`**（与 migrate 种子一致）。成功仅当新库可打开且 `user_version` 与当前迁移一致；返回 `{ wiped: true }`。失败返回错误，**不得**暗示已清空 |

**错误码（沿用 PRD 第 13 章，未新增）：**

| code | 出现位置 |
|------|------|
| `E_VALIDATION` | `save` 参数不合法（未确认送出说明、空地址 / 模型名 / 密钥、非 http(s)、含用户名密码） |
| `E_SAVE_FAILED` | `save` 时 safeStorage 不可用或加密失败，message 为「密钥未能安全保存，本次配置未保存」 |
| `E_MODEL_NOT_CONFIGURED` | `test` 在配置不完整时（不发请求）；已存密文无法解开时；wipe 成功后 `learning:ask` |
| `E_NETWORK` | `test` 无法连接 / 连接被断开 |
| `E_MODEL_UNAVAILABLE` | `test` 收到 HTTP 401 / 403（message 为认证失败）或其他非 2xx（message 含 HTTP 状态码） |
| `E_MODEL_TIMEOUT` | `test` 15 秒内无响应 |
| `E_OUTPUT_INVALID` | `test` 收到 2xx 但内容无法识别 |
| `E_DELETE_FAILED` | `wipeAll` 中途失败（删文件/重开库失败等）；message 提示仍可能有残留，可再试；**不**返回 `wiped: true` |

所有响应的 `message` 都不含密钥、`Authorization` 头或服务端响应体。

**与损坏库（DATABASE §12）：** 应用启动若 DB 打开失败，不得假装空库可写；用户仍可走设置「删除全部本地数据」或人工删 userData。`wipeAll` 在连接已关闭/损坏时仍应尽力删库文件与 `files/`，仅当随后 `openDatabase` 成功才返回 `wiped: true`。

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

## 8. 阶段 2 学习契约（流式方案 B；直接解答已实现）

> **流式决策（已写死）：采用方案 B。**  
> `learning:ask` / `learning:cancel` 为 invoke；**增量与终态只走 event**（`knowmate:learning:progress`）。  
> 不采用方案 A（invoke 返回最终结果 + event 增量）。  
> 理由与后果见 [ADR-20261130-learning-stream.md](./adr/ADR-20261130-learning-stream.md)。对齐 PRD §10.4：停止后不把半截输出落成成功回答。

阶段 3 第三刀接通 `learningMode:'review'`（§8.4.5）与 `needReview:startReview`。仍未实现：`record:*` 完整仪表、wipeAll、置顶。不要恢复 `workspace.*`。

### 8.1 流式协议（方案 B）

```text
Renderer: learning.subscribe(handler)
       → learning.ask({ conversationId, content, learningMode?, skillAction? })
Main:    校验 → 解析生效 mode / action → 落库 user 消息 → 返回 { requestId, userMessage }
       → 检索 / 调模型（stream）期间多次 webContents.send progress
            kind: 'started' | 'delta' | 'final'
       → 仅在 final 时落库 assistant（及 citations）；可附 skillSession 摘要
Renderer: 收到 final 后以 DB/事件载荷为准刷新；丢弃未完成的 delta 占位
```

| 项 | 约定 |
|----|------|
| 发送方 | Main → **当前唯一** BrowserWindow（与 `parse:progress` 相同） |
| 订阅 | Preload `learning.subscribe(handler)` → `ipcRenderer.on('knowmate:learning:progress', …)` |
| 退订 | subscribe 返回的函数必须 `removeListener`；组件卸载必退订 |
| 多窗口 | V1.0 无多窗口；禁止无过滤广播 |
| 并发 | 同一对话同一时刻只允许一个进行中的 `requestId`；重复 `ask` → `E_VALIDATION`「请等待当前回复结束或先停止」 |
| 密钥 | 事件与 invoke 响应的 `message` / 载荷**禁止**出现 API Key、`Authorization`、完整系统提示 |

#### 取消

1. Renderer 调用 `learning.cancel({ requestId })`。  
2. Main 中止本轮模型 HTTP（AbortSignal），**不再**把已收到的半截文本写成 `answered`。  
3. 落库一条 assistant：`result_type = 'stopped'`，`content` 可为短提示「已停止生成」或空串，**citations 为空**。  
4. 推送 `final`：`resultType: 'stopped'`，`errorCode` 可用 `E_CANCELLED`。  
5. UI：去掉流式占位中的半截正文，展示 stopped 消息；用户消息保留，可重新发送。

#### 失败

| 情形 | 终态 `resultType` | `errorCode`（PRD 第 13 章） | 落库 |
|------|-------------------|---------------------------|------|
| 模型未配置 | （不进入流式） | `E_MODEL_NOT_CONFIGURED` | **不**写 user/assistant；invoke 直接 `IpcErr`，草稿留在 Renderer |
| 无资料 / 解析中 / 范围不可用等 | `failed` | `E_SCOPE_UNAVAILABLE` 等 | 写 user + assistant（说明原因，无教材引用） |
| 检索为空 | `insufficient` | `E_RETRIEVAL_EMPTY` | 写 user + assistant；**citations 空**；不伪造出处 |
| 检索组件错误 | `failed` | `E_RETRIEVAL_FAILED` | 写 user + assistant；无成功教材依据 |
| 网络 / 超时 / 不可用 / 输出无效 | `failed` | `E_NETWORK` / `E_MODEL_TIMEOUT` / `E_MODEL_UNAVAILABLE` / `E_OUTPUT_INVALID` | 写 user + assistant；无半截成功来源 |
| 回复中进程退出 | 启动时补写 | `E_REPLY_INTERRUPTED` | 见 DATABASE：孤儿 user 消息补 `failed` assistant |
| 本地落库失败（写 user/assistant） | （不进入成功流） | `E_REPLY_SAVE_FAILED` | invoke/`fromError` 返回；message 为「这次对话可能没有保存」；**不得**把半截成功写进 UI；草稿可回填重试（TC-EX-11 / FR-REC-001） |

#### 应用重启

内存中的进行中请求丢失。启动时扫描：某对话最后一条为 `role=user` 且无同 `request_id` 的 assistant → 插入 `failed` + `E_REPLY_INTERRUPTED`，不编造回答。

### 8.2 共享 DTO（阶段 2）

```ts
/** 与 PRD 12.2 结果类型对齐（英文枚举存库；UI 映射中文） */
type MessageResultType =
  | 'answered'           // 已回答
  | 'insufficient'       // 资料不足
  | 'general_knowledge'  // 一般知识补充（AI 说明切片）
  | 'stopped'            // 已停止
  | 'failed';             // 失败（含范围不可用、模型错误等）

type LearningMode = 'direct' | 'feynman' | 'simon' | 'review';

type CitationValidity = 'valid' | 'chunk_missing' | 'document_deleted';

interface CitationDto {
  id: string;
  messageId: string;
  chunkId: string | null;
  documentId: string | null;
  documentFilename: string;      // 快照
  chapterTitle: string | null;   // 快照
  pageStart: number | null;
  pageEnd: number | null;
  snippetText: string;           // 快照；展示用系统保存片段，不用模型复述代替
  validity: CitationValidity;
  sortOrder: number;
}

interface WebReferenceDto {
  id: string;
  messageId: string;
  url: string;                   // 已校验的 http: 或 https:
  title: string | null;
  /** 固定展示：「网络来源，链接未核验」——由 UI 使用，不入库 */
  label: '网络来源，链接未核验';
  sortOrder: number;
}

/** 技能动作：由 Renderer 按钮或 Main 对 content 的启发式补全；二者冲突时以显式字段为准 */
type LearningSkillAction =
  | 'continue'       // 按当前技能下一步（默认）
  | 'direct_answer'  // 「直接看答案」/「直接告诉我」/「一次讲完」→ 完整讲解+来源，结束等待复述/拆点
  | 'confirm_point'  // 西蒙：确认当前点，进入下一点
  | 'switch_skill'   // 顶栏点选切换；须配合 learningMode=feynman|simon|review
  | 'self_explain';   // 独立「用自己的话解释」；须配合 learningMode='direct'（或省略且不进技能）

/** 自述反馈一项；citation_ids ⊆ 本轮检索命中，未知 id 已丢弃 */
interface SelfExplainFeedbackItem {
  text: string;
  citationIds: string[];
}

/**
 * 对照反馈结构（落库 messages.self_explain_feedback；见 DATABASE §9.4.1）。
 * disclaimer 固定文案；禁止掌握百分比；禁止只回正确/不正确。
 */
interface SelfExplainFeedbackDto {
  covered: SelfExplainFeedbackItem[];
  missing: SelfExplainFeedbackItem[];
  confused: SelfExplainFeedbackItem[];
  disclaimer: '这不是标准化测评，也不能说明你已经掌握';
  /** trim 后少于 20 字（常量待验证）时为 true */
  shortInput?: boolean;
}

interface SkillSessionItemDto {
  id: string;
  sortOrder: number;
  title: string;
  sourceType: 'material' | 'ai_organized';
  itemStatus: 'pending' | 'active' | 'recalled' | 'skipped';
}

interface SkillSessionSummaryDto {
  id: string;
  skill: 'feynman' | 'simon' | 'review';
  status: 'active' | 'completed' | 'abandoned' | 'switched';
  currentStep: string;
  knowledgePoint: string | null;
  usedAudienceDefault: boolean;
  items: SkillSessionItemDto[];  // 西蒙列表；费曼卡壳 / 回顾摘要项也可出现
}

interface MessageDto {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  learningMode: LearningMode | null;  // 含 review
  resultType: MessageResultType | null; // 仅 assistant；user/system 为 null
  requestId: string | null;
  errorCode: string | null;
  retrievalExpanded: boolean;    // 本轮是否发生过一次范围内扩大
  skillSessionId: string | null; // 关联 skill_sessions；直接解答常为 null
  /** 仅助手成功对照反馈；检索空/失败为 null */
  selfExplainFeedback: SelfExplainFeedbackDto | null;
  citations: CitationDto[];      // user 恒为 []；insufficient/stopped/general_knowledge 为 []
  webReferences: WebReferenceDto[]; // 仅 general_knowledge 可非空；其余恒 []
  createdAt: string;
  updatedAt: string;
}

interface LearningAskInput {
  conversationId: string;
  content: string;                 // 去首尾空白后非空
  /**
   * 省略 = 按生效人群默认（student/exam→feynman，self/professional→simon），
   * 且须在首条技能回复说明「未指定方法故用默认」（TC-MAIN-07）。
   * 用户短句含「用费曼/西蒙」或「复习|回顾」或按钮显式传入则覆盖人群默认。
   * 允许：'direct' | 'feynman' | 'simon' | 'review'。人群默认 **永不** 自动选 review。
   * 独立复述：建议显式 learningMode:'direct' + skillAction:'self_explain'。
   */
  learningMode?: 'direct' | 'feynman' | 'simon' | 'review';
  /**
   * 写死约定（禁止前后端各猜）：
   * - 省略时 Main 先看 content 启发式，再默认 'continue'
   * - 启发式：含「直接告诉我|直接看答案|一次讲完」→ direct_answer；
   *   西蒙场景含「这个点先到这里|下一个点|下一点」→ confirm_point
   * - 顶栏「直接看答案」必须传 skillAction:'direct_answer'
   * - 顶栏点选费曼/西蒙/回顾：learningMode 对应值 + skillAction:'switch_skill'
   * - 「用自己的话解释」：learningMode:'direct' + skillAction:'self_explain'
   * - 费曼 await_retell / 回顾 replay 下用户 continue → 自述反馈引擎
   */
  skillAction?: LearningSkillAction;
  /** 回顾入口：显式知识点（优先于从 content 截取） */
  knowledgePoint?: string;
  /** 回顾入口：可选，收窄对话 scope 到该资料/章节（FR-SKILL-005 验收 4） */
  documentId?: string;
  chapterId?: string;
  /** 从需要再看启动时传入条目 id；Main 读取 kp/document/chapter */
  needReviewId?: string;
}

interface NeedReviewStartReviewInput {
  id: string;
  /** 省略则新建对话或使用 last_conversation */
  conversationId?: string;
}

interface LearningAskAccepted {
  requestId: string;
  userMessage: MessageDto;         // 已落库的用户消息（citations: []）
}

interface LearningCancelInput {
  requestId: string;
}

interface LearningProgressEvent {
  requestId: string;
  conversationId: string;
  kind: 'started' | 'delta' | 'final';
  /** delta：增量文本（可累积展示，不得据此落库成功态） */
  deltaText?: string;
  /** final：权威结果；Assistant 已落库（或明确未落库的说明见 error） */
  message?: MessageDto;
  resultType?: MessageResultType;
  errorCode?: string;
  /** 面向用户的短句；禁止密钥与 Authorization */
  messageText?: string;
  /** final 时可选：当前技能会话摘要（步骤、知识点列表）；无技能则为省略 */
  skillSession?: SkillSessionSummaryDto;
}

interface ConversationListMessagesInput {
  conversationId: string;
  /** 可选；默认返回该对话全部消息（V1.0 不做分页，条数上限待验证） */
  limit?: number;
  beforeCreatedAt?: string;
}

interface CitationGetInput {
  messageId: string;
}

interface LearningApi {
  ask: (input: LearningAskInput) => Promise<IpcResult<LearningAskAccepted>>;
  cancel: (input: LearningCancelInput) => Promise<IpcResult<{ cancelled: true }>>;
  subscribe: (handler: (event: LearningProgressEvent) => void) => () => void;
}

interface CitationApi {
  /** 按消息拉取引用（打开右栏刷新 validity 时用；listMessages 已内嵌一份） */
  get: (input: CitationGetInput) => Promise<IpcResult<{ citations: CitationDto[] }>>;
}

type NeedReviewSourceType = 'self_explain' | 'feynman' | 'quiz' | 'other';

interface NeedReviewItemDto {
  id: string;
  knowledgePoint: string;
  documentId: string | null;
  chapterId: string | null;
  conversationId: string | null;
  sourceType: NeedReviewSourceType;
  note: string | null;
  hitCount: number;
  lastAt: string;
  createdAt: string;
}

interface NeedReviewListInput {
  /** 默认只返回 removed_at IS NULL；true 时含已软删（本轮可不实现） */
  includeRemoved?: boolean;
}

interface NeedReviewRemoveInput {
  id: string;
}

interface NeedReviewApi {
  list: (input?: NeedReviewListInput) => Promise<IpcResult<{ items: NeedReviewItemDto[] }>>;
  /** 软删：写 removed_at；不改写历史 messages */
  remove: (input: NeedReviewRemoveInput) => Promise<IpcResult<{ removedId: string }>>;
}
```

### 8.3 通道表

| Channel | 方向 | 说明 | PRD |
|---------|------|------|-----|
| `knowmate:learning:ask` | invoke | 校验模型与参数 → 落库 user → 启动学习流水线；**立即**返回 `requestId` | FR-CHAT-001/005、FR-UND-001 |
| `knowmate:learning:cancel` | invoke | 停止指定 `requestId` | §10.4 停止生成 |
| `knowmate:learning:progress` | event | `started` / `delta` / `final` | 流式展示 |
| `knowmate:conversation:listMessages` | invoke | 打开对话后拉历史；含 `citations` / `selfExplainFeedback` 快照 | FR-CHAT-006、FR-REC |
| `knowmate:citation:get` | invoke | 单条消息的引用列表（可重算 validity） | FR-CHAT-004、TC-CITE |
| `knowmate:needReview:list` | invoke | 需要再看列表；默认 `removed_at IS NULL` | FR-REC-002 |
| `knowmate:needReview:remove` | invoke | 软删一条需要再看 | FR-REC-002 |
| `knowmate:shell:openExternal` | invoke | 仅 http/https；见 §7.2 | FR-IDX-003、TC-CITE-07 |

### 8.4 `learning:ask` 校验与分支

Main 在启动模型前必须完成：

1. `conversationId` 存在。  
2. `content` 非空（`switch_skill` 允许短占位，如「用费曼学习法」）。  
3. **解析生效 `learningMode`**（见下；含 `review`）。  
4. **模型已配置**（`isModelConfigured`）：否则 `E_MODEL_NOT_CONFIGURED`，不落库。  
5. 无进行中的同对话请求。  

#### 8.4.0 生效 mode / skillAction 解析（写死）

| 优先级 | 规则 |
|--------|------|
| 1 | 显式 `learningMode` 为 `direct` / `feynman` / `simon` / `review` → 采用 |
| 2 | `content` 含「用费曼…」且无更强西蒙 → `feynman`；含「用西蒙…」→ `simon`（**压过**「复习|回顾」） |
| 3 | 无费曼/西蒙点名，且 `content` 含「复习|回顾」→ `review`（`usedAudienceDefault=false`） |
| 4 | 省略且无短句指定 → 人群默认：`student`/`exam`→`feynman`；`self`/`professional`→`simon`；**永不**默认 review |
| 5 | 显式 `skillAction` 优先；否则 content 启发式；再否则 `continue` |
| 6 | 「用费曼…直接告诉我」→ mode=`feynman` + `direct_answer`（TC-MAIN-07） |

顶栏/点选：费曼/西蒙/回顾传 `learningMode` + `skillAction:'switch_skill'`；「直接看答案」传当前生效技能 mode（或 `direct`）+ `direct_answer`。

**分支选择：**

| 条件 | 分支 |
|------|------|
| 最近助手为 `insufficient` 且一般知识意图（方案 A） | **AI 说明**；见 §8.4.1 |
| `skillAction='self_explain'` | **自述反馈引擎**；见 §8.4.3 |
| 费曼 `await_retell`/`feedback` 且 `continue` | 自述反馈引擎 |
| 生效 mode=`review` | **回顾编排**；见 §8.4.5 / AI_DESIGN §5.3 |
| 生效 mode=`direct`，或 `direct_answer` 且无活跃技能需打断 | **直接解答** |
| 生效 mode=`feynman`/`simon` | **技能编排** |
| `direct_answer` 且活跃费曼/西蒙/回顾会话 | 资料仍在则完整讲解；回顾 `source_gone` 则不新编讲解 |

「明确要求一般知识」意图不变：正文含如「用一般知识说说」「一般知识」「结合网络」「不查教材」等；**未**匹配则不得自动联网。

#### 8.4.1 AI 说明分支

1. 组装专用 Prompt（AI_DESIGN §7）；模型输出 JSON：`{"explanation": string, "web_links": [{"url": string, "title"?: string}]}`。  
2. 只保留可解析的 `http:` / `https:` URL；丢弃其余。  
3. **≥1 条有效链接**：落库 `result_type=general_knowledge`，`citations=[]`，`web_references` 写入链接；`content` 为说明正文（UI 标题固定「AI 说明，不是教材原文」）。  
4. **0 条有效链接**：不落 `general_knowledge`；落库 `failed`，文案「这次没有拿到网页参考，因此不展示一般知识回答」；`web_references` 空。  
5. 流式仍为方案 B；取消 → `stopped`。禁止教材页码、禁止「已核验的网络内容」。

#### 8.4.2 技能分支要点

- 无范围/解析中/未配置：与直接解答相同，**不**启动技能会话。  
- 检索空：`insufficient`；费曼 **不**进入复述评价；西蒙拆分失败 **不**展示空白列表。  
- `listMessages`：每条 `MessageDto.skillSessionId`；**不**强制每条内嵌完整 `skillSession`（避免膨胀）。UI 需要列表时：以 progress `final.skillSession` 为准，或后续可加轻量查询（本轮不做新通道）。  
- **不**新增 `MessageResultType` 枚举值；技能进度用 `skill_sessions.current_step` + 可选 `skillSession` 摘要表达。  
- **不**新增独立 IPC 事件通道；逐步技能复用 `learning:progress`。

#### 8.4.3 自述反馈引擎（FR-UND-001）

输入：用户自述、对话 scope、可选知识点。流式仍方案 B。Prompt：`src/main/ai/prompts/selfExplain.ts`。

1. 检索相关片段。检索空 → `result_type='insufficient'`，说明资料不足无法对照；**不**写 `selfExplainFeedback`；**不**评价对错。  
2. 有命中 → 组装 prompt → 流式生成 → 解析分类 JSON → **引用校验**：`citation_ids` ⊆ 本轮命中；未知 id 丢弃；某类因此空了就空着，禁止伪造。  
3. 成功：`result_type='answered'` + `selfExplainFeedback`（含固定 `disclaimer`）+ 合并后的合法 `citations`。  
4. `shortInput`：`trim` 后少于 **20** 字（常量**待验证**）仍给反馈，并声明依据不足。  
5. 模型失败：保留 user 原文；助手 `failed`；允许重试；不写假反馈。  
6. 若 `missing`/`confused` 校验后仍有可定位项 → upsert `need_review`（DATABASE §9.4.2）。费曼路径可同时写 `skill_session_items`。  
7. 禁止整本 PDF；密钥规则同前。UI 禁止掌握百分比；禁止只回「正确/不正确」。

#### 8.4.4 `knowledge_point` upsert 优先级

写入 `need_review` 时（与 DATABASE §9.4.2 一致）：

1. 顶栏/会话已有知识点  
2. 当前 scope 章节标题  
3. 截断后的用户自述前 N=40 字  
4. 仍空 → `"（未命名知识点）"`

### 8.5 已完成边界（阶段 3 第一刀：复述反馈）

| 做 | 不做（当时） |
|----|------|
| `user_version=6`：`need_review`；`self_explain_feedback` 语义 | FR-QUIZ（现由 §8.7 承接）、回顾真逻辑、`wipeAll`、置顶 |
| `skillAction:'self_explain'`；费曼 `await_retell` 共用引擎 | 改流式方案 B |
| `needReview:list` / `remove`（软删） | 掌握度 / next_review_at |

### 8.6 `needReview:*`

| 规则 | 说明 |
|------|------|
| `list` | 默认 `WHERE removed_at IS NULL`，按 `last_at DESC` |
| `remove` | 只写 `removed_at=now`；幂等；不改 messages |
| `startReview` | 薄封装（FR-REC-003）：读条目 → 校验 → 可选收窄对话 scope → 内部 `learning:ask`（`learningMode:'review'` + `switch_skill` + `needReviewId`/`knowledgePoint`）→ 返回与 `learning:ask` 相同的 `LearningAskAccepted` |
| 空列表 | 「还没有需要再看的点」 |

```ts
// knowmate:needReview:startReview
NeedReviewApi.startReview: (input: NeedReviewStartReviewInput) => Promise<IpcResult<LearningAskAccepted>>
```

### 8.4.5 回顾分支（FR-SKILL-005）

1. 解析知识点：`needReviewId` 行 → `knowledgePoint` 字段 → content 去「复习/回顾」后截取 → 否则请用户说出要点（不建空回顾）。  
2. 若带 `documentId`/`chapterId`（或从 need_review 行）：`setConversationScope` 收窄到该资料/章。  
3. 建/续 `skill_sessions`（`skill='review'`）；旧费曼/西蒙 `switched`。  
4. 按 AI_DESIGN §5.3 走 gather→replay→optional_quiz→completed；`source_gone` 不调检索讲解、不走 AI 说明。  
5. 可选新题复用 Practice + FR-QUIZ-003；失败保留回顾正文。  
6. 流式仍方案 B；Prompt 用户不可见。

### 8.7 `practice:*`（阶段 3 第二刀；FR-QUIZ）

**生成模式（已选定）：同步 invoke。**  
`practice:generate` 在 Main 内完成检索 → 选主文档 → 调模型出题 → FR-QUIZ-003 检查 → 落库后，**一次返回**完整 `PracticeSetDto`（含 `shown` 题）。不新增 progress 事件通道；出题 Prompt **不对 Renderer / UI 暴露**。耗时可阻塞 invoke（与设置页 test 类似量级可接受）；超时走模型超时错误 → `status='failed'`。

#### 8.7.1 类型

```ts
export type PracticeCount = 3 | 5 | 8
export type PracticeSetStatus =
  | 'generating' | 'ready' | 'in_progress' | 'completed' | 'failed' | 'abandoned'
export type PracticeQuestionType = 'single' | 'short'
export type PracticeCheckStatus = 'shown' | 'discarded'
export type PracticeAttemptResult = 'correct' | 'wrong' | 'received_feedback'

export const PRACTICE_SOURCE_LABEL = '根据你的资料出题' as const

export interface PracticeQuestionDto {
  id: string
  setId: string
  sortOrder: number
  stem: string
  type: PracticeQuestionType
  options: string[] | null          // single: 长度 4；short: null
  correctIndex: number | null       // 仅答后或本地判分需要时对 Renderer 可见；未作答前仍可下发（V1.0 接受）
  explanation: string | null
  knowledgePoint: string | null
  chunkId: string
  documentId: string
  pageStart: number | null
  pageEnd: number | null
  fileName: string
  chapterTitle: string | null
  sourceLabel: typeof PRACTICE_SOURCE_LABEL
  checkStatus: PracticeCheckStatus
  attempt: PracticeAttemptDto | null
}

export interface PracticeAttemptDto {
  id: string
  questionId: string
  answer: { selectedIndex: number } | { text: string }
  result: PracticeAttemptResult
  feedback: SelfExplainFeedbackDto | null  // 简答；单选通常 null
  createdAt: string
}

export interface PracticeSetDto {
  id: string
  conversationId: string | null
  documentId: string
  chapterId: string | null
  knowledgePoint: string | null
  documentFileName: string | null
  requestedCount: PracticeCount
  actualCount: number
  status: PracticeSetStatus
  countNote: string | null
  failReason: string | null
  questions: PracticeQuestionDto[]  // get/generate：默认仅 shown；list 摘要可不带题
  createdAt: string
  updatedAt: string
}

export interface PracticeGenerateInput {
  conversationId: string
  count: PracticeCount              // 默认由 UI 传 5
  knowledgePoint?: string
}

export interface PracticeGetInput { setId: string }
export interface PracticeListInput { conversationId?: string; limit?: number }
export interface PracticeSubmitAnswerInput {
  questionId: string
  answer: { selectedIndex: number } | { text: string }
}
export interface PracticeAbandonInput { setId: string }
```

#### 8.7.2 通道

| Channel | 类型 | 说明 |
|---------|------|------|
| `knowmate:practice:generate` | invoke | 同步生成；成功返回 `{ set: PracticeSetDto }`。`actualCount=0` → `status=failed`，UI 不进作答。部分通过时 `countNote` 必填 |
| `knowmate:practice:get` | invoke | `{ set }`；含 shown 题与已有 attempts；用于续作 |
| `knowmate:practice:list` | invoke | `{ sets: PracticeSetDto[] }`；摘要级（`questions` 可空数组） |
| `knowmate:practice:submitAnswer` | invoke | 判分/反馈 + 落库 attempt；返回 `{ set, question, attempt }`。单选本地对错；简答走自述对照引擎，`result='received_feedback'`，**无正确率 %** |
| `knowmate:practice:abandon` | invoke | 可选；`status='abandoned'` |

#### 8.7.3 业务规则（IPC 侧）

| 项 | 约定 |
|----|------|
| 单文档 | 见 DATABASE §9.2.1；返回的 `documentId` / 题内快照一致 |
| 标签 | 每道 shown 题 `sourceLabel` 固定「根据你的资料出题」 |
| 禁止文案 | 不得出现网络链接、「AI 出题」、「已核验的网络内容」、「教材原题」；结束页不用「成绩单」 |
| 错题 | 单选 wrong / 简答有遗漏 → `need_review` upsert（`source_type='quiz'`） |
| 重学入口 | Renderer 可打开该知识点对话或带 scope 的新 ask；回顾技能真逻辑标「后续接入」（TC-QUIZ-06 占位） |
| 密钥 / Prompt | 与 learning 相同；错误与事件载荷禁止 API Key 与系统提示全文 |
| 并发 | 同一对话同时只允许一个 `generating`；重复 generate → `E_VALIDATION` |

#### 8.7.4 本切片边界（阶段 3 第二刀）

| 做 | 不做 |
|----|------|
| `user_version=7` 练习三表；`practice:*` | 回顾技能真逻辑、wipeAll、置顶 |
| 同步 generate；基础检查；逐题作答；结束摘要 | P1 网络题 / 自动改写；流式出题事件 |
| 错题 → need_review quiz；记录列表可打开练习 | 改 need_review 语义与自述冲突 |

验收：TC-QUIZ-01～05、08；TC-MAIN-05；TC-QUIZ-06 占位；回归 self-explain / stage2 / learning / settings / stage1。

---

## 9. 服务 ↔ Channel 映射

| Main 模块 | Channels |
|-----------|----------|
| ConversationService | conversation:*（含 rename / remove / **listMessages**）、app:getLastConversation |
| DocumentService | document:*（含 resolveDuplicate） |
| ParsePipeline | cancel/reparse + parse:progress 事件 |
| IndexService | （无直接业务 IPC；由解析发布/删除路径同事务触发；回填在 migrate） |
| RetrievalService | retrieval:search、retrieval:integrityCheck；学习流水线内部调用 |
| SettingsService | settings:* 、app:getDefaultAudience / setDefaultAudience |
| LearningOrchestrator | **learning:ask / cancel + learning:progress**；自述反馈引擎 |
| PracticeService | **practice:generate / get / list / submitAnswer / abandon** |
| NeedReviewService | **needReview:list / remove** |
| ModelClient | 无直接业务 IPC；供 settings.test、LearningOrchestrator、PracticeService |
| （引用） | citation:get；落库由 LearningOrchestrator 写 citations 表 |

没有 WorkspaceService。

---

## 10. 变更规则

1. 先改本文，再改 shared 类型、Main、Preload、Renderer。
2. 禁止只改一端。
3. 新增可选字段可兼容；改语义须升约定并同步 ROADMAP/测试。
4. 废弃的 `workspace.*` 不得以「兼容旧原型」为理由重新暴露。

---

## 11. 修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-11-16 | 通道清单初稿 |
| 0.2 | 2026-11-16 | P0：阶段 1 类型契约、Preload API、解析订阅协议、openExternal 校验、Settings 阶段澄清 |
| 0.3 | 2026-11-18 | 对应 PRD 1.6：废弃 workspace.* 与 getLastWorkspace；document 导入/列表/删除不再接收 workspaceId；新增 conversation create/list/search/open/setScope/setAudience，以及全局 default_audience |
| 0.4 | 2026-11-18 | 补丁：conversation.rename / conversation.remove；置顶仍不纳入（无 Schema） |
| 0.5 | 2026-11-18 | §3 补上切片 1 `ping` 兼容通道 |
| 0.6 | 2026-11-30 | 阶段 2 切片 1：§7.1 记录 settings get/save/test/deleteKey 的实现语义与错误码映射；`wipeAll` 仍未实现。无新通道、无类型变更 |
| 0.7 | 2026-11-30 | 阶段 2 切片 2 前置：§8 流式选定方案 B；learning / listMessages / citation 类型契约；ADR-20261130；实现尚未开始 |
| 0.8 | 2026-11-30 | 直接解答已接通 learning / listMessages / citation；仓库现状回写 |
| 0.9 | 2026-11-30 | AI 说明：WebReferenceDto、方案 A 触发、§8.4.1；shell.openExternal 本切片实现 |
| 1.0 | 2026-11-30 | 费曼/西蒙：LearningAskInput 开放 mode/skillAction；SkillSessionSummaryDto；§8.4.0/8.4.2；边界改 §8.5 |
| 1.1 | 2026-11-30 | 阶段 3 第一刀：`self_explain`、SelfExplainFeedbackDto、needReview list/remove、§8.4.3/8.4.4/8.6；MessageDto.selfExplainFeedback |
| 1.2 | 2026-11-30 | 阶段 3 第二刀：§8.7 `practice:*` 同步生成契约；PracticeSet/Question/Attempt DTO；边界改 FR-QUIZ |
| 1.3 | 2026-12-02 | 阶段 3 第三刀：允许 review；§8.4.0/8.4.5；needReview:startReview；LearningAskInput 增 kp/scope 字段 |
| 1.4 | 2026-12-02 | 阶段 4 第一刀：§7.1 `wipeAll` 语义与 `E_DELETE_FAILED`；确认仅 UI；`default_audience`→`self` |
| 1.5 | 2026-12-02 | 阶段 4 第三刀：学习落库失败 `E_REPLY_SAVE_FAILED`（TC-EX-11 / FR-REC-001）；无新通道 |
