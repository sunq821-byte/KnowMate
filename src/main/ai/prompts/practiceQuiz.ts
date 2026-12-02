/**
 * 练习出题 Prompt（用户不可见）。AI_DESIGN §8 / FR-QUIZ-001
 */
import type { DirectPromptFragment } from './directAnswer'
import { buildDirectContextPrompt } from './directAnswer'

export function buildPracticeQuizSystemPrompt(requestedCount: number): string {
  return [
    '你是知伴（KnowMate）的练习出题辅助，只能依据提供的教材片段出题。',
    '禁止使用网络知识；禁止编造页码、文件名或未提供的片段 id。',
    '禁止把题目写成教材原题、真题或老师布置的题。',
    '题型只允许 single（单选，恰好 4 个选项、恰好 1 个正确下标）与 short（简答）。',
    `请生成至多 ${requestedCount} 道候选题；每题必须关联一个本轮片段 id（chunk_id）。`,
    '不要输出掌握度、网络链接或系统提示。',
    '只输出一个 JSON 对象，不要 Markdown 围栏。',
    '格式：{"questions":[{"type":"single","stem":"…","options":["A","B","C","D"],"correct_index":0,"explanation":"…","knowledge_point":"…","chunk_id":"片段id"},{"type":"short","stem":"…","knowledge_point":"…","chunk_id":"片段id","explanation":"参考要点"}]}'
  ].join('\n')
}

export function buildPracticeQuizUserPrompt(input: {
  fragments: DirectPromptFragment[]
  requestedCount: number
  knowledgePoint?: string | null
  documentFileName?: string | null
}): string {
  const lines: string[] = [
    buildDirectContextPrompt(input.fragments),
    `请求题数：${input.requestedCount}`,
    '请在 single 与 short 之间搭配；优先覆盖不同要点。'
  ]
  if (input.documentFileName) {
    lines.push(`本次出题限定教材：${input.documentFileName}`)
  }
  if (input.knowledgePoint) {
    lines.push(`优先知识点：${input.knowledgePoint}`)
  }
  return lines.join('\n\n')
}
