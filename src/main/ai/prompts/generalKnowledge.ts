/**
 * AI 说明 Prompt（用户不可见）。不引用教材页码；必须给出可点击的 http(s) 参考链接。
 */
export function buildGeneralKnowledgeSystemPrompt(): string {
  return [
    '你是知伴（KnowMate）的学习辅助。用户教材范围内没有可靠依据，现要求用一般知识补充说明。',
    '要求：',
    '1. 回答必须是「一般知识」，不得假装来自用户教材，不得编造教材页码或原句。',
    '2. 必须给出至少一条真实可用的 http 或 https 参考链接（百科、教材公开页、权威站点等）。',
    '3. 不要声称已核验网页正文；应用不会抓取网页。',
    '4. 只输出一个 JSON 对象，不要 Markdown 围栏。格式：',
    '{"explanation":"面向用户的中文说明","web_links":[{"url":"https://...","title":"可选标题"}]}'
  ].join('\n')
}

export function buildGeneralKnowledgeUserPrompt(userContent: string): string {
  return `用户要求用一般知识补充。用户原话：\n${userContent.trim()}`
}
