import { app, safeStorage } from 'electron'

/**
 * 密钥加解密封装：只走 safeStorage Async API（TECH_STACK §6.4），不新增同步调用路径。
 * 必须在 app ready 之后使用（§6.2）。
 */
export interface SecretCipher {
  isAvailable: () => Promise<boolean>
  encrypt: (plain: string) => Promise<Buffer>
  /** shouldReEncrypt 为 true 时，调用方应在拿到明文后重新加密落盘 */
  decrypt: (cipher: Buffer) => Promise<{ plain: string; shouldReEncrypt: boolean }>
}

const electronCipher: SecretCipher = {
  async isAvailable() {
    if (!app.isReady()) return false
    return safeStorage.isAsyncEncryptionAvailable()
  },
  async encrypt(plain) {
    return safeStorage.encryptStringAsync(plain)
  },
  async decrypt(cipher) {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(cipher)
    return { plain: result, shouldReEncrypt }
  }
}

let override: SecretCipher | null = null

export function getSecretCipher(): SecretCipher {
  return override ?? electronCipher
}

/** 仅开发期自检（src/main/gate/settingsCheck.ts）用于模拟 safeStorage 不可用；打包版忽略 */
export function setSecretCipherForCheck(next: SecretCipher | null): void {
  if (app.isPackaged) return
  override = next
}
