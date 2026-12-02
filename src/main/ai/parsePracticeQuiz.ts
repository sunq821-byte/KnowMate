/**
 * 解析练习出题模型输出，并做 FR-QUIZ-003 基础检查。
 */
import { extractJsonObject } from './parseModelOutput'

export interface RawPracticeCandidate {
  type: 'single' | 'short' | null
  stem: string
  options: string[] | null
  correctIndex: number | null
  explanation: string | null
  knowledgePoint: string | null
  chunkId: string
}

export type PracticeCheckFailReason =
  | 'empty_stem'
  | 'bad_single_options'
  | 'bad_correct_index'
  | 'missing_chunk'
  | 'unknown_type'

export interface CheckedPracticeCandidate {
  candidate: RawPracticeCandidate
  checkStatus: 'shown' | 'discarded'
  discardReason: PracticeCheckFailReason | null
}

function asTrimmedString(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t ? t : null
}

/**
 * 解析模型 JSON；非法整包抛 E_OUTPUT_INVALID。
 * 单题级错误不抛，由 checkPracticeCandidates 标 discarded。
 */
export function parsePracticeQuizOutput(raw: string): RawPracticeCandidate[] {
  const parsed = extractJsonObject(raw)
  if (!parsed || typeof parsed !== 'object') {
    throw Object.assign(new Error('没有得到可用题目'), { code: 'E_OUTPUT_INVALID' })
  }
  const list = (parsed as { questions?: unknown }).questions
  if (!Array.isArray(list)) {
    throw Object.assign(new Error('没有得到可用题目'), { code: 'E_OUTPUT_INVALID' })
  }

  const out: RawPracticeCandidate[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const typeRaw = asTrimmedString(obj.type)
    const type = typeRaw === 'single' || typeRaw === 'short' ? typeRaw : null
    const stem = asTrimmedString(obj.stem) ?? ''
    const chunkId = asTrimmedString(obj.chunk_id) ?? asTrimmedString(obj.chunkId) ?? ''
    const explanation =
      asTrimmedString(obj.explanation) ?? asTrimmedString(obj.explain) ?? null
    const knowledgePoint =
      asTrimmedString(obj.knowledge_point) ?? asTrimmedString(obj.knowledgePoint) ?? null

    let options: string[] | null = null
    let correctIndex: number | null = null
    if (type === 'single') {
      const opts = obj.options
      options = Array.isArray(opts)
        ? opts.map((o) => (typeof o === 'string' ? o.trim() : '')).filter(Boolean)
        : []
      const ci = obj.correct_index ?? obj.correctIndex
      correctIndex = typeof ci === 'number' && Number.isInteger(ci) ? ci : null
    }

    out.push({
      type,
      stem,
      options,
      correctIndex,
      explanation,
      knowledgePoint,
      chunkId
    })
  }
  return out
}

export function checkPracticeCandidates(
  candidates: RawPracticeCandidate[],
  allowedChunkIds: Set<string>
): CheckedPracticeCandidate[] {
  return candidates.map((candidate) => {
    if (candidate.type !== 'single' && candidate.type !== 'short') {
      return { candidate, checkStatus: 'discarded', discardReason: 'unknown_type' }
    }
    if (!candidate.stem.trim()) {
      return { candidate, checkStatus: 'discarded', discardReason: 'empty_stem' }
    }
    if (!candidate.chunkId || !allowedChunkIds.has(candidate.chunkId)) {
      return { candidate, checkStatus: 'discarded', discardReason: 'missing_chunk' }
    }
    if (candidate.type === 'single') {
      const opts = candidate.options ?? []
      if (opts.length !== 4) {
        return { candidate, checkStatus: 'discarded', discardReason: 'bad_single_options' }
      }
      const ci = candidate.correctIndex
      if (ci == null || ci < 0 || ci > 3) {
        return { candidate, checkStatus: 'discarded', discardReason: 'bad_correct_index' }
      }
    }
    return { candidate, checkStatus: 'shown', discardReason: null }
  })
}
