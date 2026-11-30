import type { SettingsPublicDto } from './ipc'

/** 「模型是否已配置」：地址、模型名、密钥、送出说明确认四项齐全（阶段 2 切片 1） */
export function isModelConfigured(s: SettingsPublicDto | null | undefined): boolean {
  return Boolean(s && s.endpoint && s.modelName && s.hasKey && s.dataDisclosureAccepted)
}
