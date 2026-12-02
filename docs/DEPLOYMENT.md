# 知伴 PC（KnowMate）打包与部署

## 1. 文档信息

| 项目 | 内容 |
|------|------|
| 文档名称 | 打包与部署说明 |
| 对应产品 | 知伴 PC（KnowMate）V1.0 |
| 文档状态 | **已落地**（阶段 4 第二刀，2026-12-02） |
| 范围 | Windows x64 开发机打包、asarUnpack、产物排除与冒烟验收 |
| 相关 | [TECH_STACK.md](./TECH_STACK.md) §4、[ARCHITECTURE.md](./ARCHITECTURE.md) §4、`electron-builder.yml` |

产品行为以 PRD 为准；本文只说明如何打出可运行的 Windows 产物，以及打包后须核对的安全/原生模块约束。

---

## 2. 环境

| 项 | 要求 |
|----|------|
| 目标 OS | **Windows x64**（V1.0 仅此；mac/linux 配置可留，不作为验收） |
| 包管理 | **pnpm**（与 TECH_STACK 一致） |
| Node | 与仓库开发约定一致即可；**原生模块不得只按系统 Node 重建** |
| 构建工具链 | Windows 上须有可用的 VS Build Tools（`better-sqlite3` 编译需要） |
| Electron ABI | 打包前执行 `pnpm rebuild:native`（内部为 `electron-builder install-app-deps`） |

安装依赖后请确认：

```powershell
pnpm install
pnpm rebuild:native
```

禁止用「仅针对系统 Node 的 `pnpm rebuild better-sqlite3`」代替上述步骤；否则 Main 启动会出现 `NODE_MODULE_VERSION` mismatch。

---

## 3. 打包命令与产物

| 命令 | 作用 | 典型产物路径 |
|------|------|----------------|
| `pnpm build:unpack` | `typecheck` + `electron-vite build` + `electron-builder --dir`；**目录冒烟**（不解包安装程序） | `dist/win-unpacked/KnowMate.exe` |
| `pnpm build:win` | 同上构建后打 **NSIS** 安装包 | `dist/knowmate-<version>-setup.exe`（见 yml `artifactName`） |

说明：

- `build` 脚本含 `typecheck`，失败则不会进入 electron-builder。
- `directories.output` 未改时默认输出到仓库根下 **`dist/`**。
- 代码签名 / 公证：**未配置**；本机未装证书时仍应能产出 unpack / 未签名安装包。

---

## 4. 原生模块与 asarUnpack

### 4.1 必须解开

`better-sqlite3` 含 `.node` 原生绑定，**不能**留在 asar 内加载。`electron-builder.yml` 已启用：

```yaml
asarUnpack:
  - 'resources/**'
  - '**/better-sqlite3/**'
  - '**/*.node'
```

打包后期望在 `dist/win-unpacked/resources/app.asar.unpacked/` 下能看到 `better-sqlite3`（及 `.node`）。若 Main 报无法加载 `.node`：先查 unpack glob、再查 electron-vite external（`better-sqlite3` 须 external，禁止打进 bundle），**禁止**为加载 native 而关闭 `contextIsolation`。

### 4.2 `npmRebuild: false` 与 ABI

yml 中 **`npmRebuild: false`**：打包阶段 **不会**再跑一遍原生重建，依赖开发机此前已执行：

- `postinstall` → `electron-builder install-app-deps`，或  
- 显式 `pnpm rebuild:native`

因此流程是：**install / rebuild:native（Electron ABI）→ build:unpack / build:win**。不要在未重建的情况下指望打包工具自动修 ABI。

---

## 5. 安全（打包不得改弱）

| 项 | 约定 |
|----|------|
| `contextIsolation` | 保持 **`true`** |
| `nodeIntegration` | 保持 **`false`** |
| `sandbox` | 当前为 `false`（原因见 TECH_STACK §10.1）；打包不改变该结论 |
| 门禁 / check 开关 | `resolveGateMode` 在 **`app.isPackaged`** 时直接返回 `null`；打包进程带 `--stage1-gate` / `--*-check` **无效**，不切临时 userData |
| 密钥 | 仍仅 Main + safeStorage；安装包与 asar **不得**含明文测试密钥或 `.env` |

---

## 6. 产物排除

安装包 / `win-unpacked` **不得**带入：

| 排除 | 原因 |
|------|------|
| `fixtures/**` | 测试夹具，非产品资源 |
| `scripts/**` | 门禁/探针脚本 |
| `docs/**`、`.cursor/**` | 工程文档与规则 |
| `src/**`、各类 tsconfig / eslint / lock 等 | 已由 yml `files` 排除；运行时代码在 `out/` |
| `.env*` | 防密钥泄漏 |
| userData / `knowmate.sqlite` / 用户 PDF | **运行期**写入 `%APPDATA%`（或等价 userData），**不进安装包** |

抽查：`dist/win-unpacked` 下不应出现仓库级 `fixtures/`、`scripts/`、`docs/` 目录。

---

## 7. 验收清单（冒烟）

在 `pnpm rebuild:native` 之后执行 `pnpm build:unpack`（或 `build:win` 再安装），然后：

| # | 项 | 期望 |
|---|----|------|
| 1 | 启动 `KnowMate.exe` | 主窗正常；无白屏崩溃 |
| 2 | SQLite | userData 下可创建/打开 `knowmate.sqlite`；控制台无 `.node` / ABI 加载失败 |
| 3 | 知识库 | 空库可列出；可选：导入自备 PDF（勿依赖包内 fixtures） |
| 4 | 设置 | 设置页可开；wipe 入口可见（不强制本刀执行 wipe） |
| 5 | 密钥 | UI / 日志无完整 API Key、无系统提示全文 |
| 6 | 门禁忽略 | 对打包进程传入 `--stage1-gate` 仍走正常 userData，不切 gate 临时目录 |
| 7 | 排除抽查 | 包内无 `fixtures/`、`scripts/` |

开发态回归（未打包）：`pnpm check:wipe` / `check:stage3` / `gate:stage1` 不应因本刀 yml 变更而损坏。

---

## 8. 已知限制

| 项 | 说明 |
|----|------|
| 平台 | **仅 Windows x64 为 V1.0 验收目标**；mac/linux target 为模板残留，未做实机签核 |
| 自动更新 | `publish.url` 仍为 `https://example.com/auto-updates` 示例 → **未启用真发布** |
| 代码签名 | 未配置证书时产物可能触发 SmartScreen；属环境限制，记入手工项即可 |
| §16.1 全文 | 完成定义手工签核可另开阶段 4 第三刀；本刀不勾满 |
| 置顶 / QUIZ-09～12 | 不在本刀范围 |

---

## 9. 修订记录

| 版本 | 日期 | 说明 |
|------|------|------|
| 0.1 | 2026-12-02 | 阶段 4 第二刀：选定 electron-builder；asarUnpack；Windows 冒烟约定 |
