import Database from 'better-sqlite3'

const samples = [
  '牛顿第二定律说明力等于质量乘以加速度，是经典力学的基础。',
  '光合作用是绿色植物利用光能把二氧化碳和水合成有机物的过程。',
  '秦始皇统一六国后推行郡县制，统一文字与度量衡。',
  '细胞膜具有选择透过性，能够控制物质进出细胞。',
  '勾股定理指出直角三角形两直角边平方和等于斜边平方。'
]

/**
 * CJK 连续段 → bigram；英文/数字保留整词小写
 * @param {string} text
 * @returns {string}
 */
export function cjkBigram(text) {
  const out = []
  const chars = [...text]
  let i = 0
  while (i < chars.length) {
    const c = chars[i]
    if (/[\u4e00-\u9fff]/.test(c)) {
      let j = i
      while (j < chars.length && /[\u4e00-\u9fff]/.test(chars[j])) j++
      const run = chars.slice(i, j)
      if (run.length === 1) out.push(run[0])
      else {
        for (let k = 0; k < run.length - 1; k++) out.push(run[k] + run[k + 1])
      }
      i = j
    } else if (/[A-Za-z0-9]/.test(c)) {
      let j = i
      while (j < chars.length && /[A-Za-z0-9]/.test(chars[j])) j++
      out.push(chars.slice(i, j).join('').toLowerCase())
      i = j
    } else {
      i++
    }
  }
  return out.join(' ')
}

/**
 * @param {string} name
 * @param {string} createSql
 * @param {(s: string) => string} indexTransform
 * @param {(q: string) => string} queryTransform
 * @returns {void}
 */
function testTokenizer(name, createSql, indexTransform, queryTransform) {
  const db = new Database(':memory:')
  db.exec(createSql)
  const ins = db.prepare('INSERT INTO t_fts(rowid, text) VALUES (?, ?)')
  samples.forEach((s, i) => ins.run(i + 1, indexTransform(s)))

  const queries = ['牛顿', '第二定律', '光合作用', '郡县', '选择透过', '勾股', 'Newton']
  console.log(`\n=== ${name} ===`)
  for (const q of queries) {
    const q2 = queryTransform(q)
    try {
      const rows = db.prepare('SELECT rowid FROM t_fts WHERE t_fts MATCH ?').all(q2)
      console.log(
        q.padEnd(8),
        '->',
        rows.map((r) => r.rowid).join(',') || 'MISS',
        `  [q=${JSON.stringify(q2)}]`
      )
    } catch (e) {
      console.log(q.padEnd(8), 'ERR', e.message)
    }
  }
  db.close()
}

testTokenizer(
  'unicode61 (对照，非定案)',
  `CREATE VIRTUAL TABLE t_fts USING fts5(text, tokenize='unicode61')`,
  (s) => s,
  (q) => `"${q}"`
)

testTokenizer(
  'trigram',
  `CREATE VIRTUAL TABLE t_fts USING fts5(text, tokenize='trigram')`,
  (s) => s,
  (q) => `"${q}"`
)

testTokenizer(
  'A: CJK bigram + unicode61',
  `CREATE VIRTUAL TABLE t_fts USING fts5(text, tokenize='unicode61')`,
  cjkBigram,
  (q) => {
    const grams = cjkBigram(q).split(/\s+/).filter(Boolean)
    return grams.map((g) => `"${g}"`).join(' ')
  }
)

{
  const db = new Database(':memory:')
  db.exec(`CREATE VIRTUAL TABLE t_fts USING fts5(text, tokenize='unicode61')`)
  db.prepare('INSERT INTO t_fts(rowid, text) VALUES (1, ?)').run(
    cjkBigram('使用 API Key 调用 OpenAI 兼容接口完成流式输出。')
  )
  console.log('\n=== 英文混排 (bigram) ===')
  for (const q of ['API', 'OpenAI', '流式', '接口']) {
    const grams = cjkBigram(q)
      .split(/\s+/)
      .filter(Boolean)
      .map((g) => `"${g}"`)
      .join(' ')
    const rows = db.prepare('SELECT rowid FROM t_fts WHERE t_fts MATCH ?').all(grams)
    console.log(q, '->', rows.length ? 'HIT' : 'MISS', grams)
  }
  db.close()
}