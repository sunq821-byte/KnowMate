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
