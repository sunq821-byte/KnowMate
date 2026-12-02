/**
 * 解析直接解答模型输出。约定：{"answer": string, "citation_ids": string[]}
 */

export interface ParsedDirectAnswer {
  answer: string
  citationIds: string[]
}

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

/** 从模型原始文本中取出 JSON 对象（允许偶发的代码围栏） */
export function extractJsonObject(raw: string): unknown {
  const text = raw.trim()
  if (!text) {
    throw coded('E_OUTPUT_INVALID', '没有得到可用回复')
  }

  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fence ? fence[1].trim() : text

  try {
    return JSON.parse(candidate)
  } catch {
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1))
      } catch {
        /* fallthrough */
      }
    }
    throw coded('E_OUTPUT_INVALID', '没有得到可用回复')
  }
}

export function parseDirectAnswerOutput(raw: string): ParsedDirectAnswer {
  const parsed = extractJsonObject(raw)
  if (!parsed || typeof parsed !== 'object') {
    throw coded('E_OUTPUT_INVALID', '没有得到可用回复')
  }
  const obj = parsed as { answer?: unknown; citation_ids?: unknown }
  if (typeof obj.answer !== 'string' || !obj.answer.trim()) {
    throw coded('E_OUTPUT_INVALID', '没有得到可用回复')
  }
  const idsRaw = obj.citation_ids
  const citationIds: string[] = []
  if (Array.isArray(idsRaw)) {
    for (const id of idsRaw) {
      if (typeof id === 'string' && id.trim()) citationIds.push(id.trim())
    }
  }
  return { answer: obj.answer.trim(), citationIds }
}

export interface ParsedWebLink {
  url: string
  title: string | null
}

export interface ParsedGeneralKnowledge {
  explanation: string
  webLinks: ParsedWebLink[]
}

/** 只接受 http/https；拒绝带用户名密码的 URL */
export function isAllowedHttpUrl(text: string): boolean {
  try {
    const u = new URL(text.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    if (u.username || u.password) return false
    return Boolean(u.hostname)
  } catch {
    return false
  }
}

export interface ParsedStuckPoint {
  title: string
  note: string | null
}

export interface ParsedSkillAnswer extends ParsedDirectAnswer {
  stuckPoints: ParsedStuckPoint[]
}

export function parseSkillAnswerOutput(raw: string): ParsedSkillAnswer {
  const base = parseDirectAnswerOutput(raw)
  const parsed = extractJsonObject(raw) as { stuck_points?: unknown }
  const stuckPoints: ParsedStuckPoint[] = []
  if (Array.isArray(parsed.stuck_points)) {
    for (const item of parsed.stuck_points) {
      if (!item || typeof item !== 'object') continue
      const title = (item as { title?: unknown }).title
      const note = (item as { note?: unknown }).note
      if (typeof title === 'string' && title.trim()) {
        stuckPoints.push({
          title: title.trim(),
          note: typeof note === 'string' && note.trim() ? note.trim() : null
        })
      }
    }
  }
  return { ...base, stuckPoints }
}

export interface ParsedSimonList {
  answer: string
  citationIds: string[]
  points: Array<{ title: string; sourceType: 'material' | 'ai_organized' }>
}

export function parseSimonListOutput(raw: string): ParsedSimonList {
  const base = parseDirectAnswerOutput(raw)
  const parsed = extractJsonObject(raw) as { points?: unknown }
  const points: ParsedSimonList['points'] = []
  if (Array.isArray(parsed.points)) {
    for (const item of parsed.points) {
      if (!item || typeof item !== 'object') continue
      const title = (item as { title?: unknown }).title
      const source = (item as { source_type?: unknown }).source_type
      if (typeof title !== 'string' || !title.trim()) continue
      const sourceType = source === 'ai_organized' ? 'ai_organized' : 'material'
      points.push({ title: title.trim(), sourceType })
    }
  }
  return { ...base, points }
}

export function parseGeneralKnowledgeOutput(raw: string): ParsedGeneralKnowledge {
  const parsed = extractJsonObject(raw)
  if (!parsed || typeof parsed !== 'object') {
    throw coded('E_OUTPUT_INVALID', '没有得到可用回复')
  }
  const obj = parsed as { explanation?: unknown; web_links?: unknown }
  if (typeof obj.explanation !== 'string' || !obj.explanation.trim()) {
    throw coded('E_OUTPUT_INVALID', '没有得到可用回复')
  }
  const webLinks: ParsedWebLink[] = []
  if (Array.isArray(obj.web_links)) {
    for (const item of obj.web_links) {
      if (!item || typeof item !== 'object') continue
      const url = (item as { url?: unknown }).url
      const title = (item as { title?: unknown }).title
      if (typeof url !== 'string' || !isAllowedHttpUrl(url)) continue
      webLinks.push({
        url: url.trim(),
        title: typeof title === 'string' && title.trim() ? title.trim() : null
      })
    }
  }
  return { explanation: obj.explanation.trim(), webLinks }
}
