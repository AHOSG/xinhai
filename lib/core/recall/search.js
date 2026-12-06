/**
 * search.js —— 倒排召回 + 多线索打分 + 门槛过滤 + 排序（T5）。
 *
 * 候选只查心海自建帧库；本体 events 不进候选集（D1c）。只查 committed 批次（O-16），
 * 墓碑条目自过滤（B4）。空结果按 O-8 放宽门槛二次召回一次；再空返回空，由动作面降级。
 */

import { prepareQuery } from './query.js'
import { scoreCandidate } from './score.js'
import { recallBoost } from './recall.js'
import { isStopSingle } from './pairs.js'
import { normalizeCwd } from '../ingest/normalize.js'
import { ALL_FEATURES_ON } from '../config.js'

const placeholders = (n) => Array(n).fill('?').join(',')

/** 算库统计：条目总数、平均长度、查询词 df → idf。 */
function libraryStats(db, terms) {
  const nRow = db.prepare("SELECT COUNT(*) c FROM entries WHERE textNorm != ''").get()
  const N = Math.max(1, nRow.c)
  const avgRow = db.prepare("SELECT AVG(chars) a FROM entries WHERE textNorm != ''").get()
  const avgLen = Math.max(1, avgRow.a ?? 1)

  const idf = new Map()
  if (terms.length > 0) {
    const dfRows = db
      .prepare(`SELECT term, COUNT(DISTINCT entryId) df FROM terms WHERE term IN (${placeholders(terms.length)}) GROUP BY term`)
      .all(...terms)
    for (const r of dfRows) {
      idf.set(r.term, Math.log(1 + (N - r.df + 0.5) / (r.df + 0.5)))
    }
  }
  return { N, avgLen, idf }
}

/**
 * 召回候选条目投影，按条目聚合 tfMap。
 * 多字查询：候选须有双字 / 拉丁主命中，单字重合不单独成立（防小库 idf 失真误召）；
 * 纯单字查询（allowSingle）：非停用单字命中即可成立。
 */
function recallCandidates(db, contentTerms, filters, allowSingle) {
  const terms = [...new Set(contentTerms)]
  if (terms.length === 0) return []

  const where = [
    'e.tombstone = 0',
    "e.textNorm != ''",
    "f.batchId IN (SELECT batchId FROM ingest_batches WHERE status='committed')",
    `t.term IN (${placeholders(terms.length)})`,
  ]
  const params = [...terms]

  if (filters.session) {
    where.push('e.sessionId = ?')
    params.push(filters.session)
  }
  if (filters.cwd) {
    where.push('f.cwd = ?')
    params.push(normalizeCwd(filters.cwd))
  }
  if (filters.since) {
    where.push('e.date >= ?')
    params.push(filters.since)
  }
  if (filters.until) {
    where.push('e.date <= ?')
    params.push(filters.until)
  }

  const rows = db
    .prepare(
      `SELECT e.entryId, e.frameId, e.sessionId, e.role, e.identity, e.sourceKind,
              e.date, e.ts, e.chars, e.textNorm, e.hasThinking, e.thinkingChars, e.clusterId,
              f.firstSentence, f.title, f.scene, t.term, t.tf
         FROM entries e
         JOIN frames f ON f.frameId = e.frameId
         JOIN terms t ON t.entryId = e.entryId
         WHERE ${where.join(' AND ')}`,
    )
    .all(...params)

  const byEntry = new Map()
  for (const r of rows) {
    let cand = byEntry.get(r.entryId)
    if (!cand) {
      cand = {
        entryId: r.entryId,
        frameId: r.frameId,
        sessionId: r.sessionId,
        role: r.role,
        identity: r.identity,
        sourceKind: r.sourceKind,
        date: r.date,
        ts: r.ts,
        chars: r.chars,
        textNorm: r.textNorm,
        firstSentence: r.firstSentence ?? '',
        title: r.title ?? '',
        scene: r.scene ?? '',
        hasThinking: r.hasThinking,
        thinkingChars: r.thinkingChars,
        clusterId: r.clusterId,
        tfMap: new Map(),
        hitContent: false,
        hitSingle: false,
        recallBoost: 0,
      }
      byEntry.set(r.entryId, cand)
    }
    cand.tfMap.set(r.term, (cand.tfMap.get(r.term) ?? 0) + r.tf)
    if (r.term.length > 1) cand.hitContent = true
    else if (!isStopSingle(r.term)) cand.hitSingle = true
  }
  return [...byEntry.values()].filter((cand) => cand.hitContent || (allowSingle && cand.hitSingle))
}

/**
 * 检索主入口。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} queryText
 * @param {{limit?:number, offset?:number, minScore?:number, session?:string, since?:string, until?:string, satK?:number}} [options]
 */
export function search(db, queryText, options = {}) {
  const query = prepareQuery(queryText)
  // 打分 / 折叠开关缺省全开（内核直调兼容）；运行时由适配层传入默认全关的 features。
  const f = options.features ?? ALL_FEATURES_ON
  // 纯代词 / 无实词查询不产生候选；同义与翻转扩展只在实词召回后作打分加权，不单独开召回。
  if (query.contentTerms.length === 0) {
    return { hits: [], total: 0, totalCandidates: 0, relaxed: false }
  }

  const weightedTerms = [
    ...query.contentTerms.map((term) => ({ term, weight: 1, kind: 'content' })),
    ...query.expansions,
  ]
  const recallTerms = [
    ...query.contentTerms,
    ...query.expansions.filter((e) => e.kind === 'synonym').map((e) => e.term),
  ]
  const filters = {
    session: options.session,
    cwd: options.cwd,
    since: options.since,
    until: options.until,
  }

  // 查询不含双字实词（纯单字）时，允许非停用单字单独成立；否则单字重合不单独召回。
  const allowSingle = !query.contentTerms.some((t) => t.length > 1)
  const candidates = recallCandidates(db, recallTerms, filters, allowSingle)
  const stats = libraryStats(db, recallTerms)

  // O-14 实体集合：批量载入候选条目实体，供打分实体命中分量（只抬权，不单独开召回）。
  // entityBoostEnabled 关：不载入实体，打分实体分量置 0。
  const entityMap = new Map()
  if (f.entityBoostEnabled && candidates.length > 0) {
    const ids = candidates.map((c) => c.entryId)
    const ents = db
      .prepare(`SELECT entryId, normalized FROM entities WHERE entryId IN (${placeholders(ids.length)})`)
      .all(...ids)
    for (const r of ents) {
      let s = entityMap.get(r.entryId)
      if (!s) { s = new Set(); entityMap.set(r.entryId, s) }
      s.add(r.normalized)
    }
  }
  for (const c of candidates) c.entitySet = entityMap.get(c.entryId) ?? new Set()

  // B1 复现回声：窗口内被反复调取的条目抬一点软权重，不硬过滤。recallBoostEnabled 关则不叠回声。
  const recallOpts = options.recall ?? { tauDays: 14, windowTau: 3 }
  for (const cand of candidates) {
    cand.recallBoost = f.recallBoostEnabled ? recallBoost(db, 'entry', cand.entryId, recallOpts) : 0
  }

  const minScore = options.minScore ?? 0.12
  const scoreAll = () =>
    candidates.map((cand) => scoreCandidate(cand, query, stats, { satK: options.satK, features: f }))

  let scored = scoreAll().filter((s) => s.relevance >= minScore)
  let relaxed = false

  // O-8 两级回退：首轮到门槛为空，放宽门槛二次召回一次。
  if (scored.length === 0 && candidates.length > 0) {
    scored = scoreAll().filter((s) => s.relevance >= minScore * 0.6)
    relaxed = true
  }

  scored.sort((a, b) => b.score - a.score || b.ts - a.ts)

  const byId = new Map(candidates.map((c) => [c.entryId, c]))

  // O-7 同簇折叠：同会话正文完全相同（clusterId 相同）的候选只保留最高分代表，
  // 代表挂 clusterSize（本次命中集内同簇条数）；无簇条目各自成组。折叠在分页前做，避免同簇挤一页。
  // clusterEnabled 关：不折叠，条目各自成组、不挂 clusterSize。
  const collapsed = []
  if (f.clusterEnabled) {
    const groups = new Map()
    for (const s of scored) {
      const cid = byId.get(s.entryId)?.clusterId
      const key = cid ?? `__${s.entryId}`
      const g = groups.get(key)
      if (g) g.push(s)
      else groups.set(key, [s])
    }
    for (const g of groups.values()) {
      if (g.length > 1) g[0].clusterSize = g.length
      collapsed.push(g[0])
    }
  } else {
    for (const s of scored) collapsed.push(s)
  }
  collapsed.sort((a, b) => b.score - a.score || b.ts - a.ts)

  const offset = options.offset ?? 0
  const limit = options.limit ?? 20
  const page = collapsed.slice(offset, offset + limit)

  // 把分量并回条目投影，供动作面出口组装。
  const hits = page.map((s) => ({ ...byId.get(s.entryId), ...s }))

  return { hits, total: collapsed.length, totalCandidates: candidates.length, relaxed }
}
