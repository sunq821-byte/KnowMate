# 知伴 PC（KnowMate）

对着自己的教材学习的 Windows 桌面应用：导入文本型 PDF，按章节获得有出处的讲解，并用费曼、西蒙、回顾等内置方法巩固理解——不必自己编写长提示词。

> 产品规则与验收以 [`docs/PRD.md`](docs/PRD.md) 为准（文档版本 1.5，已确认开发基线）。

## 当前状态

- 已有：产品需求、技术选型与实现向文档、electron-vite + React + TypeScript 脚手架。
- 开发按 [`docs/ROADMAP.md`](docs/ROADMAP.md) 分阶段推进，不要一次性做完。

## 技术栈（摘要）

Electron + electron-vite + TypeScript + React + Ant Design + SQLite（FTS5）+ 应用内 PDF 解析/检索 + 用户自备 OpenAI 兼容模型。

详见 [`docs/TECH_STACK.md`](docs/TECH_STACK.md)。

## 文档地图

| 文档 | 用途 |
|------|------|
| [docs/PRD.md](docs/PRD.md) | 产品需求与验收（真相源） |
| [docs/TECH_STACK.md](docs/TECH_STACK.md) | 技术选型 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 进程与模块架构 |
| [docs/DATABASE.md](docs/DATABASE.md) | SQLite / FTS schema |
| [docs/IPC_API.md](docs/IPC_API.md) | Main ↔ Renderer 契约 |
| [docs/AI_DESIGN.md](docs/AI_DESIGN.md) | 技能、Prompt、检索与 AI 安全 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 阶段任务 |
| [docs/TESTING.md](docs/TESTING.md) | 测试执行与夹具说明 |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Windows 打包、asarUnpack 与冒烟 |

AI Coding 约束见 [`.cursor/rules/`](.cursor/rules/)。

## 本地运行

前置：Node.js（建议 ≥ 20.19 或 ≥ 22.12）、pnpm、Windows。

```bash
pnpm install
pnpm dev
```

常用脚本：

| 命令 | 说明 |
|------|------|
| `pnpm dev` | 开发模式启动 Electron 空窗 |
| `pnpm typecheck` | TypeScript 检查（main/preload + renderer） |
| `pnpm build` | 类型检查后构建 |
| `pnpm rebuild:native` | 按 Electron ABI 重建 better-sqlite3 |
| `pnpm build:unpack` | 目录冒烟产物 `dist/win-unpacked/` |
| `pnpm build:win` | 构建 Windows NSIS 安装包（见 DEPLOYMENT） |

## 明确不做（V1.0）

非 Windows、账号云同步、OCR、提示词编辑器、向量库强制方案、整本 PDF 送模型、把未抓取网页标成「已核验」。
