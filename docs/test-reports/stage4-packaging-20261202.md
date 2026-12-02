# 阶段 4 第二刀：打包落地（electron-builder + DEPLOYMENT）

| 项 | 内容 |
|----|------|
| 日期 | 2026-12-02 |
| 范围 | 选定 electron-builder；asarUnpack；产物排除；Windows unpack + NSIS 冒烟 |
| 不做 | 置顶、mac/linux 实机、真自动更新发布、§16.1 全文勾选、QUIZ-09～12 |
| 文档 | [DEPLOYMENT.md](../DEPLOYMENT.md)、[TECH_STACK.md](../TECH_STACK.md) §4.4 |

## 1. 命令与产物

| 步骤 | 命令 / 结果 |
|------|-------------|
| ABI | `pnpm rebuild:native` → better-sqlite3 for Electron **44.11.3** x64 OK；`npmRebuild: false` 打包时跳过 rebuild |
| 目录冒烟 | `pnpm build:unpack` → `dist/win-unpacked/KnowMate.exe` |
| 安装包 | `pnpm exec electron-builder --win` → `dist/knowmate-0.1.0-setup.exe`（约 153 MB，**未代码签名**） |
| electron-builder | 26.18.0（与 lock / TECH_STACK 附录一致） |

## 2. 配置抽查

| 项 | 结果 |
|----|------|
| asarUnpack | `app.asar.unpacked/node_modules/better-sqlite3/` 存在；含 `prebuilds/win32-x64.node`（本版依赖 prebuilds，无单独 `build/Release/*.node`） |
| `**/*.node` | unpacked 内可见 better-sqlite3 与 `@napi-rs/canvas` 的 `.node` |
| 排除 | `win-unpacked` 根下无 `fixtures/`、`scripts/`、`docs/`、`.cursor/`；asar `listPackage` 对上述路径 **hits=0** |
| 安全基线 | 未改 `contextIsolation` / `nodeIntegration`；未为 native 关隔离 |

## 3. 打包冒烟

临时 userData：`%TEMP%\km-pack-smoke-*` / `km-pack-ui-*`。

| # | 项 | 结果 |
|---|----|------|
| 1 | 启动 | `KnowMate.exe` 进程标题「知伴 KnowMate」；stdout：`[KnowMate] userData= …` |
| 2 | SQLite | 创建 `knowmate.sqlite`（约 236 KB）；stderr **空**（无 `.node` / ABI 错误） |
| 3 | 门禁忽略 | 打包进程带 `--stage1-gate` 仍写上述 userData；**未**新建 `km-stage1-gate-*`；未打印「门禁使用临时 userData」 |
| 4 | 设置 / wipe UI | 打包 renderer 含「设置」「模型服务」、`wipeAll` 文案与调用；主屏被其它全屏窗遮挡，**设置页点开记 MANUAL 目视** |
| 5 | 导入 PDF | 可选；本刀未强制导入（空库 + DB 已通） |
| 6 | NSIS | `knowmate-0.1.0-setup.exe` 已产出；本机未跑完整安装向导（unpack 已覆盖运行时）→ 安装向导记 **MANUAL** 若需 SmartScreen 实装 |

## 4. 开发态回归（yml 变更后）

| 命令 | 结论 |
|------|------|
| `pnpm check:wipe` | ALL PASS |
| `pnpm check:stage3` | ALL PASS |
| `pnpm gate:stage1` | 自动 15/15 PASS |

## 5. 已知限制

- 仅 Windows x64 验收；mac/linux 配置保留未实机。
- `publish.url` 仍为 example → **自动更新未启用**。
- 无代码签名；SmartScreen 可能告警。
- §16.1 全文签核另开第三刀。

## 6. 结论

**打包落地通过：** asarUnpack 生效、产物排除合格、unpack 可建库、门禁参数打包后无效、开发态三门禁未回退。  
下一刀建议：PRD §16.1 完成定义手工签核（仍不做置顶）。
