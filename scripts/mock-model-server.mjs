/**
 * 本地假模型服务，仅用于模型设置验收（TC-SEC）与手工 UI 测试。
 * 运行：node scripts/mock-model-server.mjs [port]   （缺省 0 = 随机端口）
 * 环境变量 KM_MOCK_EXPECT_KEY：用于判断请求里的 Authorization 是否等于预期密钥（只打印 true/false）。
 *
 * 路径第一段决定行为，实际请求为 POST /<mode>/chat/completions：
 *   ok        200，OpenAI Chat Completions 形状
 *   echo401   401，响应体故意回显收到的 Authorization（模拟会反射密钥的坏服务）
 *   http500   500，响应体同样回显
 *   drop      收到请求后直接断开连接
 *   slow      收到请求后不响应（测试超时）
 *   garbage   200，但 JSON 不是 completions 结构
 *   html      200，text/html
 *   learn-ok  200，非 SSE；content 为直接解答 JSON（citation_ids 取自 KM_MOCK_CITE_ID）
 *   learn-sse 200，text/event-stream；同上内容拆成两段 delta
 *   learn-slow 收到后不响应（取消/超时）
 *
 * stdout：首行 `PORT <n>`；每个请求一行 `REQ <mode> authOk=<bool> model=<m> max_tokens=<n> stream=<bool>`。
 * stdout 不含密钥。
 */
import { createServer } from 'http'

const expectKey = process.env.KM_MOCK_EXPECT_KEY ?? ''
const citeId = process.env.KM_MOCK_CITE_ID ?? 'chunk-demo'
const port = Number(process.argv[2] ?? 0)

function learnAnswerJson() {
  return JSON.stringify({
    answer: '牛顿第二定律指出加速度与合外力成正比，与质量成反比。依据见教材片段。',
    citation_ids: [citeId]
  })
}

/** @param {import('http').IncomingMessage} req @returns {Promise<string>} */
function readBody(req) {
  return new Promise((resolve) => {
    let data = ''
    req.setEncoding('utf8')
    req.on('data', (c) => (data += c))
    req.on('end', () => resolve(data))
  })
}

const server = createServer(async (req, res) => {
  const mode = (req.url ?? '/').split('/')[1]?.split('?')[0] ?? ''
  const auth = String(req.headers.authorization ?? '')
  const raw = await readBody(req)
  const body = (() => {
    try {
      return JSON.parse(raw)
    } catch {
      return {}
    }
  })()
  const authOk = expectKey ? auth === `Bearer ${expectKey}` : auth.startsWith('Bearer ')
  console.log(
    `REQ ${mode} method=${req.method} path=${(req.url ?? '').split('?')[0].split('/').slice(2).join('/')} authOk=${authOk} model=${body.model} max_tokens=${body.max_tokens} stream=${body.stream}`
  )

  switch (mode) {
    case 'ok':
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'p' } }] })
      )
      return
    case 'echo401':
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({ error: { message: `Incorrect API key provided. received: ${auth}` } })
      )
      return
    case 'http500':
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: `internal error, auth was ${auth}` }))
      return
    case 'drop':
      req.socket.destroy()
      return
    case 'slow':
      return
    case 'garbage':
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ hello: 'world' }))
      return
    case 'html':
      res.writeHead(200, { 'Content-Type': 'text/html' })
      res.end('<html><body>not an api</body></html>')
      return
    case 'learn-ok': {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ index: 0, message: { role: 'assistant', content: learnAnswerJson() } }]
        })
      )
      return
    }
    case 'learn-sse': {
      const full = learnAnswerJson()
      const mid = Math.ceil(full.length / 2)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: full.slice(0, mid) } }] })}\n\n`
      )
      res.write(
        `data: ${JSON.stringify({ choices: [{ delta: { content: full.slice(mid) } }] })}\n\n`
      )
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    case 'learn-slow':
      return
    default:
      res.writeHead(404)
      res.end('not found')
  }
})

server.listen(port, '127.0.0.1', () => {
  const addr = server.address()
  console.log(`PORT ${typeof addr === 'object' && addr ? addr.port : port}`)
})
