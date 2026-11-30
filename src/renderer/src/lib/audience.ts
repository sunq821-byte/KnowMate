import type { Audience } from '../../../shared/ipc'

export type { Audience }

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

export function defaultSkillForAudience(audience: Audience): string {
  if (audience === 'student' || audience === 'exam') return '费曼学习法'
  return '西蒙学习法'
}
