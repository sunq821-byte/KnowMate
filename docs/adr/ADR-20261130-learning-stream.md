# ADR：学习流式协议选定方案 B

| 项目 | 内容 |
|------|------|
| 状态 | 已采纳 |
| 日期 | 2026-11-30 |
| 对应 | [IPC_API.md](../IPC_API.md) §8；PRD §10.4「停止生成不保留半截成功回答」 |

## 背景

阶段 2 学习生成需要流式展示。`IPC_API.md` 原要求在开工前于下列二选一写死：

- **(A)** `invoke` 返回最终结果，同时用 event 推送增量  
- **(B)** `invoke` 只确认受理；终态只出现在 event 结束帧  

## 决策

**采用方案 B。**

## 理由

1. 与已落地的 `parse:progress` 长任务模型一致：`invoke` 启动 / 取消，进度与终态走订阅事件，Preload 统一 `subscribe → unsubscribe`。  
2. 取消不与「悬挂的 invoke Promise」竞态：停止只发 `learning:cancel`，Main 中止 HTTP 后推送终态帧 `stopped`。  
3. 对齐 PRD：半截增量**只存在于未落库的 `delta` 事件**；助手消息只在终态帧落库（`answered` / `insufficient` / `stopped` / `failed`）。UI 收到 `stopped` / `failed` 时丢弃屏幕上的半截占位，不把半截写成成功回答。  
4. 方案 A 在长请求期间占用一次 `invoke` 会话，Renderer 卸载、热重载或重复点击停止时，Promise 与事件双通道容易出现「invoke 已成功但 UI 已按停止清理」的裂口。

## 后果

- 实现切片必须保证：订阅先于或与 `ask` 同时就绪；Main 对同一 `requestId` 可重放终态（或 `listMessages` 可查出终态），避免丢事件。  
- `ask` 的 `IpcResult` **不是**学习成败的权威来源；权威是终态事件 + DB 中的助手消息。  
