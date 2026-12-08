/**
 * neighbors.js —— 近邻回声：查无结果时给出最接近的实体叫法与条数。
 *
 * 只在主人侧出口调用（外人侧不扫，避免泄露群外不可见的昵称）。
 * 近邻来源：本机别名单同组词；实体名与查询词双向包含。只回叫法 + 条目数，不带正文 / 会话 id。
 */
import { prepareQuery } from './query.js'

const committed = `f.batchId IN (SELECT batchId FROM ingest_batches WHERE status='committed')`

/**
 * 找与查询接近的实体名及其可见条目数。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} queryText
 * @param {{custom?:object, limit?:number}} [opts]
 * @returns {{name:string, count:number}[]}
 */
export function findNeighbors(db, queryText, opts = {}) {
  const q = prepareQuery(queryText, opts.custom)
  const words = q.contentTerms.filter((t) => t.length >= 2)
  if (words.length === 0) return []

  // 别名单：查询命中某组，整组其他叫法都算近邻。
  const aliasGroups = opts.custom?.aliases ?? []
  const aliasNames = new Set()
  for (const group of aliasGroups) {
    if (group.some((w) => words.includes(w))) group.forEach((x) => aliasNames.add(x))
  }

  const rows = db
    .prepare(
      `SELECT e.normalized AS name, COUNT(DISTINCT e.entryId) AS c
         FROM entities e
         JOIN entries en ON en.entryId = e.entryId
         JOIN frames f ON f.frameId = en.frameId
        WHERE en.tombstone = 0 AND en.textNorm != '' AND ${committed}
        GROUP BY e.normalized`,
    )
    .all()

  const near = []
  for (const r of rows) {
    const name = String(r.name ?? '').trim()
    if (!name) continue
    const byAlias = aliasNames.has(name)
    const bySub = words.some((w) => name.includes(w) || w.includes(name))
    if (byAlias || bySub) near.push({ name, count: Number(r.c) || 0 })
  }
  near.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  return near.slice(0, opts.limit ?? 2)
}

/** 拼近邻回声出口行；无近邻回空串。 */
export function neighborLine(db, queryText, opts) {
  const near = findNeighbors(db, queryText, opts)
  if (near.length === 0) return ''
  const parts = near.map((n) => `「${n.name}」${n.count} 条`)
  return `最接近${parts.join('、')}`
}
