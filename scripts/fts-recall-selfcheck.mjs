/**
 * 切片 5 召回自检（不启 Electron）：内存库模拟双写 + scope 过滤 + 完整性。
 * 运行：node scripts/fts-recall-selfcheck.mjs
 */
import Database from 'better-sqlite3'

/**
 * CJK bigram（与 cjkBigram.ts 一致）
 * @param {string} text
 * @returns {string}
 */
function cjkBigram(text) {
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
      else for (let k = 0; k < run.length - 1; k++) out.push(run[k] + run[k + 1])
      i = j
    } else if (/[A-Za-z0-9]/.test(c)) {
      let j = i
      while (j < chars.length && /[A-Za-z0-9]/.test(chars[j])) j++
      out.push(chars.slice(i, j).join('').toLowerCase())
      i = j
    } else i++
  }
  return out.join(' ')
}

/**
 * @param {string} q
 * @returns {string | null}
 */
function toMatch(q) {
  const grams = cjkBigram(q)
    .split(/\s+/)
    .filter(Boolean)
  if (!grams.length) return null
  return grams.map((g) => `"${g}"`).join(' ')
}

const db = new Database(':memory:')
db.exec(`
CREATE TABLE documents (
  id TEXT PRIMARY KEY, file_name TEXT NOT NULL, active_generation INTEGER NOT NULL
);
CREATE TABLE chunks (
  id TEXT PRIMARY KEY, document_id TEXT NOT NULL, chapter_id TEXT,
  index_generation INTEGER NOT NULL, page_start INTEGER, page_end INTEGER,
  text TEXT NOT NULL, published INTEGER NOT NULL
);
CREATE VIRTUAL TABLE chunks_fts USING fts5(
  chunk_id UNINDEXED, document_id UNINDEXED, chapter_id UNINDEXED,
  index_generation UNINDEXED, text, tokenize='unicode61'
);
`)

/** @param {object} chunk @returns {void} */
function upsertFts(chunk) {
  db.prepare(`DELETE FROM chunks_fts WHERE chunk_id=?`).run(chunk.id)
  db.prepare(
    `INSERT INTO chunks_fts(chunk_id,document_id,chapter_id,index_generation,text) VALUES(?,?,?,?,?)`
  ).run(chunk.id, chunk.document_id, chunk.chapter_id ?? '', chunk.index_generation, cjkBigram(chunk.text))
}

db.prepare(`INSERT INTO documents VALUES ('docA','力学.pdf',1),('docB','生物.pdf',1)`).run()

const chunks = [
  {
    id: 'c1',
    document_id: 'docA',
    chapter_id: 'ch1',
    index_generation: 1,
    page_start: 1,
    page_end: 1,
    text: '牛顿第二定律说明力等于质量乘以加速度。',
    published: 1
  },
  {
    id: 'c2',
    document_id: 'docA',
    chapter_id: 'ch2',
    index_generation: 1,
    page_start: 2,
    page_end: 2,
    text: '能量守恒定律是物理学的基本定律之一。',
    published: 1
  },
  {
    id: 'c3',
    document_id: 'docB',
    chapter_id: 'chB',
    index_generation: 1,
    page_start: 1,
    page_end: 1,
    text: '光合作用是绿色植物利用光能合成有机物的过程。',
    published: 1
  },
  {
    id: 'c4',
    document_id: 'docA',
    chapter_id: 'ch1',
    index_generation: 1,
    page_start: 1,
    page_end: 1,
    text: '未发布草稿不应被召回。',
    published: 0
  },
  {
    id: 'c5',
    document_id: 'docA',
    chapter_id: 'ch1',
    index_generation: 0,
    page_start: 1,
    page_end: 1,
    text: '旧代牛顿第二定律残留。',
    published: 1
  }
]

const ins = db.prepare(
  `INSERT INTO chunks VALUES (@id,@document_id,@chapter_id,@index_generation,@page_start,@page_end,@text,@published)`
)
for (const c of chunks) {
  ins.run(c)
  if (c.published === 1 && c.index_generation === 1) upsertFts(c)
}

/**
 * @param {string} match
 * @param {string} [extraSql]
 * @param {unknown[]} [params]
 * @returns {string[]}
 */
function search(match, extraSql = '', params = []) {
  const sql = `
    SELECT c.id FROM chunks_fts
    JOIN chunks c ON c.id = chunks_fts.chunk_id
    JOIN documents d ON d.id = c.document_id
    WHERE chunks_fts MATCH ?
      AND c.published = 1 AND c.index_generation = d.active_generation
      ${extraSql}
    LIMIT 6`
  return db.prepare(sql).all(match, ...params).map((r) => r.id)
}

/**
 * @param {string} name
 * @param {boolean} cond
 * @returns {void}
 */
function assert(name, cond) {
  if (!cond) {
    console.error('FAIL', name)
    process.exitCode = 1
  } else console.log('PASS', name)
}

const mNewton = toMatch('牛顿')
const mPhoto = toMatch('光合作用')
const mForce = toMatch('第二定律')

assert('library 命中牛顿 → c1', search(mNewton).includes('c1'))
assert('library 不命中未发布 c4', !search(mNewton).includes('c4'))
assert('library 不命中旧代 c5', !search(mNewton).includes('c5'))
assert('二字/关键词 第二定律 → c1', search(mForce).includes('c1'))
assert(
  'documents=docA 不命中生物句',
  !search(mPhoto, 'AND c.document_id IN (?)', ['docA']).includes('c3')
)
assert(
  'documents=docB 命中光合',
  search(mPhoto, 'AND c.document_id IN (?)', ['docB']).includes('c3')
)
assert(
  'chapters=ch1 不命中能量守恒 c2',
  !search(toMatch('能量守恒'), 'AND (c.document_id = ? AND c.chapter_id = ?)', [
    'docA',
    'ch1'
  ]).includes('c2')
)

// 扩大一次：ch1 严格无命中 → ch1+ch2（邻章）可命中 c2
assert(
  'chapters 扩大后命中邻章 c2',
  search(toMatch('能量守恒'), 'AND (c.document_id = ? AND c.chapter_id IN (?,?))', [
    'docA',
    'ch1',
    'ch2'
  ]).includes('c2')
)
assert(
  'library 不自动扩大（仍全库规则）',
  search(toMatch('能量守恒')).includes('c2')
)

// remove docA FTS
db.prepare(`DELETE FROM chunks_fts WHERE document_id=?`).run('docA')
db.prepare(`DELETE FROM chunks WHERE document_id=?`).run('docA')
db.prepare(`DELETE FROM documents WHERE id=?`).run('docA')
assert('remove 后牛顿不可召回', search(mNewton).length === 0)
assert('remove 后光合仍在', search(mPhoto).includes('c3'))

// integrity
const pub = new Set(
  db
    .prepare(
      `SELECT c.id FROM chunks c JOIN documents d ON d.id=c.document_id
       WHERE c.published=1 AND c.index_generation=d.active_generation`
    )
    .all()
    .map((r) => r.id)
)
const fts = new Set(db.prepare(`SELECT chunk_id AS id FROM chunks_fts`).all().map((r) => r.id))
assert(
  '集合一致',
  pub.size === fts.size && [...pub].every((id) => fts.has(id))
)

console.log(process.exitCode ? '\n自检有失败' : '\n自检全部通过')
