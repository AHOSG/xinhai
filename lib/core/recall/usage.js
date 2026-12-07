/**
 * usage.js —— 标定用动作样本（脱敏骨架）与导出报文。
 *
 * 边界（隐私优先）：
 * - 本地记账只落数字与结构：词数 / 去重词长 / 命中数 / 候选数 / 前 3 分数与覆盖率 / 点开位次 / 耗时。
 * - 不存查询原句、正文、entryId、sessionId、cwd、昵称、思考内容；entryId→位次映射只留进程内存，不落库。
 * - visitor_id 为首启随机匿名 id，不可逆推身份；清库即清。
 * - 双字词项默认不入库；仅 exportTerms 开时随样本落，导出报文才带。
 * - 导出只读聚合，不联网、不自动上报；报文由主人侧动作生成，自行决定是否发出。
 */

import { randomUUID } from 'node:crypto'
import { prepareQuery } from './query.js'

/** 同一换词序列的时间窗：窗内连续 find 归同一 trace，超窗开新 trace。 */
const TRACE_WINDOW_MS = 10 * 60 * 1000

/** 进程内最近一次 find 的 entryId→位次映射；不落库，进程重启即失，仅用于 read 回挂位次。 */
const lastFind = { entryRank: new Map(), traceId: null, at: 0 }

/** 读 / 首启写匿名 visitor id；meta 缺表或失败退化为固定匿名串，不阻断主流程。 */
export function getVisitorId(db) {
  try {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get('visitor_id')
    if (row?.value) return row.value
    const id = randomUUID()
    db.prepare(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run('visitor_id', id)
    return id
  } catch {
    return 'anon'
  }
}

/** 取上一条 find 样本，用于续接换词轨迹。 */
function lastFindSample(db) {
  try {
    return db.prepare("SELECT id, trace_id, round, at FROM usage_samples WHERE action = 'find' ORDER BY id DESC LIMIT 1").get()
  } catch {
    return null
  }
}

/**
 * 记一次 find 骨架样本。
 * @param {object} db
 * @param {{query:string, hits:Array, total:number, totalCandidates:number, latencyMs:number, exportTerms:boolean}} opts
 * @returns {number|null} 样本 id（记账关或失败返回 null）
 */
export function recordFindSample(db, { query, hits, total, totalCandidates, latencyMs, exportTerms }) {
  let queryTerms = []
  try {
    const prepared = prepareQuery(query)
    queryTerms = prepared.contentTerms.filter((t) => t.length >= 2)
  } catch {
    queryTerms = []
  }
  const termCount = queryTerms.length
  const uniqueLen = new Set(queryTerms).size

  const top3 = hits.slice(0, 3).map((h, i) => ({
    rank: i + 1,
    score: Number(h.score?.toFixed(3) ?? 0),
    cover: Number((h.cover ?? 0).toFixed(3)),
  }))

  const prev = lastFindSample(db)
  const now = Date.now()
  let traceId
  let round = 1
  if (prev && now - Number(prev.at ?? 0) <= TRACE_WINDOW_MS) {
    traceId = prev.trace_id
    round = Number(prev.round ?? 0) + 1
  } else {
    traceId = randomUUID()
  }

  let termsJson = null
  if (exportTerms) termsJson = JSON.stringify(queryTerms)

  let sampleId = null
  try {
    const res = db.prepare(
      `INSERT INTO usage_samples
        (at, visitor_id, trace_id, round, action, term_count, unique_len, hit_count, candidate_k, top3, open_rank, latency_ms, terms)
       VALUES (?, ?, ?, ?, 'find', ?, ?, ?, ?, ?, NULL, ?, ?)`,
    ).run(
      now,
      getVisitorId(db),
      traceId,
      round,
      termCount,
      uniqueLen,
      total ?? hits.length,
      totalCandidates ?? total ?? hits.length,
      JSON.stringify(top3),
      Number(latencyMs) || 0,
      termsJson,
    )
    sampleId = Number(res.lastInsertRowid)
  } catch {
    return null
  }

  // 进程内记 entryId→位次，供 read 回挂；不落库。
  lastFind.entryRank = new Map(hits.map((h, i) => [h.entryId, i + 1]))
  lastFind.traceId = traceId
  lastFind.at = now
  return sampleId
}

/** read 回挂最近一次 find 的点开位次；查不到进程内映射则不记。 */
export function attachReadRank(db, entryId) {
  const rank = lastFind.entryRank.get(entryId)
  if (!rank) return
  try {
    const row = db
      .prepare("SELECT id FROM usage_samples WHERE action = 'find' AND open_rank IS NULL ORDER BY id DESC LIMIT 1")
      .get()
    if (!row) return
    db.prepare('UPDATE usage_samples SET open_rank = ? WHERE id = ?').run(rank, row.id)
  } catch {
    /* 回挂失败不阻断 read */
  }
}

/** 库规模画像（不含任何正文 / 身份）。 */
function libraryProfile(db) {
  try {
    const entries = db.prepare("SELECT COUNT(*) c FROM entries WHERE tombstone = 0 AND textNorm != ''").get()?.c ?? 0
    const sessions = db.prepare('SELECT COUNT(DISTINCT sessionId) c FROM frames').get()?.c ?? 0
    const span = db.prepare('SELECT MIN(date) f, MAX(date) t FROM entries').get() ?? {}
    return {
      entries: Number(entries) || 0,
      sessions: Number(sessions) || 0,
      dateFrom: span.f ?? null,
      dateTo: span.t ?? null,
    }
  } catch {
    return { entries: 0, sessions: 0, dateFrom: null, dateTo: null }
  }
}

/**
 * 聚合导出报文（脱敏）。不读 query_log 原句，不带出 entryId / sessionId / cwd / 昵称。
 * @param {object} db
 * @param {{exportTerms?:boolean}} opts
 */
export function buildReport(db, { exportTerms = false } = {}) {
  let rows = []
  try {
    rows = db.prepare('SELECT * FROM usage_samples ORDER BY at ASC, id ASC').all()
  } catch {
    rows = []
  }

  const traces = new Map()
  for (const r of rows) {
    let top3 = []
    try {
      top3 = JSON.parse(r.top3 ?? '[]')
    } catch {
      top3 = []
    }
    const round = {
      round: Number(r.round) || 1,
      termCount: Number(r.term_count) || 0,
      uniqueLen: Number(r.unique_len) || 0,
      hitCount: Number(r.hit_count) || 0,
      candidateK: Number(r.candidate_k) || 0,
      top3,
      openRank: r.open_rank == null ? null : Number(r.open_rank),
      latencyMs: Number(r.latency_ms) || 0,
    }
    if (exportTerms && r.terms) {
      try {
        round.terms = JSON.parse(r.terms)
      } catch {
        /* 词项解析失败省略 */
      }
    }
    const list = traces.get(r.trace_id) ?? []
    list.push(round)
    traces.set(r.trace_id, list)
  }

  return {
    schema: 'xinhai-usage-report/1',
    exportedAt: new Date().toISOString(),
    visitorId: getVisitorId(db),
    env: libraryProfile(db),
    traces: [...traces.entries()].map(([traceId, rounds]) => ({ traceId, rounds })),
    privacy:
      '本报文只含标定用数字与结构，不含查询原句、记忆正文、条目 id、会话 id、目录路径与昵称；visitor_id 为随机匿名标识，不可逆推身份。词项默认不带出，仅在导出方显式开启时附双字词。',
  }
}
