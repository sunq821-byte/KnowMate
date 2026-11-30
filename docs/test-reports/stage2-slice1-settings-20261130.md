# 阶段 2 切片 1：模型设置（FR-SET-001/002）验证报告

| 项目 | 内容 |
|------|------|
| 日期 | 2026-11-30 |
| 环境 | Windows 10.0.26200；Electron 44.11.3；`isAsyncEncryptionAvailable() = true` |
| 范围 | `settings:get/save/test/deleteKey`、设置页「模型服务」、聊天区未配置入口。**不含**发送、学习、流式、技能、引用、`wipeAll`、`shell.openExternal` |
| 模型 | 只用本地假服务 `scripts/mock-model-server.mjs`。**没有用任何真实服务商验证** |

## 1. 命令与结果

| 命令 | 结果 | 输出 |
|------|------|------|
| `pnpm typecheck` | 通过 | — |
| `pnpm lint`（`eslint --quiet`） | 0 errors（其余 warning 为既有文件的 CRLF 行尾，未改动） | — |
| `pnpm check:settings` | 退出码 0，19/19 PASS | [settings-check-20261130.stdout.txt](./settings-check-20261130.stdout.txt) |
| `node scripts/ui-check-settings.mjs` | 24/24 PASS | [settings-ui-check-20261130.stdout.txt](./settings-ui-check-20261130.stdout.txt) |
| `pnpm gate:stage1` | 退出码 0，自动 15/15 PASS，未回退 | 命令行输出（与 stage1 报告一致） |

## 2. TC-SEC 证据

| 用例 | 结论 | 证据 |
|------|------|------|
| TC-SEC-01 保存密钥后界面不再显示全文 | PASS | `check:settings`：save/get 返回字段不含密钥；库内密文长度 54，明文不在库内，内部解密一致。UI：保存后 DOM 不含密钥、密钥输入框清空、显示「已配置」+「更换密钥 / 删除密钥」 |
| TC-SEC-02 可识别测试密钥触发失败，界面和日志没有该密钥 | PASS | 密钥 `sk-TEST-LEAK-CHECK-0000`。8 种失败：服务回显 401、HTTP 500 回显、连接断开、端口拒绝、JSON 结构不对、非 JSON、回显 + 查询串密钥、15 秒无响应。每种都扫描返回值和控制台输出：无密钥、无 `Bearer`、无 URL 查询串密钥。整次运行控制台共 26 条，泄漏为无。userData 下 28 个文件逐个扫描，无明文密钥。UI 驱动时进程输出和 DOM 同样无密钥 |
| TC-SEC-03 未确认送出说明不能保存 | PASS | 11 种无效输入（含未确认、空字段、非 http(s)、含用户名密码）全部 `E_VALIDATION` 且未落盘。UI：空表单点保存，出现 4 条内联提示，且不发 IPC |
| TC-SEC-04 删除密钥后资料仍在，新请求不发送 | PASS | 删除后 `hasKey=false`、`modelConfigured=false`，地址与模型名保留，资料 1→1、对话 1→1；删除后测试连接返回 `E_MODEL_NOT_CONFIGURED`，假服务没有收到请求。UI：删除后回到密钥输入态、测试连接禁用、聊天区重新出现未配置提示 |

## 3. 其他验收项

| 项 | 结论 | 证据 |
|------|------|------|
| safeStorage 不可用 / 失败的降级 | PASS | 三种注入：`isAsyncEncryptionAvailable=false`、加密抛错、后端退化为明文。均 `E_SAVE_FAILED`「密钥未能安全保存，本次配置未保存」，`hasKey=false`，`modelConfigured=false`，`updated_at` 未变 |
| 重启后配置仍在 | PASS | `check:settings`：新进程同一 userData，`hasKey=true`、`modelConfigured=true`、地址与模型名一致、密文不是明文、解密一致、测试连接成功。UI：重启后表单回填、显示「已配置」、测试连接成功 |
| 测试连接请求形态 | PASS（对假服务） | 假服务收到 `POST chat/completions`、`Authorization` 正确、`model=check-model`、`max_tokens=1`、`stream=false` |
| 未配置聊天入口保留输入 | PASS | UI：输入草稿后点「去设置模型」，再返回，草稿原样保留；发送始终禁用。草稿提到 Renderer 全局 state，**仅内存，不落盘**，重启应用会丢失 |
| 「删除全部数据」仍禁用 | PASS | UI |

## 4. 发现的问题与处理

1. **硬杀进程可能使刚保存的密钥失效。** UI 驱动检查第一次在保存后几秒就强制结束进程，重启后得到「已保存的密钥无法读取」。把等待拉到 15 秒再结束，就恢复正常。原因判断：Chromium 的 DPAPI 主密钥写在 `Local State`，延迟写盘（**推断**，未做更细的验证）。现有降级路径是提示重新输入密钥，没有数据损坏。已记入 TECH_STACK §6.5。
2. `settingsCheck.ts` 首版有 3 个类型 / 未用变量错误，已修。lint 报出 `set-state-in-effect` 和 `no-useless-assignment`，已改为渲染期同步 state 和显式声明，没有关规则。

## 5. 未做 / 未验证

- 没有用真实服务商验证测试连接。`/chat/completions`、`max_tokens: 1` 等是假设，已在 TECH_STACK §6.5 标「待验证」。
- 不测重定向：实现是 `redirect: 'error'`，但没有用例覆盖。
- 发送、学习、流式、技能、引用、`wipeAll`、`shell.openExternal`、messages 表、置顶：均未做。
- 「删除全部数据」按钮仍是禁用占位。
- UI 检查是脚本驱动 DOM，没有做人工视觉走查，也没有覆盖窄窗口 / 高 DPI 的布局。
- 完整 TC-SEC（含 TC-SEC-05/06）仍在阶段 4。
