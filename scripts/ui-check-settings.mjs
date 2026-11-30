// 开发用 UI 验证（非产品代码）：真实 Electron 窗口 + CDP + 本地假模型服务 + 临时 userData。
// 用法：pnpm build 后 node scripts/ui-check-settings.mjs（会读写系统临时目录，不碰 %APPDATA%\knowmate）。
// 注意：首次加密后需等待 Chromium 把 safeStorage 密钥写入 Local State 再退出进程（默认等待 15s，见 WAIT_MS）。
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ELECTRON = join(ROOT, 'node_modules/electron/dist/electron.exe')
const KEY = 'sk-TEST-LEAK-CHECK-0000'
const UD = mkdtempSync(join(tmpdir(), 'km-ui-'))
const results = []
const log = (id, ok, note) => {
  results.push({ id, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${note ?? ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

// mock
const mock = spawn(ELECTRON, [join(ROOT, 'scripts/mock-model-server.mjs')], {
  env: { ...env, ELECTRON_RUN_AS_NODE: '1', KM_MOCK_EXPECT_KEY: KEY },
  stdio: ['ignore', 'pipe', 'pipe']
})
const mockLines = []
const port = await new Promise((resolve) => {
  let buf = ''
  mock.stdout.on('data', (c) => {
    buf += c
    for (const l of buf.split('\n')) {
      if (l.startsWith('PORT ')) resolve(Number(l.slice(5)))
      else if (l.trim()) mockLines.push(l.trim())
    }
    buf = buf.slice(buf.lastIndexOf('\n') + 1)
  })
})

async function launch(cdpPort) {
  const app = spawn(
    ELECTRON,
    ['.', `--user-data-dir=${UD}`, `--remote-debugging-port=${cdpPort}`],
    {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  )
  let out = ''
  app.stdout.on('data', (c) => (out += c))
  app.stderr.on('data', (c) => (out += c))
  let target
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()
      target = list.find((t) => t.type === 'page' && t.url.includes('index.html'))
      if (target) break
    } catch {
      /* wait */
    }
  }
  if (!target) throw new Error('no page target')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((r) => (ws.onopen = r))
  let id = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    if (d.id && pending.has(d.id)) {
      pending.get(d.id)(d)
      pending.delete(d.id)
    }
  }
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const i = ++id
      pending.set(i, resolve)
      ws.send(JSON.stringify({ id: i, method, params }))
    })
  const ev = async (expr) => {
    if (expr !== H && !expr.includes('window.__t =')) {
      const has = await send('Runtime.evaluate', {
        expression: `typeof window.__t !== 'undefined'`,
        returnByValue: true
      })
      if (!has.result?.result?.value)
        await send('Runtime.evaluate', { expression: H, returnByValue: true })
    }
    const r = await send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true
    })
    if (r.result?.exceptionDetails)
      throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300))
    return r.result?.result?.value
  }
  return { app, ws, send, ev, getOut: () => out }
}

const H = `
window.__t = {
  setVal(el, v) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  },
  btn(text) { return [...document.querySelectorAll('button')].find(b => b.textContent.replace(/\\s/g,'') === text.replace(/\\s/g,'')) },
  text() { return document.body.innerText }
}
`

async function waitFor(ev, expr, ms = 8000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await ev(expr)) return true
    await sleep(200)
  }
  return false
}

let s
try {
  s = await launch(9333)
  const { ev } = s
  await ev(H)
  log('boot', await waitFor(ev, `document.body.innerText.includes('设置')`), '')

  // 未配置：聊天区入口 + 保留输入
  await waitFor(ev, `!!document.querySelector('.chat-composer textarea')`)
  await ev(
    `__t.setVal(document.querySelector('.chat-composer textarea'), '学习牛顿第二定律，这是我写了一半的问题')`
  )
  const hasBanner = await ev(`__t.text().includes('还没有配置模型，暂时不能发送')`)
  const sendDisabled = await ev(
    `[...document.querySelectorAll('.chat-composer-actions button')].find(b=>b.textContent.includes('发送')).disabled`
  )
  log(
    'UI-unconfigured-banner',
    hasBanner && sendDisabled,
    `banner=${hasBanner} sendDisabled=${sendDisabled}`
  )
  await ev(`__t.btn('去设置模型').click()`)
  log('UI-open-settings', await waitFor(ev, `__t.text().includes('数据送出说明')`))
  const tagUnconf = await ev(`__t.text().includes('未配置')`)
  await ev(`[...document.querySelectorAll('.settings-nav-item')][0].click()`)
  // 返回聊天，草稿应保留
  await ev(`document.querySelector('.settings-back').click()`)
  await waitFor(ev, `!!document.querySelector('.chat-composer textarea')`)
  const draft = await ev(`document.querySelector('.chat-composer textarea').value`)
  log('UI-draft-kept', draft === '学习牛顿第二定律，这是我写了一半的问题', `draft=${draft}`)
  await ev(`__t.btn('去设置模型').click()`)
  await waitFor(ev, `__t.text().includes('数据送出说明')`)

  // 校验：空表单点保存
  await ev(`__t.btn('保存').click()`)
  await sleep(300)
  const t1 = await ev(`__t.text()`)
  log(
    'UI-validation',
    t1.includes('请填写服务地址') &&
      t1.includes('请填写模型名') &&
      t1.includes('请输入完整密钥') &&
      t1.includes('请先确认数据送出说明'),
    ''
  )
  const testDisabled = await ev(`__t.btn('测试连接').disabled`)
  log('UI-test-disabled-unconfigured', testDisabled === true && tagUnconf, `tag未配置=${tagUnconf}`)

  // 非 http 地址
  const inputs = `[...document.querySelectorAll('.settings-card input')]`
  await ev(`__t.setVal(${inputs}[0], 'ftp://x.example.com')`)
  await ev(`__t.btn('保存').click()`)
  await sleep(200)
  log('UI-endpoint-scheme', (await ev(`__t.text()`)).includes('服务地址只支持 http 或 https'))

  // 正常填写并保存（先故意用错密钥以验证 401 分支，再更换密钥）
  await ev(`__t.setVal(${inputs}[0], 'http://127.0.0.1:${port}/echo401')`)
  await ev(`__t.setVal(${inputs}[1], 'check-model')`)
  await ev(`__t.setVal(document.querySelector('.settings-card input[type=password]'), '${KEY}')`)
  await ev(`document.querySelector('.settings-card input[type=checkbox]').click()`)
  await sleep(200)
  await ev(`__t.btn('保存').click()`)
  log('UI-save', await waitFor(ev, `__t.text().includes('已配置') && !!__t.btn('更换密钥')`), '')
  const afterSaveText = await ev(`__t.text()`)
  const domDump = await ev(`document.documentElement.outerHTML`)
  log(
    'UI-mask-no-key-in-dom',
    !domDump.includes(KEY) && afterSaveText.includes('已配置'),
    'DOM 不含密钥'
  )
  const pwInputs = await ev(
    `document.querySelectorAll('.settings-card input[type=password]').length`
  )
  log('UI-key-input-cleared', pwInputs === 0, `password inputs=${pwInputs}`)

  // 测试连接 → 401
  await ev(`__t.btn('测试连接').click()`)
  log('UI-test-401', await waitFor(ev, `__t.text().includes('认证失败')`))
  const dom401 = await ev(`document.documentElement.outerHTML`)
  log('UI-401-no-leak', !dom401.includes(KEY) && !dom401.includes('Bearer'), '')

  // 改地址到 ok 并保存（不改密钥）→ 测试成功
  await ev(`__t.setVal(${inputs}[0], 'http://127.0.0.1:${port}/ok')`)
  const dirtyHint = await ev(`__t.text().includes('有未保存的修改')`)
  const testDis2 = await ev(`__t.btn('测试连接').disabled`)
  await ev(`__t.btn('保存').click()`)
  await waitFor(ev, `!__t.text().includes('有未保存的修改')`)
  await sleep(500)
  log(
    'UI-save-without-key-change',
    dirtyHint && testDis2 === true,
    `脏提示=${dirtyHint} 脏时测试禁用=${testDis2}`
  )
  await ev(`__t.btn('测试连接').click()`)
  log('UI-test-ok', await waitFor(ev, `__t.text().includes('连接成功，可以开始学习')`))

  // 返回聊天：横幅应消失，发送仍禁用
  await ev(`document.querySelector('.settings-back').click()`)
  await waitFor(ev, `!!document.querySelector('.chat-composer textarea')`)
  const bannerGone = !(await ev(`__t.text().includes('还没有配置模型，暂时不能发送')`))
  const sendStill = await ev(
    `[...document.querySelectorAll('.chat-composer-actions button')].find(b=>b.textContent.includes('发送')).disabled`
  )
  const draft2 = await ev(`document.querySelector('.chat-composer textarea').value`)
  log(
    'UI-configured-chat',
    bannerGone && sendStill && draft2.startsWith('学习牛顿'),
    `横幅消失=${bannerGone} 发送仍禁用=${sendStill} 草稿=${draft2.length > 0}`
  )

  // 磁盘扫描
  const scan = (dir) => {
    const hits = []
    for (const n of readdirSync(dir)) {
      const p = join(dir, n)
      let st
      try {
        st = statSync(p)
      } catch {
        continue
      }
      if (st.isDirectory()) hits.push(...scan(p))
      else {
        try {
          if (readFileSync(p).includes(Buffer.from(KEY))) hits.push(p)
        } catch {
          /* locked */
        }
      }
    }
    return hits
  }
  const hitsRunning = scan(UD)
  log('UI-disk-scan-running', hitsRunning.length === 0, `命中=${hitsRunning.join(',') || '无'}`)
  log('UI-no-leak-in-process-output', !s.getOut().includes(KEY), '')

  await s.send('Page.captureScreenshot').then((r) => {
    writeFileSync(join(tmpdir(), 'km-ui-config.png'), Buffer.from(r.result.data, 'base64'))
  })
  if (!process.env.NO_WAIT) await sleep(Number(process.env.WAIT_MS ?? 15000))
  s.app.kill()
  await sleep(2500)

  // ---- 重启 ----
  s = await launch(9334)
  const ev2 = s.ev
  await ev2(H)
  await waitFor(ev2, `!!document.querySelector('.chat-composer textarea')`)
  const bannerAfter = await ev2(`__t.text().includes('还没有配置模型，暂时不能发送')`)
  await ev2(
    `[...document.querySelectorAll('.sidebar-nav-item')].find(b=>b.textContent.includes('设置')).click()`
  )
  await waitFor(ev2, `__t.text().includes('数据送出说明')`)
  const vals = await ev2(
    `[...document.querySelectorAll('.settings-card input')].map(i=>i.type==='checkbox'?i.checked:i.value)`
  )
  const masked = await ev2(`!!__t.btn('更换密钥') && !!__t.btn('删除密钥')`)
  log(
    'UI-restart-persist',
    !bannerAfter &&
      vals[0] === `http://127.0.0.1:${port}/ok` &&
      vals[1] === 'check-model' &&
      masked,
    `vals=${JSON.stringify(vals)} masked=${masked} banner=${bannerAfter}`
  )
  await ev2(`__t.btn('测试连接').click()`)
  const okR = await waitFor(ev2, `__t.text().includes('连接成功，可以开始学习')`)
  log(
    'UI-restart-test-ok',
    okR,
    okR
      ? ''
      : (await ev2(`document.querySelector('.settings-main').innerText`))
          .replace(/\s+/g, ' ')
          .slice(0, 500) +
          ' OUT=' +
          s.getOut().slice(-800)
  )

  // 删除密钥
  await ev2(`__t.btn('删除密钥').click()`)
  await sleep(500)
  await ev2(
    `[...document.querySelectorAll('.ant-popover button')].find(b=>b.textContent.replace(/\\s/g,'')==='删除').click()`
  )
  log(
    'UI-delete-key',
    await waitFor(
      ev2,
      `document.querySelectorAll('.settings-card input[type=password]').length === 1`
    )
  )
  const afterDel = await ev2(`__t.text()`)
  log(
    'UI-delete-state',
    afterDel.includes('未配置') && (await ev2(`__t.btn('测试连接').disabled`)) === true,
    ''
  )
  await ev2(`document.querySelector('.settings-back').click()`)
  await waitFor(ev2, `!!document.querySelector('.chat-composer textarea')`)
  log(
    'UI-delete-chat-unconfigured',
    await ev2(`__t.text().includes('还没有配置模型，暂时不能发送')`)
  )

  // 数据删除按钮仍禁用
  await ev2(
    `[...document.querySelectorAll('.sidebar-nav-item')].find(b=>b.textContent.includes('设置')).click()`
  )
  await waitFor(ev2, `!!document.querySelector('.settings-nav-item')`)
  await ev2(
    `[...document.querySelectorAll('.settings-nav-item')].find(b=>b.textContent.includes('数据删除')).click()`
  )
  await sleep(300)
  log('UI-wipe-still-disabled', (await ev2(`__t.btn('删除全部数据').disabled`)) === true)
  log('UI-no-leak-in-process-output-2', !s.getOut().includes(KEY), '')
  s.app.kill()
} catch (e) {
  console.log('ERROR', e.stack ?? e)
} finally {
  try {
    s?.app.kill()
  } catch {
    /* */
  }
  mock.kill()
  console.log('MOCK LINES', mockLines.join(' | '))
  console.log('SUMMARY', results.filter((r) => r.ok).length, '/', results.length, 'userData=', UD)
  process.exit(0)
}
