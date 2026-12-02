/**
 * 方案 A：检测「明确要求一般知识」意图（启发式，可调）。
 * 须与上一轮助手 result_type=insufficient 联用（见 LearningOrchestrator）。
 */
const PATTERNS: RegExp[] = [
  /用一般知识/,
  /一般知识(说说|补充|回答|讲讲)?/,
  /结合网络/,
  /网上(查|搜|说说|讲)/,
  /不(查|看|用)教材/,
  /不依据教材/,
  /AI\s*说明/,
  /随便(讲|说)讲?(一下|讲)?/
]

export function isGeneralKnowledgeIntent(text: string): boolean {
  const t = text.trim()
  if (!t) return false
  return PATTERNS.some((re) => re.test(t))
}
