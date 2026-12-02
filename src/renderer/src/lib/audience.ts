import type { Audience } from '../../../shared/ipc'

export type { Audience }

export type SkillMode = 'feynman' | 'simon' | 'direct'

export const AUDIENCE_OPTIONS: Audience[] = ['student', 'self', 'exam', 'professional']

const LABELS: Record<Audience, string> = {
  student: '在校学生',
  self: '自学者',
  exam: '应试备考',
  professional: '在职学习者'
}

export function audienceLabel(audience: Audience): string {
  return LABELS[audience]
}

export function defaultSkillModeForAudience(audience: Audience): 'feynman' | 'simon' {
  if (audience === 'student' || audience === 'exam') return 'feynman'
  return 'simon'
}

export function skillModeLabel(mode: SkillMode | null | undefined): string {
  if (mode === 'feynman') return '费曼学习法'
  if (mode === 'simon') return '西蒙学习法'
  if (mode === 'direct') return '直接解答'
  return '（未指定）'
}

export function defaultSkillForAudience(audience: Audience): string {
  return skillModeLabel(defaultSkillModeForAudience(audience))
}
