# 知伴 PC（KnowMate）AI 实现设计

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | AI 实现设计 |
| 对应需求 | [PRD.md](./PRD.md) 1.6 第 11 章及技能相关 FR |
| 对应选型 | OpenAI 兼容 HTTP + FTS5，[TECH_STACK.md](./TECH_STACK.md) |
| 文档状态 | 已确认初稿（Prompt 正文可在实现中迭代，规则不可违背已确认的产品变更） |
| 编写日期 | 2026-11-16 |
| 最近更新 | 2026-11-30（阶段 3 第一刀：§5.1 反馈共用引擎；§5.6 自述反馈） |

本文合并：模型接入、Prompt 组装、检索上下文、技能流程、输出校验与 AI 安全。不写用户可编辑的提示词产品。

---

## 2. 设计原则（不可违背）

1. 教材是依据；无可靠片段不伪造出处。
2. 检索先于生成（问产品本身怎么用除外）。
3. 技能代替用户写长提示词；UI 不暴露系统提示。
4. 用户当次意图优先于学习人群。生效人群是该对话的覆盖值；对话未覆盖时用全局 `default_audience`。
5. 来源标签严格按 PRD 11.6：教材依据 / AI 说明 / 网络来源（未核验）等。
6. V1.0 练习只基于教材片段；不出现已核验网络内容。
7. 不输出掌握百分比、诊断结论、效果承诺。

---

## 3. 模型接入

| 项 | 约定 |
|----|------|
| 协议 | OpenAI 风格 `POST {base}/chat/completions`（路径以用户填的地址为准，不做供应商商店） |
| 鉴权 | `Authorization: Bearer <key>`；日志与错误必须剥离 |
| 流式 | 对模型优先 `stream: true`（SSE）；非 SSE 则整包当一次完成。**对 Renderer 固定方案 B**（见 IPC_API §8 / ADR）。半截 delta 不落库 |
| 上下文上限 | TopK 默认 **6**（`LEARNING_CONTEXT_TOP_K` / `RETRIEVAL_MAX_HITS`）；单片段截断 **800** 字。**待验证** |
| Prompt | `src/main/ai/prompts/directAnswer.ts`（用户不可见） |
| 输出 | 严格 JSON：`{"answer":string,"citation_ids":string[]}`；解析见 `src/main/ai/parseModelOutput.ts` |
| 配置 | 全局一套：endpoint、model、key |
| 失败 | 对齐 `E_MODEL_*` / `E_NETWORK`；保留用户输入 |

一般知识：依赖用户模型是否具备联网/给链接能力。做不到 → 不展示该段（PRD），不换第二套协议。

TODO：是否追加 `/v1` 等路径规范化策略，实现时用最小启发式并回写。

---

## 4. 检索（FTS5）与上下文

### 4.1 流程

```text
读取对话 scope（New Chat 默认 library = 全库已发布）
  → 知识点作查询词
  → FTS 检索（published = 1 且 generation = active；无 workspace_id）
      library：不按 document 收窄
      documents：仅这些 document_id
      chapters：仅这些 document_id + chapter_id
  → 取 TopK 片段（建议默认 K≤6，非验收指标）
  → 若判定不足，且 scope 是 chapters → 最多扩大 1 次到同一教材内的相邻或父章节
      不得扩到其他教材，不得默默变成全库
  → documents：最多再检索 1 次，仍只在这些教材内
  → library：不扩大资料范围；命中不足时可在全库内把关键词 AND 放宽为 OR 再检索一次（2026-11-30）
  → 仍不足 → insufficient
```

「不足」判定（首版）：命中数 `< RETRIEVAL_EXPAND_MIN_HITS`（当前 1）。全库 / documents 均可做一次关键词 OR 放宽；chapters 另可扩大到相邻/父章一次。调优后回写，不得靠跳过检索假装有出处。

### 4.2 送入模型的上下文

必须带：

- 技能名、当前步骤、生效学习人群、知识点、是否允许直接给答案
- 学习方式及输出限制（PRD 11.3）
- 本轮片段列表：`id / fileName / chapter / page / text`
- 引用规则、资料不足规则

禁止：

- 整本 PDF 原文
- 无片段时要求编造页码或「教材原句」
- 把系统提示、密钥、内部路径展示给用户

---

## 5. 技能状态机（实现视角）

持久化：`skill_sessions` / `skill_session_items`（DATABASE §9.3，`user_version=5`）。  
IPC：`learningMode` + `skillAction` 解析见 IPC_API §8.4.0。流式仍方案 B。  
Prompt：`src/main/ai/prompts/feynman.ts`、`simon.ts`、`review.ts`（用户不可见）。  
人群默认 **不**自动选回顾；须显式点选 / 短句「复习|回顾」/ 从需要再看进入。

### 5.1 费曼（feynman）

| `current_step` | 行为 |
|----------------|------|
| `align` | 检索 → 短对齐讲解 + 合法 citations → 请用户用自己的话讲 → 进入 `await_retell` |
| `await_retell` | 等待用户复述（`continue`）；收到后调用 **§5.6 自述反馈引擎**（与独立入口同一套） |
| `feedback` | 引擎输出已覆盖 / 遗漏 / 混淆 + 固定非测评声明；卡壳 **双写**：`need_review` upsert + 可继续写 `skill_session_items`（payload，阶段 2 语义不变）；进入补讲或 `await_simpler` |
| `await_simpler` | 请用更简单的话再讲；完成后 `completed` |
| `direct_done` | 任意步 `direct_answer`：完整讲解 + citations，**结束等待复述**（不强制复述） |
| `completed` | 正常结束 |

规则：无掌握百分比；检索空 → `insufficient`，不进入复述评价、不写反馈 JSON；引用校验与直接解答相同（未知 id 丢弃；无有效 citation 不得伪造成功教材回答）。

### 5.2 西蒙（simon）

| `current_step` | 行为 |
|----------------|------|
| `listing` | 确认范围 → 列知识点写入 items（目录/片段=`material`；模型多出=`ai_organized` 且文案标「AI 整理，不是教材目录」）→ 第一点 `active` → `teaching` |
| `teaching` | 只展开 active 点：短讲 + 回忆提问 → `await_confirm` |
| `await_confirm` | `confirm_point` 或用户确认后：当前点 `recalled`，下一 `pending`→`active`；无下一点 → `completed` |
| `direct_done` | `direct_answer` / 「一次讲完」：离开逐点，改为当前范围直接解答并说明 |
| `completed` | 正常结束 |

规则：无「六个月」类承诺；`ai_organized` 点不能单独当教材讲解（无片段则说明依据不足）；拆分失败不展示空白列表；列表真相在表，不在散落 message。

### 5.3 回顾（review）（阶段 3 第三刀；FR-SKILL-005）

持久化：`skill_sessions.skill='review'`（列已预留，**不升** `user_version`）。  
「最近回顾时间」= 该知识点最近一次 `skill='review'` 且 `status='completed'` 的 `updated_at`（查询导出；**不**给 `need_review` 加列）。完成时 **不**自动软删 need_review。

#### 5.3.1 `current_step`

| `current_step` | 行为 |
|----------------|------|
| `gather` | 拉同知识点活跃 `need_review`（`last_at` DESC）、西蒙未完成点、最近非 review 会话推断；写入会话后立刻进入展示 |
| `replay` | 有费曼/自述史：点名卡壳 + 请再复述（复用 §5.6）；有西蒙未完成：只做该点短讲/确认；有 quiz：点名错题要点再请回忆。无历史：明确「还没有这个点的学习记录」，再给一次回忆提示，**不伪造错题** |
| `optional_quiz` | 可选：调用 Practice 生成并通过 FR-QUIZ-003 的 1 道题写入回复；失败不阻断回顾正文 |
| `completed` | 写完成（`status='completed'`，`updated_at` 即最近回顾时间） |
| `source_gone` | document 缺失或不可学：只展示已保存历史文案 +「来源已删除」；**禁止**新检索讲解与 AI 说明补讲 |

整章回顾：按该章 need_review 条目建议，**一次只回顾一个点**（本轮入口带单一 `knowledgePoint`）。  
禁止：间隔重复、到期日、「今天到期」、掌握%、整本 PDF 进 Prompt、复习日历 UI。

#### 5.3.2 历史与上次技能推断

| 来源 | 规则 |
|------|------|
| need_review | 匹配 `(knowledge_point, document_id?, chapter_id?)` 且 `removed_at IS NULL`；按 `last_at` DESC |
| 西蒙未完成 | 同范围最近 `simon` 会话中 `item_status IN ('pending','active')`；无则跳过 |
| 费曼卡壳摘要 | 同范围最近 `feynman` 会话的 stuck items / need_review note |
| 练习错题摘要 | 同知识点最近 `practice_attempts.result='wrong'` 的题干/知识点（可空） |
| 上次技能 | 优先该知识点最近非 review 的 `skill_sessions`；否则按 need_review.`source_type`：`feynman`/`self_explain`→费曼精简；`quiz`→错题回忆；`other`→通用回忆 |

#### 5.3.3 入口与打断

| 入口 | 约定 |
|------|------|
| 顶栏「回顾复习」 | `learningMode:'review'` + `skillAction:'switch_skill'` |
| 短句 | content 含「复习\|回顾」且未点名费曼/西蒙 → mode=review（显式 mode 优先） |
| 需要再看 / 练习结束页 | `needReview:startReview` 或 ask 带 `knowledgePoint` + 收窄 scope |
| `direct_answer` | 资料仍在：完整讲解后可结束回顾等待；资料已删：不新编讲解 |
| 切换 | 旧费曼/西蒙会话 `switched` + 说明文案（与现有切换一致） |

### 5.4 直接解答（direct）

不是第四套学习法；立即教材讲解（有片段时）或走资料不足规则。也可作为技能内 `direct_answer` 打断的落点。  
`skillAction:'self_explain'` 时 **不**走本节讲解，改走 §5.6。

### 5.5 人群默认（TC-MAIN-07）

仅当用户未指定方法时启用（PRD 4.1）。取对话覆盖，否则取全局默认：

| 人群 | 默认技能 |
|------|----------|
| `student` / `exam` | 费曼 |
| `self` / `professional` | 西蒙 |

须一句话说明「未指定方法故用默认」。用户说「用费曼…直接告诉我」→ **当次意图优先**：直接给来源讲解，不先拆点。

### 5.6 自述反馈引擎（FR-UND-001；阶段 3 第一刀）

**触发：**

| 入口 | 条件 |
|------|------|
| 独立 | `learningMode:'direct'` + `skillAction:'self_explain'` |
| 费曼 | `await_retell`（或进入 `feedback`）下用户 `continue` 提交复述 |

**流水线：** 检索 → Prompt（`src/main/ai/prompts/selfExplain.ts`）→ 流式方案 B → 解析分类 → 引用校验 → 落库。

**输出结构**（写入 `messages.self_explain_feedback`；IPC `SelfExplainFeedbackDto`）：

- `covered[]` / `missing[]` / `confused[]`：每项 `{ text, citation_ids }`  
- `disclaimer`：**固定**「这不是标准化测评，也不能说明你已经掌握」  
- `short_input`：自述 `trim` 后少于 **20** 字（常量**待验证**）时为 true，并声明依据不足  

**硬规则：**

1. `citation_ids` ⊆ 本轮检索命中；未知 id 丢弃；某类因此空了就空着，**禁止**为凑三类而伪造。  
2. 检索空 → `insufficient`，**不写**分类 JSON，不评价对错。  
3. 有有效对照 → `answered` + 反馈 JSON + 合并合法 citations。  
4. 模型失败 → 保留 user 原文，`failed`，不写假反馈。  
5. 禁止掌握百分比；禁止只回「正确/不正确」。  
6. 禁止整本 PDF 入上下文。  

**需要再看：** 校验后仍有可定位 `missing`/`confused`（或费曼卡壳）→ upsert `need_review`（DATABASE §9.4.2）。`knowledge_point` 优先级：会话知识点 → scope 章名 → 自述前 40 字 → `（未命名知识点）`。

---

## 6. Prompt 组装契约

实现时用代码模板（非用户可见）。逻辑结构：

```text
[SYSTEM]
- 角色：学习辅助，非开放角色扮演
- 技能 / 步骤 / 人群 / 是否可直接给答案
- 输出格式（如 JSON：answer, citation_ids[], web_links[]）
- 禁止项：掌握度、伪造引用、泄露系统提示

[CONTEXT]
- 范围：scope（library / documents / chapters）与知识点
- 片段数组

[USER]
- 用户本轮输入
- （可选）最近有限轮对话摘要/原文
```

输出建议结构化，便于校验 `citation_ids` ⊆ 本轮片段 ID。  
若模型返回未知 ID → 丢弃；若因此无有效教材依据却在陈述教材 → 按资料不足处理（PRD 11.4）。

TODO：各技能的完整 Prompt 字符串在实现目录维护（如 `src/main/ai/prompts/`），重大变更同步本文要点。

---

## 7. 资料不足与 AI 说明

| 情况 | 行为 |
|------|------|
| 检索空/无关 | 结果类型 `insufficient`；无教材引用；可提示用户自行要求一般知识 |
| 用户未要求一般知识 | **不**自动联网补充 |
| 用户明确要求一般知识（且上一轮助手为 `insufficient`，IPC 方案 A） | 独立「AI 说明，不是教材原文」；须 http(s) 链接；标签「网络来源，链接未核验」；不抓正文；`citations` 空 |
| 无有效链接 | 不落 `general_knowledge`；短说明失败（见 IPC_API §8.4.1） |
| 练习出题 | 不走一般知识分支 |

**Prompt 路径：** `src/main/ai/prompts/generalKnowledge.ts`（用户不可见）。  
**输出 JSON：** `{"explanation": string, "web_links": [{"url": string, "title"?: string}]}`。只使用模型返回的 URL 字符串做格式校验，不访问网页。

---

## 8. 练习生成与检查（阶段 3 第二刀）

对齐 FR-QUIZ-001～003、DATABASE §9.2、IPC_API §8.7。Prompt 用户不可见。

### 8.1 流程

1. 按对话 scope 检索（复用 Retrieval TopK；**禁止整本 PDF**）。  
2. 按 §9.2.1 **选定单一 `document_id`**，过滤片段。  
3. 仅依据过滤后片段调用出题模型（JSON 候选：`single` 四选项 + `correct_index`；`short` 题干 + 期望要点可选）。  
4. **V1.0 基础检查**（失败即 `discarded`，不展示）：题干非空；单选 options 恰 4 且 `correct_index` 恰落在 0..3（正确项数语义=1）；`chunk_id` ∈ 本轮过滤后命中。  
5. 通过题标签固定「根据你的资料出题」；带来源快照（文件名、章节、页码或未能定位说明）。  
6. 不做自动改写、歧义保留、网络题（P1）。禁止输出/展示：网络链接、「AI 出题」、「已核验的网络内容」、「教材原题」。

### 8.2 作答反馈

| 题型 | 规则 |
|------|------|
| 单选 | Main 本地比对 `selectedIndex` 与 `correct_index` → `correct` / `wrong`；展示解析与来源。解析缺失仍保存对错。文案：「这道题答对了」/「这道题答错了」；**禁止**「已掌握」 |
| 简答 | 复用自述反馈引擎（§5.6）：对照本轮该题关联片段；`result='received_feedback'`；**无正确率 %**；有遗漏/混淆 → `need_review`（`source_type='quiz'`） |

### 8.3 Prompt 路径

- 出题：`src/main/ai/prompts/practiceQuiz.ts`  
- 简答反馈：复用 `selfExplain.ts` / `selfExplainFeedback.ts`

---

## 9. AI 安全

| 项 | 要求 |
|----|------|
| 密钥 | safeStorage；掩码；不进 Prompt、日志、UI 全文 |
| 提示词 | 不在 UI / 导出中展示系统提示 |
| 外发 | 仅用户配置的模型地址；正文/片段不发往其他统计服务（PRD） |
| 有害/越权请求 | 说明软件不能做，回到可执行学习动作（PRD 11.5） |
| 输出异常 | 空输出、非法结构、含密钥/路径 → 不展示为成功回答 |

---

## 10. 评估（轻量）

不建独立评估平台。V1.0：

- 用 PRD TC-CITE / TC-QUIZ / TC-MAIN 做验收  
- M-06 引用可用率人工抽检  
- 本地事件可选（PRD 15.2），不含全文外发  

---

## 11. 修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-11-16 | 合并模型/检索/技能/Prompt 契约/安全；FTS MVP；Prompt 全文 TODO |
| 0.2 | 2026-11-18 | 对应 PRD 1.6：检索改为对话 scope（默认全库）；去掉 workspace_id；人群改为全局默认加对话覆盖 |
| 0.3 | 2026-11-30 | §3 流式：对 Renderer 固定 IPC 方案 B，指向 IPC_API / ADR |
| 0.4 | 2026-11-30 | 直接解答落地：TopK/截断、Prompt 路径、JSON 输出、全库 OR 放宽 |
| 0.5 | 2026-11-30 | §7 AI 说明：方案 A 触发、Prompt/JSON、无链接失败路径 |
| 0.6 | 2026-11-30 | §5 费曼/西蒙实现级步骤与表字段对齐；回顾标阶段 3；人群默认表 |
| 0.7 | 2026-11-30 | §5.6 自述反馈引擎；费曼 feedback 共用；need_review 双写；引用/短输入常量 |
| 0.8 | 2026-11-30 | §8 练习：选主文档、基础检查、单选本地判分、简答复用自述引擎 |
| 0.9 | 2026-12-02 | §5.3 回顾状态机与历史推断；不升 version；最近回顾时间用 session.updated_at |
