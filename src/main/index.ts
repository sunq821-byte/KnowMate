import { app, shell, BrowserWindow } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { closeDatabase, openDatabase } from './db/connection'
import { resolveGateMode } from './gate/gateMode'
import { runGate } from './gate/stage1Gate'
import { registerIpc } from './ipc/registerIpc'
import { repairOrphanUserMessages } from './services/messageService'
import { startParseService } from './services/parsePipeline'

function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 800,
    minHeight: 560,
    show: false,
    autoHideMenuBar: true,
    title: '知伴 KnowMate',
    // Windows / Linux 窗口与任务栏图标；macOS 用应用包图标
    ...(process.platform !== 'darwin' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // sandbox: false — electron-vite 默认将 preload 打成 CJS require('electron')；
      // 开启 sandbox 时该形态下 preload 未能完成 contextBridge 注入（切片 1 实测）。
      // 仍保持 contextIsolation=true、nodeIntegration=false。原因见 docs/TECH_STACK.md 附录。
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (isHttpUrl(details.url)) {
      void shell.openExternal(details.url)
    }
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// 固定 userData 目录名为 knowmate（与 package.json name 一致）。
// productName「KnowMate」仅用于安装包/快捷方式显示，不得改成第二套 userData。
app.setName('knowmate')

// 门禁：仅未打包时生效；ready 前切到临时 userData，不触碰 %APPDATA%\knowmate
const gateMode = resolveGateMode()
if (gateMode?.kind === 'invalid') {
  // 未切换 userData 前就退出，避免 Chromium 初始化默认目录
  console.error('[KnowMate] 门禁参数无效:', gateMode.reason)
  process.exit(1)
}
if (gateMode) {
  app.setPath('userData', gateMode.userData)
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
}

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('com.knowmate.app')

  if (gateMode) {
    // 门禁不 registerIpc、不 createWindow
    console.info('[KnowMate] 门禁使用临时 userData:', app.getPath('userData'))
    app.exit(await runGate(gateMode))
    return
  }

  console.info('[KnowMate] userData=', app.getPath('userData'))

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  openDatabase()
  const repaired = repairOrphanUserMessages()
  if (repaired > 0) {
    console.info('[KnowMate] 已修复未完成的学习回复:', repaired)
  }
  registerIpc()
  startParseService()
  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('will-quit', () => {
  closeDatabase()
})
