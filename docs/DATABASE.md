# 知伴 PC（KnowMate）数据库设计

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | 数据库设计 |
| 对应需求 | [PRD.md](./PRD.md) 1.6（第 12 章；容器模型以 2026-11-18 已确认变更为准） |
| 对应选型 | SQLite + FTS5，[TECH_STACK.md](./TECH_STACK.md) |
| 文档状态 | 已确认（P0 可执行约定 + 阶段 1 最小 Schema；2026-11-18 废弃工作区） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-11-30（阶段 2 前置：§9.1 messages / citations 可执行 DDL；`user_version` 建议 3） |

PRD 定义产品对象；本文定义物理约定。字段可微调，但不得破坏：召回不超出对话声明的范围、未发布不可检索、删除一致性、reparse 旧索引保留至新发布成功。

**仓库现状：** 运行时 DB 为 `{userData}/knowmate.sqlite`。切片 5：`user_version=2` 含 `chunks_fts`；发布/删除双写；启动回填 published+active。**messages / citations 已建**（`user_version=3`，见 §9.1 / `v3Schema.ts`）。**不提供** 从 `workspaces` 迁到全局知识库的脚本。

**已废弃：** `workspaces` 表、任何 `workspace_id`、`last_workspace_id`，以及 PDF 路径中的 workspace 段。工作区不再作为资料容器。PDF 进入全局知识库；对话独立保存，并用 scope 决定召回范围。

---

## 2. 存储布局

| 项 | 约定 |
|----|------|
| 引擎 | SQLite 单文件 |
| DB 路径 | `{app.getPath('userData')}/knowmate.sqlite`。Main 启动时 `app.setName('knowmate')`，开发态一般为 `%APPDATA%/knowmate/knowmate.sqlite`。`productName: KnowMate` 仅安装包/快捷方式显示名，不另开 userData。本机若仍有空的 `%APPDATA%/KnowMate/`，多为历史遗留，可手动删除（应用不会自动合并/删除） |
| PDF 目录 | `{userData}/files/{document_id}/`；`documents.storage_path` 存相对 userData 的路径（例：`files/{document_id}/教材.pdf`），运行时用 `path.join(userData, storage_path)` 解析 |
| 密钥 | safeStorage 密文进 `app_settings`；**禁止**明文 API Key |
| 访问 | **仅 Main**；`PRAGMA foreign_keys = ON` 每个连接必须执行 |

一份资料一个目录，目录名就是 `document_id`。不按工作区、课程或对话再套一层。

### 2.1 ID 与时间（阶段 1 起统一）

| 项 | 格式 |
|----|------|
| ID | TEXT，**UUID v4**（小写带连字符） |
| 时间 | TEXT，**ISO-8601 UTC**（例：`2026-11-18T02:00:00.000Z`） |

---

## 3. 设计原则

1. 可召回片段必须同时满足 `published = 1` 且 `index_generation = documents.active_generation`。
2. 再按对话 scope 收窄（见 §11）。`library` 表示全库已发布片段，是 New Chat 的显式默认，不是漏了过滤条件。
3. scope 为 `documents` 或 `chapters` 时，不得召回范围外资料。该范围因删除资料而变空时，**不得**自动改成 `library`。
4. Citation 等使用快照；资料删除后历史可读、validity 失效。
5. 删除资料 = 删该 `document_id` 目录 + 相关行 + FTS；禁止列表与检索不一致。
6. V1.0 不做间隔复习；禁止 UI 使用 `next_review_at`。

---

## 4. 人群枚举映射

| 存储值（DB） | PRD 名称 |
|--------------|----------|
| `student` | 在校学生 |
| `self` | 自学者 |
| `exam` | 应试备考 |
| `professional` | 在职学习者 |

应用层双向映射；UI 展示中文，库内仅存英文枚举。

人群不再挂在工作区上：

| 位置 | 含义 |
|------|------|
| `app_settings.default_audience` | 全局默认。缺省写入 `self` |
| `conversations.audience` | 非空时只覆盖这一条对话。`NULL` 表示沿用全局默认 |

生效人群 = `conversations.audience` 若非空，否则 `default_audience`。用户当次点名的方法仍优先于人群预设（产品规则，不在本表展开）。

---

## 5. 重新解析：`index_generation`（MVP 选定）

### 5.1 为何选它

| 方案 | 复杂度 | 结论 |
|------|--------|------|
| **index_generation（采用）** | 低～中 | 同表增加代数；发布时事务切换 `active_generation` 并清理旧代 |
| Shadow 表 | 高 | 双表切换，MVP 过重 |

**适用范围：** 满足 PRD DEC-12「新任务 ready/partial 前不撤销旧已发布索引；失败则继续用上一份」。

### 5.2 规则

1. `documents.active_generation` 表示**当前对外可学习**的代数（无成功发布前可为 `0`）。
2. 每次解析任务分配 `parse_tasks.target_generation = active_generation + 1`（若尚无成功索引，可为 `1`）。
3. 新任务产生的 `chapters` / `chunks` 写入该 `target_generation`，初始 `chunks.published = 0`，**不写 FTS**（或写了也不可查，见同步规则）。
4. 任务成功（ready/partial）：**同一事务内**：
   - 将该 generation 的可发布 chunks 设 `published = 1` 并写入 FTS；
   - `documents.active_generation = target_generation`；
   - 删除（或标记不可用并移出 FTS）**旧 generation** 的 chapters/chunks；
   - 更新 document.status；
   - 若对话 scope 指向旧代 `chapter_id`：按同一 `document_id` 的标题与起止页改指向新代章节；对不上的 scope 行删除。删空后不得把 `scope_kind` 改成 `library`。
5. 任务失败/取消/中断：不改 `active_generation`；删除或保留未发布新代数据均可，但**不得**让未发布新代进入召回；旧代 FTS 保持可查。若 `active_generation > 0`，`documents.status` 回到上次成功发布该代的 `parse_tasks.status`（`ready` 或 `partial`），不能沿用 reparse 入队时写的 `queued`。

---

## 6. FTS5 与业务表同步（应用层双写 + 事务）

**选定策略：** Main 的 IndexService **在同一 SQLite 事务内**维护 `chunks` 与 `chunks_fts`，**阶段 1 不依赖触发器**（避免隐藏逻辑；AI Coding 更易读）。

| 事件 | 行为 |
|------|------|
| 新建未发布 chunk | 只写 `chunks`（published=0）；**不写** FTS |
| 发布（published 0→1 且 generation=即将激活的代） | `INSERT` FTS 行；与更新 chunks 同事务 |
| 文本修改（若发生） | 同事务更新 `chunks` + `DELETE/INSERT` FTS（仅当 published=1 且为 active 代） |
| published 1→0 或删除 chunk | 同事务 `DELETE FROM chunks_fts WHERE chunk_id=?` |
| 切换 active_generation | 同事务：为新代写入 FTS；`DELETE` 旧代 chunk 对应 FTS 行并删旧代 chunks |
| 取消/未发布 | 确保 FTS 无该代 chunk_id |

**一致性保证：** 任何发布/切换/删除路径禁止「只改一边」。失败则事务回滚。  
**自检（测试）：** 全库范围内，`published=1 AND generation=active` 的 chunk_id 集合与 `chunks_fts` 的 chunk_id 集合一致。不再按 workspace 分组抽查。

### 6.1 中文 tokenizer（切片 5 已决策）

**方案 A：** 应用层 CJK bigram 预处理 → FTS5 `tokenize='unicode61'`（切分的是 bigram/Latin token，不是未处理汉字长串）。详见 TECH_STACK §7.3。

```sql
CREATE VIRTUAL TABLE chunks_fts USING fts5(
  chunk_id UNINDEXED,
  document_id UNINDEXED,
  chapter_id UNINDEXED,
  index_generation UNINDEXED,
  text,
  tokenize = 'unicode61'
);
```

`text` 列存 **bigram 变换后** 的串；`chunks.text` 仍为原文。查询必须同变换。  
曾对比的「原文 + unicode61」仅作验证对照，**不是**生产方案。

New Chat 默认全库走 FTS，**禁止**全库 `LIKE`。

---

## 7. 事务边界（最低要求）

| 操作 | 事务 |
|------|------|
| 发布新 generation + 切 active + 更新 FTS + 删旧代 + 改写章节 scope | **单一事务** |
| 删除 document | 单一事务 + 之后删 `{userData}/files/{document_id}/`；文件失败须可重试且不留可检索孤儿 |
| 设置对话 scope（替换 `conversation_scopes` 与 `scope_kind`） | 单一事务 |
| 单条学习消息 + citations | 单一事务 |
| 普通列表读取 | 可不显式事务 |

---

## 8. 阶段 1 最小可执行 Schema

阶段 1 建全局知识库与对话壳所需的表。`messages` / 练习 / 技能会话表见 §9，**阶段 1 可不建**。对话表本身在阶段 1 必建：左栏 New Chat / Search Chat 与 scope 不依赖学习生成。

```sql
-- 每个连接：
PRAGMA foreign_keys = ON;

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  file_name TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  content_hash TEXT,
  byte_size INTEGER,
  page_count INTEGER,
  status TEXT NOT NULL,
  warning TEXT,
  active_generation INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 全库查重，不按容器分桶。允许「仍导入」生成第二条相同哈希的资料，故不做 UNIQUE。
CREATE INDEX ix_documents_hash
  ON documents(content_hash)
  WHERE content_hash IS NOT NULL;

CREATE TABLE parse_tasks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  target_generation INTEGER NOT NULL,
  error_code TEXT,
  success_pages TEXT,
  failed_pages TEXT,
  started_at TEXT,
  ended_at TEXT
);

CREATE INDEX ix_parse_tasks_document ON parse_tasks(document_id);

CREATE TABLE chapters (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  index_generation INTEGER NOT NULL,
  parent_id TEXT,
  title TEXT NOT NULL,
  level INTEGER,
  page_start INTEGER,
  page_end INTEGER,
  source_type TEXT NOT NULL CHECK (source_type IN ('toc','inferred','full','manual'))
);

CREATE INDEX ix_chapters_doc_gen ON chapters(document_id, index_generation);

CREATE TABLE chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chapter_id TEXT,
  index_generation INTEGER NOT NULL,
  page_start INTEGER,
  page_end INTEGER,
  text TEXT NOT NULL,
  published INTEGER NOT NULL CHECK (published IN (0,1)),
  created_at TEXT NOT NULL
);

CREATE INDEX ix_chunks_recall
  ON chunks(document_id, chapter_id, index_generation, published);

-- 默认全库召回没有 document 前缀，供 published + active generation 过滤使用。
CREATE INDEX ix_chunks_published_gen
  ON chunks(published, index_generation);

-- FTS：切片 5 / user_version=2 创建。tokenize=unicode61 + 应用层 CJK bigram（TECH_STACK §7.3）。
-- 无 workspace_id。过滤 document/chapter 时 JOIN chunks/documents；不把未发布行写入本表。
-- CREATE VIRTUAL TABLE chunks_fts USING fts5(
--   chunk_id UNINDEXED,
--   document_id UNINDEXED,
--   chapter_id UNINDEXED,
--   index_generation UNINDEXED,
--   text,
--   tokenize = 'unicode61'
-- );

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  title TEXT,
  -- NULL：未覆盖，生效人群始终读当前 default_audience，不在创建时做快照
  audience TEXT CHECK (
    audience IS NULL OR audience IN ('student','self','exam','professional')
  ),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('library','documents','chapters')),
  last_opened_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- chapter_id 用空字符串表示「整本教材」，避免 NULL 破坏主键去重。
-- 不给 chapters 加 FK：章节行随 generation 替换，改写规则见 §5.2。
CREATE TABLE conversation_scopes (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (conversation_id, document_id, chapter_id)
);

CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
```

这张范围表是 PRD 12.2「范围资料 / 范围章节」的物理形式。只有一项时，一行就等于那一列；两项都没有（`library` 且零行）等于全库。一次从对话里导入多份 PDF 都成功时，按 FR-DOC-001 把这些资料都写入范围，不改回全库，也不擅自只留最后一份。

`conversation_scopes` 与 `scope_kind` 的对应关系由应用层在同一事务内维护：

| `scope_kind` | 行 |
|--------------|----|
| `library` | 零行。召回全库已发布片段 |
| `documents` | 每本教材一行，`chapter_id = ''` |
| `chapters` | 每个章节一行，`chapter_id` 为该章 id，且该章属于同行的 `document_id` |

`user_version`：v1=§8 业务表；**v2=`chunks_fts`**；**v3=`messages`+`citations`（当前运行时目标）**。破坏性变更走迁移脚本目录：

| 路径 | 用途 |
|------|------|
| `src/main/db/migrations/001_v1.sql` | 人读 DDL（与 §8 对齐） |
| `src/main/db/migrations/v1Schema.ts` | 运行时 v1 SQL |
| `src/main/db/migrations/v2Schema.ts` | `chunks_fts` |
| `src/main/db/migrations/v3Schema.ts` | messages + citations |
| `src/main/db/migrate.ts` | `PRAGMA user_version`；当前目标版本 **3**；迁移后回填 FTS |

### 8.1 `app_settings` 键

| 键 | 阶段 | 说明 |
|----|------|------|
| `library_created_at` | 阶段 1 | 本机唯一知识库的创建时间（FR-KB-001）。不建知识库表，也不在 `documents` 上存库 ID |
| `default_audience` | 阶段 1 | `student` / `self` / `exam` / `professional`。首次初始化写入 `self` |
| `last_conversation_id` | 阶段 1 | 上次打开的对话；启动进入该对话，不进入已废弃的 PG-HOME。对话删除后置空 |
| `model_endpoint` | 阶段 2 切片 1 已启用 | 模型地址（http/https，保存时去首尾空白） |
| `model_name` | 阶段 2 切片 1 已启用 | 模型名 |
| `key_ciphertext` | 阶段 2 切片 1 已启用 | safeStorage Async API 产出的密文字节，**base64 文本**存放；禁止明文。删除密钥只清此键 |
| `data_disclosure_accepted` | 阶段 2 切片 1 已启用 | 送出说明已确认，值 `1`；删除密钥时保留 |
| `model_settings_updated_at` | 阶段 2 切片 1 已启用 | 模型配置最近一次保存 / 删除密钥的 ISO 时间；对应 `SettingsPublicDto.updatedAt`。仍是 key/value，**未改表结构** |

不再使用 `last_workspace_id`。

---

## 9. 后续阶段表

### 9.1 messages / citations（阶段 2 直接解答：可执行 DDL）

对话壳层已在 §8。下列表在**下一实现切片**创建；目标 `PRAGMA user_version = 3`。迁移代码写在实现切片（建议 `src/main/db/migrations/v3Schema.ts`），**本文定案前不得先改 `migrate.ts` 冒充已建表**。ID / 时间为 §2.1（UUID v4、ISO UTC）。**无 `workspace_id`。**

与 `conversations` 关系：`messages.conversation_id` → `conversations(id)` `ON DELETE CASCADE`；删除对话时消息与引用一并删除。知识库 PDF 不随对话删除。

```sql
-- user_version: 2 → 3（实现切片执行）

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL DEFAULT '',
  -- 本轮学习方式；直接解答 = direct；user/assistant 均可记；system 通常 NULL
  learning_mode TEXT CHECK (
    learning_mode IS NULL OR learning_mode IN ('direct', 'feynman', 'simon', 'review')
  ),
  -- 仅 assistant：对齐 PRD 12.2 结果类型
  result_type TEXT CHECK (
    result_type IS NULL OR result_type IN (
      'answered', 'insufficient', 'general_knowledge', 'stopped', 'failed'
    )
  ),
  request_id TEXT,
  error_code TEXT,
  -- 本轮检索是否发生过「范围内扩大一次」
  retrieval_expanded INTEGER NOT NULL DEFAULT 0
    CHECK (retrieval_expanded IN (0, 1)),
  -- 费曼/西蒙会话；直接解答为 NULL。技能表未建前不加 FK
  skill_session_id TEXT,
  -- 阶段 3 自述反馈 JSON；直接解答切片不写
  self_explain_feedback TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_messages_conversation_created
  ON messages(conversation_id, created_at);
CREATE INDEX idx_messages_request ON messages(request_id);

CREATE TABLE citations (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  -- 软引用：资料删除后可空或保留旧 id，validity 改为 document_deleted
  chunk_id TEXT,
  document_id TEXT,
  document_filename_snapshot TEXT NOT NULL,
  chapter_title_snapshot TEXT,
  page_start INTEGER,
  page_end INTEGER,
  -- 展示用快照；禁止只存模型胡编页码而无片段文本
  snippet_text_snapshot TEXT NOT NULL,
  validity TEXT NOT NULL CHECK (
    validity IN ('valid', 'chunk_missing', 'document_deleted')
  ),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_citations_message ON citations(message_id, sort_order);
```

| 约定 | 说明 |
|------|------|
| 落库时机 | `ask` 立即插入 `user` 行；`assistant` **仅在流式终态**插入（见 IPC_API §8.1）。`delta` 不写库 |
| `answered` | 必须至少 1 条 `validity='valid'` 的 citation，或按 11.4 降为 `insufficient` |
| `insufficient` / `stopped` | citations 表无行 |
| `general_knowledge` | **本切片不写**；留给 AI 说明切片 + `web_references` |
| 删除资料 | 引用该资料的 citation → `validity='document_deleted'`（可清空 `chunk_id`）；历史消息正文保留 |
| 启动修复 | 若存在无同 `request_id` assistant 的尾部 user 消息 → 补 `failed` + `E_REPLY_INTERRUPTED` |

#### `web_references`（延后）

直接解答**不需要**网页参考。DDL 预留如下，**不进入 `user_version=3`**；在「资料不足 + AI 说明」切片再升版本（建议 `user_version=4`）并实现 `shell.openExternal`。

```sql
-- 延后：勿在 v3 迁移执行
CREATE TABLE web_references (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_web_references_message ON web_references(message_id);
```

不存网页正文，不存「已核验」状态（PRD）。

### 9.2 practice_sets（可执行 scope）

禁止含糊的「scope 字段」。使用显式列。练习仍要落在明确教材上，不因为对话是全库就混合出题。

| 列 | 说明 |
|----|------|
| conversation_id | 可空；有则记录从哪次对话发起 |
| document_id | 必填 |
| chapter_id | 可空 |
| knowledge_point | 可空 TEXT |
| requested_count / actual_count / status / created_at | 同前 |

无 `workspace_id`。questions / attempts / mistakes / learning_records 阶段 3 再建，同样不挂工作区。

### 9.3 技能会话（与 AI_DESIGN 对齐）

西蒙知识点列表、费曼步骤等 **不**散落在无结构的 message 里作为唯一真相。

| 表 | 用途 |
|----|------|
| `skill_sessions` | id, conversation_id?, skill (`feynman`/`simon`/`review`), status, audience（开场时的生效人群）, document_id, chapter_id, knowledge_point, created_at, updated_at |
| `skill_session_items` | id, session_id, sort_order, title, source_type (`material`/`ai_organized`), item_status (`pending`/`active`/`recalled`/`skipped`), payload_json |

**阶段 1 不建。** 阶段 2 实现西蒙/费曼前必须建或提供等价 JSON 列方案（若用 JSON，须在本文改写为单一方案并更新 AI_DESIGN 指针）。  
**当前默认设计：** 上表结构（显式表，便于回顾与测试）。无 `workspace_id`。

---

## 10. 删除与级联

| 操作 | 行为 |
|------|------|
| 移除资料 | 事务内删 FTS、文档行（CASCADE 章节、chunks、解析任务、`conversation_scopes`）+ 删 `{userData}/files/{document_id}/`。对话若已存在则 `citations.validity → document_deleted`（阶段 2+，`user_version≥3`）。scope 被删空时保持原 `scope_kind`，不改成全库 |
| 删除对话 | CASCADE 删 `conversation_scopes`；`user_version≥3` 时 CASCADE 删 `messages`（进而 `citations` / 将来的 `web_references`）。若 id 等于 `last_conversation_id`，将该设置置空。不删除知识库 PDF |
| wipe all | 删 DB 文件或清空全表 + `files/` + 密钥 |
| FTS 残留 | 删除 chunks 后必须同步删 `chunks_fts`（应用层；因无触发器） |

**注意：** FTS5 虚表通常 **无 FK CASCADE**。删除路径必须显式维护 FTS。

没有「删除工作区」操作。

---

## 11. 检索约束

1. 只召回 `published = 1 AND index_generation = documents.active_generation`。
2. 范围来自当前对话，而不是工作区：
   - `library`：全库已发布片段（New Chat 默认）；
   - `documents`：仅 scope 中的 `document_id`；
   - `chapters`：仅 scope 中的 `document_id` + `chapter_id`。
3. 指定章节时，最多扩大一次到同一教材内的相邻或父章节，且须可说明；不得扩到其他教材或默默变成全库。指定教材时最多再检索一次，仍只在这些教材内。已经是全库时不再扩大。
4. 禁止整本文本送模型。
5. `/` 或 `+` 里的「从本地目录选择」是让用户选中本地 PDF 文件（一次最多 10 个）。这些文件入库，并把成功导入的资料设为当前对话的 `documents` 范围。不扫描整个目录，不保存目录路径，也不监听后续新增文件。知识库页面上的导入只入库，不改对话范围。

---

## 12. 损坏与恢复（MVP 最低）

不实现复杂修复工具。若 DB 打开失败：提示用户可「删除全部本地数据」或人工删除 userData 下库文件；**不得**在损坏状态下假装知识库为空且静默可写。

---

## 13. 修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-11-16 | 逻辑 schema 初稿 |
| 0.2 | 2026-11-16 | P0：foreign_keys、事务、FTS 应用层同步、index_generation reparse、阶段 1 DDL、practice scope、技能表、人群映射、禁止 unicode61 定案 |
| 0.3 | 2026-11-18 | 对应 PRD 1.6：废弃 workspaces 与 workspace_id；PDF 改为 `{userData}/files/{document_id}/`；chunks/FTS 按 document、chapter 或全库加 published 召回；conversations 独立并含 scope；app_settings 改为 default_audience、last_conversation_id |
| 0.4 | 2026-11-19 | 切片 3：明确 `storage_path` 为相对 userData 路径 |
| 0.5 | 2026-11-19 | 切片 4：业务行已可发布；FTS 同步明确延后到切片 5 |
| 0.6 | 2026-11-19 | 切片 5：chunks_fts + CJK bigram；user_version=2 |
| 0.7 | 2026-11-30 | 阶段 2 切片 1：§8.1 模型设置键启用，新增 `model_settings_updated_at`；`key_ciphertext` 明确为 base64 文本。key/value 追加，不改表结构，`user_version` 不变 |
| 0.8 | 2026-11-30 | 阶段 2 前置：§9.1 给出 messages/citations 可执行 DDL；建议实现切片 `user_version=3`；`web_references` 延后。尚未改 `migrate.ts` |
| 0.9 | 2026-11-30 | 直接解答：`v3Schema` 挂入 migrate；运行时目标 `user_version=3` |
