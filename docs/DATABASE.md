# 知伴 PC（KnowMate）数据库设计

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | 数据库设计 |
| 对应需求 | [PRD.md](./PRD.md) 1.6（第 12 章；容器模型以 2026-11-18 已确认变更为准） |
| 对应选型 | SQLite + FTS5，[TECH_STACK.md](./TECH_STACK.md) |
| 文档状态 | 已确认（P0 可执行约定 + 阶段 1 最小 Schema；2026-11-18 废弃工作区） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-11-30（阶段 3 第二刀：§9.2 练习表可执行 DDL；目标 `user_version=7`） |

PRD 定义产品对象；本文定义物理约定。字段可微调，但不得破坏：召回不超出对话声明的范围、未发布不可检索、删除一致性、reparse 旧索引保留至新发布成功。

**仓库现状：** 运行时 DB 为 `{userData}/knowmate.sqlite`。切片 5：`user_version=2` 含 `chunks_fts`；发布/删除双写；启动回填 published+active。**messages / citations**（`user_version=3`）；**`web_references`**（`user_version=4`）；**技能表**（`user_version=5`）；**`need_review`（`user_version=6`）**。阶段 3 第二刀目标：**练习表（`user_version=7`）**。**不提供** 从 `workspaces` 迁到全局知识库的脚本。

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

`user_version`：v1=§8 业务表；**v2=`chunks_fts`**；**v3=`messages`+`citations`**；**v4=`web_references`**；**v5=`skill_sessions`**；**v6=`need_review`**；**v7=`practice_*`（阶段 3 第二刀）**。破坏性变更走迁移脚本目录：

| 路径 | 用途 |
|------|------|
| `src/main/db/migrations/001_v1.sql` | 人读 DDL（与 §8 对齐） |
| `src/main/db/migrations/v1Schema.ts` | 运行时 v1 SQL |
| `src/main/db/migrations/v2Schema.ts` | `chunks_fts` |
| `src/main/db/migrations/v3Schema.ts` | messages + citations |
| `src/main/db/migrations/v4Schema.ts` | web_references |
| `src/main/db/migrations/v5Schema.ts` | skill_sessions / items |
| `src/main/db/migrations/v6Schema.ts` | need_review（阶段 3 第一刀） |
| `src/main/db/migrations/v7Schema.ts` | practice_sets / questions / attempts（阶段 3 第二刀） |
| `src/main/db/migrate.ts` | `PRAGMA user_version`；当前目标版本 **7**；迁移后回填 FTS |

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
  -- 阶段 3 自述反馈 JSON（见 §9.4.1）；仅成功对照反馈写入；检索空/失败不写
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
| `general_knowledge` | AI 说明切片：`citations` 空；有效链接在 `web_references`；无有效 http(s) 则**不**落此类型 |
| 删除资料 | 引用该资料的 citation → `validity='document_deleted'`（可清空 `chunk_id`）；历史消息正文保留 |
| 启动修复 | 若存在无同 `request_id` assistant 的尾部 user 消息 → 补 `failed` + `E_REPLY_INTERRUPTED` |

#### `web_references`（`user_version=4`）

仅挂在 `result_type='general_knowledge'` 的助手消息上。不存网页正文，不存「已核验」状态（PRD）。

```sql
-- user_version: 3 → 4
CREATE TABLE web_references (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_web_references_message ON web_references(message_id, sort_order);
```

### 9.2 练习（`user_version=7`；阶段 3 第二刀）

禁止含糊的「scope 字段」。使用显式列。**一套练习只对应单一 `document_id`**，不因对话是全库就混合多教材出题。无 `workspace_id`。独立 `mistakes` / `learning_records` 表本轮不建；错题经 `need_review`（`source_type='quiz'`）与 `practice_attempts` 表达。

目标：`PRAGMA user_version = 7`。迁移：`src/main/db/migrations/v7Schema.ts`。

```sql
-- user_version: 6 → 7

CREATE TABLE practice_sets (
  id TEXT PRIMARY KEY,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chapter_id TEXT,
  knowledge_point TEXT,
  requested_count INTEGER NOT NULL CHECK (requested_count IN (3, 5, 8)),
  actual_count INTEGER NOT NULL DEFAULT 0 CHECK (actual_count >= 0),
  status TEXT NOT NULL CHECK (
    status IN (
      'generating', 'ready', 'in_progress', 'completed', 'failed', 'abandoned'
    )
  ),
  -- 请求 N、实际展示 M 时的说明；M=requested 时可空
  count_note TEXT,
  fail_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_practice_sets_conversation
  ON practice_sets(conversation_id, updated_at DESC);

CREATE INDEX idx_practice_sets_document
  ON practice_sets(document_id, updated_at DESC);

CREATE TABLE practice_questions (
  id TEXT PRIMARY KEY,
  set_id TEXT NOT NULL REFERENCES practice_sets(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  stem TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('single', 'short')),
  -- 单选：JSON 字符串数组，长度须为 4；简答 NULL
  options_json TEXT,
  -- 单选正确下标 0..3；简答 NULL
  correct_index INTEGER,
  explanation TEXT,
  knowledge_point TEXT,
  chunk_id TEXT NOT NULL,
  document_id TEXT NOT NULL,
  page_start INTEGER,
  page_end INTEGER,
  file_name TEXT NOT NULL,
  chapter_title TEXT,
  check_status TEXT NOT NULL CHECK (check_status IN ('shown', 'discarded')),
  discard_reason TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_practice_questions_set
  ON practice_questions(set_id, sort_order);

CREATE TABLE practice_attempts (
  id TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES practice_questions(id) ON DELETE CASCADE,
  -- JSON：单选 {"selectedIndex":n}；简答 {"text":"…"}
  answer_payload TEXT NOT NULL,
  result TEXT NOT NULL CHECK (
    result IN ('correct', 'wrong', 'received_feedback')
  ),
  -- 简答：SelfExplainFeedback 形状 JSON；单选可空或存短说明
  feedback_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (question_id)
);

CREATE INDEX idx_practice_attempts_question
  ON practice_attempts(question_id);
```

#### 9.2.1 全库 / 多教材出题：选定单一 `document_id`

| 规则 | 说明 |
|------|------|
| 硬约束 | 一套 `practice_sets` **禁止**混多个 `document_id`；每道 `practice_questions.document_id` 必须等于所属 set 的 `document_id` |
| 对话 scope 已是单教材 | `documents` 仅 1 本，或 `chapters` 均属同一本 → 直接用该 `document_id`；`chapter_id` 可取 scope 首章（可空） |
| 全库或多教材 | 先按对话 scope 检索；在**本轮命中**中按 `document_id` 计频，取命中数最多者；并列取字典序最小的 `document_id`。再**过滤**命中，只保留该文档片段送模型 |
| 无命中 | 不出题；`status='failed'`，`fail_reason` 说明资料不足；**不**进入作答页 |
| V1.0 不强制用户先选范围 | 自动选主文档；UI 可用一句话说明「本次按《文件名》出题」 |

#### 9.2.2 状态与作答约定

| 约定 | 说明 |
|------|------|
| `generating` → `ready` / `failed` | 生成+基础检查结束后；`actual_count` = `check_status='shown'` 的题数 |
| `ready` → `in_progress` | 首次成功提交作答 |
| `in_progress` → `completed` | 所有 `shown` 题均有 `practice_attempts` |
| `abandoned` | 用户主动放弃；已作答保留 |
| 退出续作 | 从下一道无 attempt 的 `shown` 题继续（按 `sort_order`） |
| 基础检查丢弃 | 空题干、单选正确项数 ≠ 1、无本轮 `chunk_id`、单选 options≠4 → `discarded`，**不**计入 `actual_count`、**不**展示 |
| 请求 N / 实际 M | `count_note` 例：「请求 5 道，现有 2 道能对应到教材」；M=0 → `failed`，无空作答页 |
| 错题 → need_review | 单选 `wrong`，或简答反馈含可定位 `missing`/`confused` → `upsertNeedReview`（`source_type='quiz'`）；语义与 §9.4.2 一致 |

### 9.3 技能会话（`user_version=5`；费曼/西蒙）

西蒙知识点列表、费曼步骤等 **不**散落在无结构的 message 里作为唯一真相。列表与当前点以 `skill_session_items` 为准。

**阶段 2 范围：** 建表并写入 `feynman` / `simon`。  
**阶段 3 第三刀：** 创建/续写 `skill='review'` 会话（见 AI_DESIGN §5.3）；**不**破坏性改表、**不升** `user_version`。  
`messages.skill_session_id`：可指向会话；**不加 FK**（与 §9.1 注释一致；应用层保证引用有效；删除对话时会话行随 `conversation_id` CASCADE 删除，消息上的 id 可残留悬空但不影响展示）。

#### 9.3.1 回顾会话约定（无新列）

| 项 | 约定 |
|----|------|
| 会话 | `skill='review'`；`knowledge_point` / `document_id` / `chapter_id` 来自入口或 `need_review` 行 |
| `current_step` | `gather` → `replay` →（可选）`optional_quiz` → `completed`；资料不可用 → `source_gone`（可直接 `status='completed'`） |
| 最近回顾时间 | **不**给 `need_review` 加 `last_reviewed_at`。取该知识点最近一次 `skill='review' AND status='completed'` 的 `updated_at` |
| 完成 | `status='completed'`；**不**自动软删对应 `need_review` |
| 关联历史 | 应用层查询；可把卡壳/错题摘要写入本会话 `skill_session_items.payload_json`（可选），**禁止**伪造不存在的错题 |

目标：`PRAGMA user_version = 5`。迁移：`src/main/db/migrations/v5Schema.ts`。

```sql
-- user_version: 4 → 5

CREATE TABLE skill_sessions (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  skill TEXT NOT NULL CHECK (skill IN ('feynman', 'simon', 'review')),
  status TEXT NOT NULL CHECK (
    status IN ('active', 'completed', 'abandoned', 'switched')
  ),
  audience TEXT NOT NULL CHECK (
    audience IN ('student', 'self', 'exam', 'professional')
  ),
  document_id TEXT,
  chapter_id TEXT,
  knowledge_point TEXT,
  -- 实现级步骤；见 AI_DESIGN §5.1 / §5.2
  current_step TEXT NOT NULL,
  -- 本会话是否因「未指定方法」而采用人群默认（用于 UI 一句话说明）
  used_audience_default INTEGER NOT NULL DEFAULT 0
    CHECK (used_audience_default IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_skill_sessions_conversation
  ON skill_sessions(conversation_id, updated_at);

CREATE TABLE skill_session_items (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES skill_sessions(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('material', 'ai_organized')),
  item_status TEXT NOT NULL CHECK (
    item_status IN ('pending', 'active', 'recalled', 'skipped')
  ),
  payload_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_skill_session_items_session
  ON skill_session_items(session_id, sort_order);
```

| 约定 | 说明 |
|------|------|
| `current_step`（费曼） | `align` → `await_retell` → `feedback` → `await_simpler` → `completed`；任意步 `direct_answer` → `direct_done` |
| `current_step`（西蒙） | `listing` → `teaching` / `await_confirm` →（下一点）→ `completed`；`direct_answer` / 「一次讲完」→ `direct_done` |
| `skill_session_items` | **西蒙必用**（知识点列表）；费曼可用 0～N 条记卡壳（`payload_json` 含 note / citation 提示） |
| `source_type` | `material`=目录/已发布片段；`ai_organized`=模型多出的点，UI 标「AI 整理，不是教材目录」，**不能单独当教材讲解** |
| `used_audience_default` | 1 时助手首条须含「未指定方法故用默认」类说明（TC-MAIN-07） |
| 切换技能 | 旧会话 `status='switched'`；插入 system/assistant 说明「从这里改用某某技能」；旧消息与卡壳 item 保留 |
| 与 `need_review` 双写 | 费曼卡壳：**继续**写 `skill_session_items`（会话内备注，阶段 2 语义不变）；同时 upsert `need_review`（持久「需要再看」，见 §9.4）。职责分离，互不替代 |
| 无 `workspace_id` | — |

### 9.4 需要再看（`user_version=6`；阶段 3 第一刀）

持久化「需要再看」列表（FR-REC-002 自述侧写入；练习错题写入留给 FR-QUIZ 切片）。**不是**掌握评级；**不**含 `next_review_at`；UI **不**展示掌握百分比。

目标：`PRAGMA user_version = 6`。迁移：`src/main/db/migrations/v6Schema.ts`。

```sql
-- user_version: 5 → 6

CREATE TABLE need_review (
  id TEXT PRIMARY KEY,
  knowledge_point TEXT NOT NULL,
  document_id TEXT,
  chapter_id TEXT,
  conversation_id TEXT,
  -- 写入来源；本轮：self_explain | feynman；后续可扩展 quiz 等
  source_type TEXT NOT NULL CHECK (
    source_type IN ('self_explain', 'feynman', 'quiz', 'other')
  ),
  note TEXT,
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  last_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  -- 软删：remove 只写本字段；list 默认 removed_at IS NULL
  removed_at TEXT
);

CREATE INDEX idx_need_review_active_last
  ON need_review(last_at DESC)
  WHERE removed_at IS NULL;

CREATE INDEX idx_need_review_upsert_key
  ON need_review(knowledge_point, document_id, chapter_id);
```

#### 9.4.1 `messages.self_explain_feedback` JSON 语义

成功对照反馈时写入助手消息的 `self_explain_feedback`（TEXT JSON）。结构：

```json
{
  "covered":  [{ "text": "…", "citation_ids": ["…"] }],
  "missing":  [{ "text": "…", "citation_ids": ["…"] }],
  "confused": [{ "text": "…", "citation_ids": ["…"] }],
  "disclaimer": "这不是标准化测评，也不能说明你已经掌握",
  "short_input": false
}
```

| 约定 | 说明 |
|------|------|
| `disclaimer` | **固定文案**，不得由模型改写；UI 必须可见 |
| `citation_ids` | 必须 ⊆ **本轮检索命中**的 chunk/citation 关联 id；未知 id **丢弃**；某条分类因此空了就空着，**禁止**为凑齐三类而伪造条目或引用 |
| 检索空 | 助手 `result_type='insufficient'`；**不写**本 JSON（不评价对错） |
| 有有效对照 | 助手 `result_type='answered'` + 本 JSON + 合并后的合法 `citations` |
| `short_input` | 用户自述 `trim` 后长度 **少于 20 字**（阈值常量，**待验证**）时为 `true`；仍给反馈，并在正文/结构中声明依据不足 |
| 模型失败 | 保留 user 原文；助手 `failed`；**不写**本 JSON |

#### 9.4.2 upsert 键与写入规则

**`knowledge_point` 解析优先级**（独立 `self_explain` 与费曼共用；避免空 key）：

1. 会话/顶栏已有知识点（`skill_sessions.knowledge_point` 非空）  
2. 当前对话 scope 的章节标题（`chapters` scope 取章名；多章时取与检索命中相关的首个章名）  
3. 截断后的用户自述前 **N=40** 字（常量，待验证）  

三者皆空时用占位 `"（未命名知识点）"`，仍写入，保证可去重。

**Upsert 匹配键：** `(knowledge_point, document_id, chapter_id)`，其中 `document_id`/`chapter_id` 取对话 scope 或检索命中快照（可空；空与空视为同一键分量）。命中且 `removed_at IS NULL` → `hit_count++`、`last_at`/`note`/`source_type`/`conversation_id` 更新；若曾软删 → 清除 `removed_at` 并按新命中重置展示字段（`hit_count` 可累加或从 1，实现选累加）。

**写入时机：** 反馈 JSON 中存在至少一条可定位的 `missing`/`confused`（校验后 `text` 非空），或费曼卡壳补记时。仅 `covered`、或检索空、或失败 → **不**写 `need_review`。

**双写：** 费曼路径在写入 `need_review` 的同时，可继续向当前 `skill_session_items` 追加卡壳备注（阶段 2 语义不变）。`need_review` 为列表真相源；items 不替代 list/remove。

---

## 10. 删除与级联

| 操作 | 行为 |
|------|------|
| 移除资料 | 事务内删 FTS、文档行（CASCADE 章节、chunks、解析任务、`conversation_scopes`、**`practice_sets`**）+ 删 `{userData}/files/{document_id}/`。对话若已存在则 `citations.validity → document_deleted`（阶段 2+，`user_version≥3`）。scope 被删空时保持原 `scope_kind`，不改成全库 |
| 删除对话 | CASCADE 删 `conversation_scopes`；`user_version≥3` 时 CASCADE 删 `messages`（进而 `citations` / `web_references`）与 `skill_sessions`。`practice_sets.conversation_id` **ON DELETE SET NULL**（练习记录可留，与文档仍关联）。`need_review.conversation_id` **无 FK**，对话删除后可保留条目；不级联清空。若 id 等于 `last_conversation_id`，将该设置置空。不删除知识库 PDF |
| 需要再看 remove | 只写 `removed_at`；不删行、不改写历史 messages / 练习作答 |
| wipe all | 见下方 **§10.1**（阶段 4 第一刀定案） |
| FTS 残留 | 删除 chunks 后必须同步删 `chunks_fts`（应用层；因无触发器） |

**注意：** FTS5 虚表通常 **无 FK CASCADE**。删除路径必须显式维护 FTS。

没有「删除工作区」操作。

### 10.1 wipe all（FR-SET-003 / `settings:wipeAll`）

**选定策略：删库文件 + 删 `files/` + 重新 open/migrate**（不做「仅清空全表」的并行路径，避免 FTS/残留不一致）。

| 步骤 | 行为 |
|------|------|
| 1. 停任务 | 取消全部进行中的 learning 请求（abort）；取消/中止解析队列中的任务（不因忙碌拒绝 wipe） |
| 2. 关库 | `closeDatabase()`；忽略已关闭 |
| 3. 删文件 | 删除 `knowmate.sqlite`、`knowmate.sqlite-wal`、`knowmate.sqlite-shm`（若存在）；递归删除 `{userData}/files/` |
| 4. 重开 | `openDatabase()` → migrate；新库含种子 `default_audience=self`、`last_conversation_id` 空；无模型配置键 |
| 5. 成功条件 | 步骤 4 成功且可写；旧 chunk 不可召回；`hasKey=false` |

**失败残留约定：** 任一步失败 → IPC `E_DELETE_FAILED`，message 说明可能仍有残留、可再次删除。UI **不得**展示「已清空」。部分删除（例如库已删但 `files/` 未删净）允许重试：重试时对「已不存在」的路径视为成功继续。

**与 §12 损坏库：** 损坏导致无法 open 时，不得进入静默可写空库；引导用户 wipe 或人工删 userData。wipe 成功的唯一判据仍是「删后能 open+migrate」。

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
| 1.0 | 2026-11-30 | AI 说明：`web_references` + `sort_order`；目标 `user_version=4` |
| 1.1 | 2026-11-30 | 费曼/西蒙：§9.3 可执行 DDL；目标 `user_version=5`；`messages.skill_session_id` 仍无 FK |
| 1.2 | 2026-11-30 | 阶段 3 第一刀：§9.4 `need_review`（v6）；`self_explain_feedback` JSON/写入/upsert 键；与 skill items 双写 |
| 1.3 | 2026-11-30 | 阶段 3 第二刀：§9.2 练习三表可执行 DDL（v7）；全库选主文档规则；错题写 need_review quiz |
| 1.4 | 2026-12-02 | 阶段 3 第三刀：§9.3.1 回顾会话约定；不升 version；最近回顾时间用 review session.updated_at |
| 1.5 | 2026-12-02 | 阶段 4 第一刀：§10.1 wipe all 步骤与失败残留；与 §12 损坏库衔接 |
