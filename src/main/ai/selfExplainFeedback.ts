/**
 * 自述反馈解析与 citation 过滤（AI_DESIGN §5.6）。
 */
import type { SelfExplainFeedbackDto, SelfExplainFeedbackItem } from '../../shared/ipc'
import { extractJsonObject, type ParsedStuckPoint } from './parseModelOutput'
import { SELF_EXPLAIN_DISCLAIMER } from './prompts/selfExplain'

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

function parseItems(raw: unknown, allowedChunkIds: Set<string>): SelfExplainFeedbackItem[] {
  if (!Array.isArray(raw)) return []
  const out: SelfExplainFeedbackItem[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const text = (item as { text?: unknown }).text
    if (typeof text !== 'string' || !text.trim()) continue
    const idsRaw = (item as { citation_ids?: unknown }).citation_ids
    const citationIds: string[] = []
    if (Array.isArray(idsRaw)) {
      for (const id of idsRaw) {
        if (typeof id === 'string' && id.trim() && allowedChunkIds.has(id.trim())) {
          citationIds.push(id.trim())
        }
      }
    }
    out.push({ text: text.trim(), citationIds })
  }
  return out
}

export interface ParsedSelfExplainFeedback {
  answer: string
  feedback: SelfExplainFeedbackDto
  /** 合并后的合法 chunk id（用于 citations 表） */
  citationIds: string[]
  stuckPoints: ParsedStuckPoint[]
}

/**
 * 解析模型输出并过滤未知 citation id；某类因此空了就空着，不伪造。
 */
export function parseSelfExplainOutput(
  raw: string,
  allowedChunkIds: Set<string>,
  shortInput: boolean
): ParsedSelfExplainFeedback {
  const parsed = extractJsonObject(raw)
  if (!parsed || typeof parsed !== 'object') {
    throw coded('E_OUTPUT_INVALID', '没有得到可用回复')
  }
  const obj = parsed as {
    answer?: unknown
    covered?: unknown
    missing?: unknown
    confused?: unknown
    disclaimer?: unknown
    stuck_points?: unknown
    citation_ids?: unknown
  }

  if (typeof obj.answer !== 'string' || !obj.answer.trim()) {
    throw coded('E_OUTPUT_INVALID', '没有得到可用回复')
  }

  const covered = parseItems(obj.covered, allowedChunkIds)
  const missing = parseItems(obj.missing, allowedChunkIds)
  const confused = parseItems(obj.confused, allowedChunkIds)

  const citationIds = new Set<string>()
  for (const list of [covered, missing, confused]) {
    for (const item of list) {
      for (const id of item.citationIds) citationIds.add(id)
    }
  }
  // 顶层 citation_ids 也可合并（兼容）
  if (Array.isArray(obj.citation_ids)) {
    for (const id of obj.citation_ids) {
      if (typeof id === 'string' && id.trim() && allowedChunkIds.has(id.trim())) {
        citationIds.add(id.trim())
      }
    }
  }

  const stuckPoints: ParsedStuckPoint[] = []
  if (Array.isArray(obj.stuck_points)) {
    for (const item of obj.stuck_points) {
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

  // 若模型没写 stuck 但有 missing/confused，补记卡壳标题
  if (stuckPoints.length === 0) {
    for (const item of [...missing, ...confused]) {
      stuckPoints.push({ title: item.text.slice(0, 80), note: item.text })
    }
  }

  const feedback: SelfExplainFeedbackDto = {
    covered,
    missing,
    confused,
    disclaimer: SELF_EXPLAIN_DISCLAIMER,
    ...(shortInput ? { shortInput: true } : {})
  }

  let answer = obj.answer.trim()
  if (!answer.includes(SELF_EXPLAIN_DISCLAIMER)) {
    answer = `${answer}\n\n${SELF_EXPLAIN_DISCLAIMER}`
  }
  if (shortInput && !answer.includes('依据不足')) {
    answer = `${answer}\n\n（你的自述较短，对照依据不足，以上反馈仅供参考。）`
  }

  return {
    answer,
    feedback,
    citationIds: [...citationIds],
    stuckPoints
  }
}

export function feedbackHasLocatableGap(feedback: SelfExplainFeedbackDto): boolean {
  return feedback.missing.some((i) => i.text.trim()) || feedback.confused.some((i) => i.text.trim())
}
