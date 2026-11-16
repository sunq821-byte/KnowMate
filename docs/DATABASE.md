# 知伴 PC（KnowMate）数据库设计

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | 数据库设计 |
| 对应需求 | [PRD.md](./PRD.md) 第 12 章 |
| 对应选型 | SQLite + FTS5，[TECH_STACK.md](./TECH_STACK.md) 0.3 |
| 文档状态 | 已确认初稿（P0：可执行约定 + 阶段 1 最小 Schema） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-11-16 |

PRD 定义产品对象；本文定义物理约定。字段可微调，但不得破坏：工作区隔离、未发布不可检索、删除一致性、reparse 旧索引保留至新发布成功。

**仓库现状：** 无迁移脚本、无 DB 文件。下文为设计约定。

---

## 2. 存储布局

| 项 | 约定 |
|----|------|
| 引擎 | SQLite 单文件 |
| DB 路径 | `{app.getPath('userData')}/knowmate.sqlite`（设计约定；实现后若改名回写） |
| PDF 目录 | `{userData}/files/{workspace_id}/{document_id}/` |
| 密钥 | safeStorage 密文进 `app_settings`；**禁止**明文 API Key |
| 访问 | **仅 Main**；`PRAGMA foreign_keys = ON` 每个连接必须执行 |

### 2.1 ID 与时间（阶段 1 起统一）

| 项 | 格式 |
|----|------|
| ID | TEXT，**UUID v4**（小写带连字符） |
| 时间 | TEXT，**ISO-8601 UTC**（例：`2026-11-16T07:00:00.000Z`） |

---

## 3. 设计原则

1. 检索 SQL 必须带 `workspace_id`（或等价强制隔离条件）。
2. 仅 **`published = 1` 且 `index_generation = documents.active_generation`** 的片段可进入可检索 FTS / 召回。
3. Citation 等使用快照；资料删除后历史可读、validity 失效。
4. 删除工作区 = 删文件 + 相关行 + FTS；禁止列表与检索不一致。
5. V1.0 不做间隔复习；禁止 UI 使用 `next_review_at`。

---

## 4. 人群枚举映射

| 存储值（DB） | PRD 名称 |
|--------------|----------|
| `student` | 在校学生 |
| `self` | 自学者 |
| `exam` | 应试备考 |
| `professional` | 在职学习者 |

应用层双向映射；UI 展示中文，库内仅存英文枚举。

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
   - 更新 document.status。
5. 任务失败/取消/中断：不改 `active_generation`；删除或保留未发布新代数据均可，但**不得**让未发布新代进入召回；旧代 FTS 保持可查。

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
**自检（测试）：** 随机抽查 `published=1 AND generation=active` 的 chunk_id 集合与 FTS 中该 workspace 的 chunk_id 集合一致。

### 6.1 中文 tokenizer

`chunks_fts` 的 `tokenize=` **待决策**（TECH_STACK §7）。  
下列 DDL 中 **不写死 unicode61**。实现前必须完成决策或「验证任务 + 临时策略」书面记录。示意对比用的 unicode61 **不得**当作最终方案。

---

## 7. 事务边界（最低要求）

| 操作 | 事务 |
|------|------|
| 发布新 generation + 切 active + 更新 FTS + 删旧代 | **单一事务** |
| 删除 document / workspace | 单一事务 + 之后删文件；文件失败须可重试且不留可检索孤儿 |
| 单条学习消息 + citations | 单一事务 |
| 普通列表读取 | 可不显式事务 |

---

## 8. 阶段 1 最小可执行 Schema

阶段 1 只建「资料可学习」所需表。对话/练习/技能会话表见 §9，**阶段 1 可不建**。

```sql
-- 每个连接：
PRAGMA foreign_keys = ON;

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  audience TEXT NOT NULL CHECK (audience IN ('student','self','exam','professional')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_opened_at TEXT
);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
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

CREATE UNIQUE INDEX ux_documents_workspace_hash
  ON documents(workspace_id, content_hash)
  WHERE content_hash IS NOT NULL;

CREATE INDEX ix_documents_workspace ON documents(workspace_id);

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
  workspace_id TEXT NOT NULL,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chapter_id TEXT,
  index_generation INTEGER NOT NULL,
  page_start INTEGER,
  page_end INTEGER,
  text TEXT NOT NULL,
  published INTEGER NOT NULL CHECK (published IN (0,1)),
  created_at TEXT NOT NULL
);

CREATE INDEX ix_chunks_recall ON chunks(workspace_id, document_id, index_generation, published);

-- FTS：tokenize 待决策后填写，禁止未决策时照抄 unicode61 定案
-- CREATE VIRTUAL TABLE chunks_fts USING fts5(
--   chunk_id UNINDEXED,
--   workspace_id UNINDEXED,
--   document_id UNINDEXED,
--   chapter_id UNINDEXED,
--   index_generation UNINDEXED,
--   text
--   -- , tokenize = '…待决策…'
-- );
```

`user_version`：阶段 1 首次建库设为 `1`。破坏性变更走迁移脚本目录（脚手架后：`src/main/db/migrations/`，TODO 回写）。

---

## 9. 后续阶段表（设计约定，非阶段 1 必建）

### 9.1 conversations / messages / citations / web_references

保持此前逻辑字段；`messages` 增加可选 JSON `self_explain_feedback`（已覆盖/遗漏/混淆），阶段 2～3 再建。

### 9.2 practice_sets（可执行 scope）

禁止含糊的「scope 字段」。使用显式列：

| 列 | 说明 |
|----|------|
| workspace_id | 必填 |
| document_id | 必填 |
| chapter_id | 可空 |
| knowledge_point | 可空 TEXT |
| requested_count / actual_count / status / created_at | 同前 |

questions / attempts / mistakes / learning_records 阶段 3 再建。

### 9.3 技能会话（与 AI_DESIGN 对齐）

西蒙知识点列表、费曼步骤等 **不**散落在无结构的 message 里作为唯一真相。

| 表 | 用途 |
|----|------|
| `skill_sessions` | id, workspace_id, conversation_id?, skill (`feynman`/`simon`/`review`), status, audience, document_id, chapter_id, knowledge_point, created_at, updated_at |
| `skill_session_items` | id, session_id, sort_order, title, source_type (`material`/`ai_organized`), item_status (`pending`/`active`/`recalled`/`skipped`), payload_json |

**阶段 1 不建。** 阶段 2 实现西蒙/费曼前必须建或提供等价 JSON 列方案（若用 JSON，须在本文改写为单一方案并更新 AI_DESIGN 指针）。  
**当前默认设计：** 上表结构（显式表，便于回顾与测试）。

### 9.4 app_settings

```text
key TEXT PRIMARY KEY
value TEXT NOT NULL
```

键至少预留：`model_endpoint`, `model_name`, `key_ciphertext`, `data_disclosure_accepted`, `last_workspace_id`。  
阶段 1 可用 `last_workspace_id`；模型相关可在阶段 2 前置实现时启用。

---

## 10. 删除与级联

| 操作 | 行为 |
|------|------|
| 删除工作区 | FK CASCADE + 删该 workspace 文件目录 + 确保 FTS 无残留（CASCADE 删 chunks 时应用层或显式清 FTS） |
| 移除资料 | 删文件与 generations；对话若已存在则 citations → `document_deleted`（阶段 2+） |
| wipe all | 删 DB 文件或清空全表 + 文件目录 + 密钥 |
| FTS 残留 | 删除 chunks 后必须同步删 `chunks_fts`（应用层；因无触发器） |

**注意：** FTS5 虚表通常 **无 FK CASCADE**。删除路径必须显式维护 FTS。

---

## 11. 检索约束

1. 只召回 `published=1 AND index_generation = documents.active_generation`。
2. WHERE 含 `workspace_id`；默认限制 document/chapter。
3. 扩大范围最多一次且须可说明。
4. 禁止整本文本送模型。

---

## 12. 损坏与恢复（MVP 最低）

不实现复杂修复工具。若 DB 打开失败：提示用户可「删除全部本地数据」或人工删除 userData 下库文件；**不得**在损坏状态下假装空工作区且静默可写。

---

## 13. 修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-11-16 | 逻辑 schema 初稿 |
| 0.2 | 2026-11-16 | P0：foreign_keys、事务、FTS 应用层同步、index_generation reparse、阶段 1 DDL、practice scope、技能表、人群映射、禁止 unicode61 定案 |
