/**
 * 中文 FTS 方案 A（TECH_STACK §7.3）：
 * - 连续汉字 → 邻接 bigram；单字单独成 token
 * - [A-Za-z0-9]+ → 整词小写
 * - 其余标点空白丢弃
 * 入库与查询必须使用同一函数。
 */
export function cjkBigram(text: string): string {
  const out: string[] = []
  const chars = [...text]
  let i = 0
  while (i < chars.length) {
    const c = chars[i]!
    if (/[\u4e00-\u9fff]/.test(c)) {
      let j = i
      while (j < chars.length && /[\u4e00-\u9fff]/.test(chars[j]!)) j++
      const run = chars.slice(i, j)
      if (run.length === 1) {
        out.push(run[0]!)
      } else {
        for (let k = 0; k < run.length - 1; k++) {
          out.push(run[k]! + run[k + 1]!)
        }
      }
      i = j
    } else if (/[A-Za-z0-9]/.test(c)) {
      let j = i
      while (j < chars.length && /[A-Za-z0-9]/.test(chars[j]!)) j++
      out.push(chars.slice(i, j).join('').toLowerCase())
      i = j
    } else {
      i++
    }
  }
  return out.join(' ')
}

/** 将 bigram 串转为 FTS5 MATCH 表达式（各 token AND） */
export function bigramToMatchQuery(bigramText: string): string | null {
  const tokens = bigramText
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
  if (!tokens.length) return null
  return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' ')
}

export function queryToMatch(query: string): string | null {
  return bigramToMatchQuery(cjkBigram(query))
}

/** 教材内「扩大一次」用：bigram token 以 OR 连接（仍受 scope SQL 约束） */
export function queryToMatchRelaxed(query: string): string | null {
  const tokens = cjkBigram(query)
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
  if (!tokens.length) return null
  return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ')
}
