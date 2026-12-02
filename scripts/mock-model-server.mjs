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
 *   learn-gk-ok 200，一般知识 JSON（含 https 链接）
 *   learn-gk-nolink 200，一般知识 JSON 但无有效 http(s) 链接
 *   learn-bad-cite 200，citation_ids 含不存在的片段 ID（TC-CITE-03）
 *
 * stdout：首行 `PORT <n>`；每个请求一行 `REQ <mode> authOk=<bool> model=<m> max_tokens=<n> stream=<bool>`。
 * stdout 不含密钥。
 */
import { createServer } from 'http'

const expectKey = process.env.KM_MOCK_EXPECT_KEY ?? ''
const citeId = process.env.KM_MOCK_CITE_ID ?? 'chunk-demo'
const port = Number(process.argv[2] ?? 0)

/** @param {unknown} body */
function citeIdsFromBody(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : []
  const blob = msgs.map((m) => String(m?.content ?? '')).join('\n')
  const ids = []
  const re = /"id"\s*:\s*"([^"]+)"/g
  let m
  while ((m = re.exec(blob)) !== null) {
    if (m[1] && !ids.includes(m[1])) ids.push(m[1])
  }
  return ids.length > 0 ? ids.slice(0, 3) : [citeId]
}

/** @param {unknown} [body] */
function learnAnswerJson(body) {
  const ids = citeIdsFromBody(body)
  return JSON.stringify({
    answer: '牛顿第二定律指出加速度与合外力成正比，与质量成反比。依据见教材片段。',
    citation_ids: ids
  })
}

/** @param {unknown} [body] */
function learnFeynmanAlignJson(body) {
  return JSON.stringify({
    answer:
      '对齐讲解：牛顿第二定律指出加速度与合外力成正比、与质量成反比。请用自己的话讲一讲这个知识点。',
    citation_ids: citeIdsFromBody(body)
  })
}

/** @param {unknown} [body] */
function learnFeynmanFeedbackJson(body) {
  const ids = citeIdsFromBody(body)
  return JSON.stringify({
    answer:
      '已覆盖：力和加速度的关系。可能遗漏：质量的作用。可能混淆：与第三定律。这不是标准化测评，也不能说明你已经掌握。请用更简单的话再讲一遍。',
    citation_ids: ids,
    covered: [{ text: '力和加速度的关系', citation_ids: ids }],
    missing: [{ text: '质量与加速度成反比', citation_ids: ids }],
    confused: [{ text: '勿与第三定律混淆', citation_ids: ids }],
    disclaimer: '这不是标准化测评，也不能说明你已经掌握',
    stuck_points: [{ title: '质量与加速度', note: '复述中未提到质量' }]
  })
}

/** @param {unknown} [body] */
function learnSelfExplainJson(body) {
  const ids = citeIdsFromBody(body)
  return JSON.stringify({
    answer:
      '已覆盖：加速度与力有关。可能遗漏：质量成反比。可能混淆：与作用反作用。这不是标准化测评，也不能说明你已经掌握。',
    citation_ids: ids,
    covered: [{ text: '加速度与合外力相关', citation_ids: ids }],
    missing: [{ text: '加速度与质量成反比', citation_ids: ids }],
    confused: [{ text: '勿与第三定律混淆', citation_ids: [] }],
    disclaimer: '这不是标准化测评，也不能说明你已经掌握',
    stuck_points: [{ title: '质量成反比', note: '自述未提到质量' }]
  })
}

/** @param {unknown} [body] */
function learnPracticeQuizJson(body) {
  const ids = citeIdsFromBody(body)
  const cid = ids[0] || citeId
  return JSON.stringify({
    questions: [
      {
        type: 'single',
        stem: '牛顿第二定律中，加速度与合外力的关系是？',
        options: ['成正比', '成反比', '无关', '平方关系'],
        correct_index: 0,
        explanation: '加速度与合外力成正比。',
        knowledge_point: '牛顿第二定律',
        chunk_id: cid
      },
      {
        type: 'single',
        stem: '加速度与质量的关系是？',
        options: ['成正比', '成反比', '无关', '相等'],
        correct_index: 1,
        explanation: '加速度与质量成反比。',
        knowledge_point: '质量与加速度',
        chunk_id: cid
      },
      {
        type: 'short',
        stem: '用自己的话简述牛顿第二定律。',
        knowledge_point: '牛顿第二定律表述',
        chunk_id: cid,
        explanation: '加速度与合外力成正比、与质量成反比。'
      },
      {
        type: 'single',
        stem: '下列哪项不是第二定律的内容？',
        options: ['F=ma', '作用力等于反作用力', 'a 与 F 成正比', 'a 与 m 成反比'],
        correct_index: 1,
        explanation: '作用反作用属于第三定律。',
        knowledge_point: '勿与第三定律混淆',
        chunk_id: cid
      },
      {
        type: 'single',
        stem: '合外力为零时加速度如何？',
        options: ['为零', '最大', '不定', '与质量成正比'],
        correct_index: 0,
        explanation: '合外力为零则加速度为零。',
        knowledge_point: '合外力',
        chunk_id: cid
      },
      {
        type: 'single',
        stem: '（坏题：双正确占位，检查应丢弃）',
        options: ['A', 'B'],
        correct_index: 0,
        explanation: '选项不足',
        knowledge_point: '坏题',
        chunk_id: cid
      },
      {
        type: 'single',
        stem: '',
        options: ['A', 'B', 'C', 'D'],
        correct_index: 0,
        explanation: '空题干',
        knowledge_point: '坏题',
        chunk_id: cid
      },
      {
        type: 'single',
        stem: '无片段关联的题',
        options: ['A', 'B', 'C', 'D'],
        correct_index: 0,
        explanation: '坏 chunk',
        knowledge_point: '坏题',
        chunk_id: '00000000-0000-4000-8000-000000000099'
      }
    ]
  })
}

/** @param {unknown} [body] */
function learnFeynmanDirectJson(body) {
  return JSON.stringify({
    answer: '完整讲解：牛顿第二定律 F=ma，加速度与合外力成正比、与质量成反比。依据见教材。',
    citation_ids: citeIdsFromBody(body)
  })
}

/** @param {unknown} [body] */
function learnSimonListJson(body) {
  return JSON.stringify({
    answer: '本次知识点：1) 牛顿第二定律表述 2) 合外力 3) 常见误区（AI 整理）。先从第 1 点开始。',
    citation_ids: citeIdsFromBody(body),
    points: [
      { title: '牛顿第二定律表述', source_type: 'material' },
      { title: '合外力', source_type: 'material' },
      { title: '常见误区', source_type: 'ai_organized' }
    ]
  })
}

/** @param {unknown} [body] */
function learnSimonTeachJson(body) {
  return JSON.stringify({
    answer: '当前点短讲：牛顿第二定律表述为加速度与合外力成正比。请回忆：公式是什么？',
    citation_ids: citeIdsFromBody(body)
  })
}

/** @param {unknown} body */
function pickLearnContent(body) {
  const msgs = Array.isArray(body?.messages) ? body.messages : []
  const system = String(msgs.find((m) => m && m.role === 'system')?.content ?? '')
  if (system.includes('练习出题') || system.includes('只能依据提供的教材片段出题')) {
    return learnPracticeQuizJson(body)
  }
  if (system.includes('回顾复习') || system.includes('已经学过的知识点再走一遍')) {
    const ids = citeIdsFromBody(body)
    const noHistory = system.includes('还没有该点的学习记录') || String(msgs.find((m) => m.role === 'user')?.content ?? '').includes('无已保存的卡壳')
    if (system.includes('来源已删除') || system.includes('原教材已删除')) {
      return JSON.stringify({
        answer: '来源已删除。以下是已保存记录摘要，本次不生成新的教材讲解。',
        citation_ids: []
      })
    }
    if (noHistory) {
      return JSON.stringify({
        answer: '还没有这个点的学习记录。请先用自己的话回忆一下该知识点的要点。',
        citation_ids: ids
      })
    }
    return JSON.stringify({
      answer:
        '上次卡壳/错题提到了质量与加速度。请用自己的话再讲一遍牛顿第二定律，并对照教材要点。',
      citation_ids: ids
    })
  }
  if (system.includes('用自己的话所作的解释') || system.includes('对照教材片段评价用户')) {
    return learnSelfExplainJson(body)
  }
  if (system.includes('费曼')) {
    if (system.includes('直接看答案') || system.includes('完整讲解')) {
      return learnFeynmanDirectJson(body)
    }
    if (system.includes('评价用户复述') || system.includes('已覆盖')) {
      return learnFeynmanFeedbackJson(body)
    }
    if (system.includes('补讲')) return learnFeynmanFeedbackJson(body)
    return learnFeynmanAlignJson(body)
  }
  if (system.includes('西蒙')) {
    if (system.includes('一次讲完') || system.includes('离开')) return learnFeynmanDirectJson(body)
    if (system.includes('只展开当前') || system.includes('回忆提问')) {
      return learnSimonTeachJson(body)
    }
    if (system.includes('列出本次知识点')) return learnSimonListJson(body)
    return learnSimonTeachJson(body)
  }
  return learnAnswerJson(body)
}

function learnGkOkJson() {
  return JSON.stringify({
    explanation: '牛顿第二定律是力学基本定律之一：加速度与合外力成正比、与质量成反比。这是一般知识说明，不是教材原文。',
    web_links: [
      { url: 'https://zh.wikipedia.org/wiki/%E7%89%9B%E9%A1%BF%E8%BF%90%E5%8A%A8%E5%AE%9A%E5%BE%8B', title: '牛顿运动定律（百科）' },
      { url: 'https://example.com/newton-second-law', title: '示例参考' }
    ]
  })
}

function learnGkNoLinkJson() {
  return JSON.stringify({
    explanation: '一段没有可用链接的一般知识说明，不应被展示为成功的 AI 说明。',
    web_links: [{ url: 'javascript:alert(1)', title: '坏链接' }, { url: 'file:///etc/passwd' }]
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
      const content = pickLearnContent(body)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ index: 0, message: { role: 'assistant', content } }]
        })
      )
      return
    }
    case 'learn-sse': {
      const full = pickLearnContent(body)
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
    case 'learn-gk-ok': {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ index: 0, message: { role: 'assistant', content: learnGkOkJson() } }]
        })
      )
      return
    }
    case 'learn-gk-nolink': {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ index: 0, message: { role: 'assistant', content: learnGkNoLinkJson() } }]
        })
      )
      return
    }
    case 'learn-bad-cite': {
      const content = JSON.stringify({
        answer: '这段回答引用了不存在的片段，不应展示为教材依据。',
        citation_ids: ['00000000-0000-4000-8000-000000000099', 'not-a-real-chunk']
      })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          choices: [{ index: 0, message: { role: 'assistant', content } }]
        })
      )
      return
    }
    default:
      res.writeHead(404)
      res.end('not found')
  }
})

server.listen(port, '127.0.0.1', () => {
  const addr = server.address()
  console.log(`PORT ${typeof addr === 'object' && addr ? addr.port : port}`)
})
