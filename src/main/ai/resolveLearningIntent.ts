/**
 * 解析生效 learningMode / skillAction（IPC_API §8.4.0）。
 */
import type { Audience, LearningMode, LearningSkillAction } from '../../shared/ipc'

export type AskLearningMode = 'direct' | 'feynman' | 'simon' | 'review'

export interface ResolvedLearningIntent {
  mode: AskLearningMode
  action: LearningSkillAction
  usedAudienceDefault: boolean
  /** content 里点名了技能 */
  modeFromContent: boolean
}

export function defaultModeForAudience(audience: Audience): 'feynman' | 'simon' {
  if (audience === 'student' || audience === 'exam') return 'feynman'
  return 'simon'
}

export function detectModeFromContent(content: string): AskLearningMode | null {
  const t = content.trim()
  const hasFeynman = /用费曼学习法|费曼学习法|用费曼/.test(t)
  const hasSimon = /用西蒙学习法|西蒙学习法|用西蒙/.test(t)
  if (hasFeynman && !hasSimon) return 'feynman'
  if (hasSimon && !hasFeynman) return 'simon'
  if (hasFeynman && hasSimon) {
    const fi = Math.max(t.lastIndexOf('费曼'), t.lastIndexOf('用费曼'))
    const si = Math.max(t.lastIndexOf('西蒙'), t.lastIndexOf('用西蒙'))
    return si > fi ? 'simon' : 'feynman'
  }
  // 费曼/西蒙优先；否则复习|回顾 → review（人群默认永不自动选）
  if (/复习|回顾/.test(t)) return 'review'
  return null
}

export function detectActionFromContent(content: string): LearningSkillAction | null {
  const t = content.trim()
  if (/直接告诉我|直接看答案|一次讲完/.test(t)) return 'direct_answer'
  if (/这个点先到这里|下一个点|下一点/.test(t)) return 'confirm_point'
  return null
}

export function resolveLearningIntent(input: {
  learningMode?: LearningMode | 'direct' | 'feynman' | 'simon' | 'review'
  skillAction?: LearningSkillAction
  content: string
  audience: Audience
}): ResolvedLearningIntent {
  const fromContent = detectModeFromContent(input.content)
  let mode: AskLearningMode
  let usedAudienceDefault = false
  let modeFromContent = false

  if (
    input.learningMode === 'direct' ||
    input.learningMode === 'feynman' ||
    input.learningMode === 'simon' ||
    input.learningMode === 'review'
  ) {
    mode = input.learningMode
  } else if (fromContent) {
    mode = fromContent
    modeFromContent = true
  } else {
    mode = defaultModeForAudience(input.audience)
    usedAudienceDefault = true
  }

  if (fromContent && !input.learningMode) {
    usedAudienceDefault = false
    modeFromContent = true
    mode = fromContent
  }

  // 人群默认路径不得落到 review
  if (usedAudienceDefault && mode === 'review') {
    mode = defaultModeForAudience(input.audience)
  }

  let action: LearningSkillAction =
    input.skillAction ?? detectActionFromContent(input.content) ?? 'continue'

  if (detectActionFromContent(input.content) === 'direct_answer' && !input.skillAction) {
    action = 'direct_answer'
  }

  return { mode, action, usedAudienceDefault, modeFromContent }
}
