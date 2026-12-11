/**
 * search.js —— 倒排召回 + 多线索打分 + 门槛过滤 + 排序（T5）。
 *
 * 候选只查心海自建帧库；本体 events 不进候选集（D1c）。只查 committed 批次（O-16），
 * 墓碑条目自过滤（B4）。空结果按 O-8 放宽门槛二次召回一次；再空返回空，由动作面降级。
 */

import { prepareQuery } from './query.js'
import { scoreCandidate } from './score.js'
import { recallBoostMap } from './recall.js'
import { collapseClusters } from './cluster.js'
import { isStopSingle } from './pairs.js'
import { buildCwdClause } from '../ingest/normalize.js'
import { readLibraryMeta, aggregateLibraryStats } from '../meta.js'
import { ALL_FEATURES_ON, DEFAULTS } from '../config.js'

const placeholders = (n) => Array(n).fill('?').join(',')

/** 解析落库的号数组 JSON；坏件 / 空值回空数组，不阻断召回。 */
function parseIdList(raw) {
  if (Array.isArray(raw)) return [...new Set(raw.map((x) => String(x ?? '').trim()).filter(Boolean))]
  if (!raw) return []
  try {
    const arr = JSON.parse(String(raw))
    return Array.isArray(arr) ? [...new Set(arr.map((x) => String(x ?? '').trim()).filter(Boolean))] : []
  } catch {
    return []
  }
}

/** 算库统计：条目总数、平均长度、查询词 df → idf。N/avgLen 优先读 meta 缓存，失效回退聚合。 */
function libraryStats(db, terms) {
  const cached = readLibraryMeta(db)
  const { N, avgLen } = cached ?? aggregateLibraryStats(db)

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
  if (filters.scene) {
    where.push('f.scene = ?')
    params.push(filters.scene)
  }
  if (filters.identities && filters.identities.length > 0) {
    where.push(`e.identity IN (${placeholders(filters.identities.length)})`)
    params.push(...filters.identities)
  }
  if (filters.visibleSession) {
    where.push('e.sessionId = ?')
    params.push(filters.visibleSession)
  }
  if (filters.requireCwd) {
    where.push("f.cwd != ''")
  }
  const cwdScope = buildCwdClause(filters.cwd, filters.cwdPrefixes)
  if (cwdScope.clause) {
    where.push(cwdScope.clause)
    params.push(...cwdScope.params)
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
              e.userId, e.mentionedUserIds,
              e.date, e.ts, e.chars, e.textNorm, e.hasThinking, e.thinkingChars, e.clusterId,
              f.firstSentence, f.title, f.scene, f.cwd, t.term, t.tf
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
        userId: String(r.userId ?? '').trim(),
        mentionedUserIds: parseIdList(r.mentionedUserIds),
        date: r.date,
        ts: r.ts,
        chars: r.chars,
        textNorm: r.textNorm,
        firstSentence: r.firstSentence ?? '',
        title: r.title ?? '',
        scene: r.scene ?? '',
        cwd: r.cwd ?? '',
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
 * @param {{limit?:number, offset?:number, minScore?:number, session?:string, since?:string, until?:string, satK?:number,
 *   bm25?:{k1?:number,b?:number}, fusion?:object, identity?:object}} [options]
 */
export function search(db, queryText, options = {}) {
  const t0 = Date.now()
  // 打分 / 折叠开关缺省全开（内核直调兼容）；运行时由适配层传入默认全关的 features。
  const f = options.features ?? ALL_FEATURES_ON
  const query = prepareQuery(queryText, options.custom, { dropCoveredSingle: f.dropCoveredSingleEnabled })
  // 纯代词 / 无实词查询不产生候选；同义与翻转扩展只在实词召回后作打分加权，不单独开召回。
  if (query.contentTerms.length === 0) {
    return {
      hits: [], total: 0, totalCandidates: 0, relaxed: false, topScore: null, tailScore: null,
      timings: { query: Date.now() - t0, recall: 0, stats: 0, features: 0, score: 0, rank: 0 },
    }
  }

  const weightedTerms = [
    ...query.contentTerms.map((term) => ({ term, weight: 1, kind: 'content' })),
    ...query.expansions,
  ]
  const recallTerms = [
    ...query.contentTerms,
    ...query.expansions.filter((e) => e.kind === 'synonym' || e.kind === 'alias' || e.kind === 'context').map((e) => e.term),
  ]
  const filters = {
    session: options.session,
    scene: options.scene,
    cwd: options.cwd,
    cwdPrefixes: options.cwdPrefixes,
    identities: options.identities,
    visibleSession: options.visibleSession,
    requireCwd: options.requireCwd,
    since: options.since,
    until: options.until,
  }

  // 查询不含双字实词（纯单字）时，允许非停用单字单独成立；否则单字重合不单独召回。
  const allowSingle = !query.contentTerms.some((t) => t.length > 1)
  const tQuery = Date.now() - t0

  const t1 = Date.now()
  const candidates = recallCandidates(db, recallTerms, filters, allowSingle)
  const tRecall = Date.now() - t1

  const t2 = Date.now()
  const stats = libraryStats(db, recallTerms)
  const tStats = Date.now() - t2

  // O-14 实体集合：批量载入候选条目实体，供打分实体命中分量（只抬权，不单独开召回）。
  // entityBoostEnabled 关：不载入实体，打分实体分量置 0。
  const t3 = Date.now()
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

  // 三元组预存集合：批量载入候选条目入库时算好的 trigram 集合；查时读现成，不再每条候选翻正文现算。
  // 预存缺失（存量未回填）留 null，打分侧回退按正文现算兜底，结果等价。
  const triMap = new Map()
  if (candidates.length > 0) {
    const ids = candidates.map((c) => c.entryId)
    const tris = db
      .prepare(`SELECT entryId, term FROM trigrams WHERE entryId IN (${placeholders(ids.length)})`)
      .all(...ids)
    for (const r of tris) {
      let s = triMap.get(r.entryId)
      if (!s) { s = new Set(); triMap.set(r.entryId, s) }
      s.add(r.term)
    }
  }
  for (const c of candidates) c.triSet = triMap.has(c.entryId) ? triMap.get(c.entryId) : null

  // B1 复现回声：窗口内被反复调取的条目抬一点软权重，不硬过滤。recallBoostEnabled 关则不叠回声。
  // 批量一次取回窗口内次数，避免逐条 COUNT。
  const recallOpts = options.recall ?? { tauDays: 14, windowTau: 3 }
  const boostMap = f.recallBoostEnabled
    ? recallBoostMap(db, 'entry', candidates.map((c) => c.entryId), recallOpts)
    : new Map()
  for (const cand of candidates) cand.recallBoost = boostMap.get(cand.entryId) ?? 0
  const tFeatures = Date.now() - t3

  const minScore = options.minScore ?? DEFAULTS.relevance.minScore
  const relaxFactor = options.relaxFactor ?? DEFAULTS.relevance.relaxFactor
  // 先算一份分数；门槛为空走放宽轮时复用同一批分数，不重复打分。
  const t4 = Date.now()
  const scoredAll = candidates.map((cand) =>
    scoreCandidate(cand, query, stats, {
      satK: options.satK,
      features: f,
      bm25: options.bm25,
      fusion: options.fusion,
      identity: options.identity,
      demoteLambda: options.demoteLambda,
      phraseIdfFloor: options.phraseIdfFloor,
      tagIdfFloor: options.tagIdfFloor,
    }),
  )
  const tScore = Date.now() - t4

  const t5 = Date.now()
  // X1：门槛与排序统一到同一套归一融合分（score），被实体 / 首句 / 覆盖抬分的条目不再在 BM25 门槛被滤掉。
  let scored = scoredAll.filter((s) => s.score >= minScore)
  let relaxed = false

  // O-8 两级回退：首轮到门槛为空，放宽门槛二次召回一次。
  if (scored.length === 0 && candidates.length > 0) {
    scored = scoredAll.filter((s) => s.score >= minScore * relaxFactor)
    relaxed = true
  }

  scored.sort((a, b) => b.score - a.score || b.ts - a.ts)

  const byId = new Map(candidates.map((c) => [c.entryId, c]))
  for (const s of scored) s.clusterId = byId.get(s.entryId)?.clusterId

  // O-7 同簇折叠：同会话正文完全相同（clusterId 相同）的候选只保留最高分代表，
  // 代表挂 clusterSize（本次命中集内同簇条数）；无簇条目各自成组。折叠在分页前做，避免同簇挤一页。
  // clusterEnabled 关：不折叠，条目各自成组、不挂 clusterSize。
  const collapsed = f.clusterEnabled ? collapseClusters(scored) : [...scored]
  collapsed.sort((a, b) => b.score - a.score || b.ts - a.ts)

  // 整批最高词覆盖：折叠全批（非当前页）上取，供动作面整批判弱；纯单字查询 cover 记 1，不打折。
  const maxCover = collapsed.reduce((m, c) => Math.max(m, c.cover ?? 1), 0)

  const offset = options.offset ?? 0
  const limit = options.limit ?? 20
  const page = collapsed.slice(offset, offset + limit)

  // 把分量并回条目投影，供动作面出口组装。
  const hits = page.map((s) => ({ ...byId.get(s.entryId), ...s }))
  const tRank = Date.now() - t5

  // 离线诊断内参（默认不带出）：候选池 id、门槛前打分全集、折叠后 id 序，供只读分桶定位召回/门槛/排序责任。
  const internals = options.debugInternals
    ? {
        candidateIds: candidates.map((c) => c.entryId),
        scoredAll: scoredAll.map((s) => ({ entryId: s.entryId, score: s.score, cover: s.cover ?? 1, queryTermN: s.queryTermN ?? 0, clusterId: s.clusterId })),
        collapsedIds: collapsed.map((c) => c.entryId),
        relaxedThreshold: minScore * relaxFactor,
        minScore,
      }
    : undefined

  return {
    hits,
    total: collapsed.length,
    totalCandidates: candidates.length,
    relaxed,
    topScore: collapsed[0]?.score,
    tailScore: collapsed[collapsed.length - 1]?.score,
    maxCover,
    internals,
    query: {
      terms: query.contentTerms,
      expansions: query.expansions.map((e) => ({ term: e.term, kind: e.kind })),
    },
    timings: { query: tQuery, recall: tRecall, stats: tStats, features: tFeatures, score: tScore, rank: tRank },
  }
}
