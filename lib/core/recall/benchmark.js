/**
 * benchmark.js —— 召回率基准（Recall@K）：阈值 / 降权 / 泛词表标定前的尺子。
 *
 * 纯函数：喂库与用例，返回逐条位次与命中率；不碰写入、不依赖宿主。
 *
 * 用例两类：
 * - 正例：{ query, match: { sessionId } | { textIncludes }, note?, category? }
 * - 负例（沉默卷）：{ query, negative: true, note?, category? }，不带 match；
 *   验收口径是「召不到，或最高分过不了假命中线」，过线即记一次误召。
 *
 * 正例由人或本机 AI 对照库标注，填进外部 cases 文件；报文只出位次与聚合指标，剥查询句与正例键。
 */

import { search } from './search.js'
import { DEFAULTS } from '../config.js'

/** 判定一条命中是否接近期望条目。 */
export function matches(hit, expect) {
  if (expect.entryId) return hit.entryId === expect.entryId
  if (expect.sessionId) return hit.sessionId === expect.sessionId
  if (expect.textIncludes) return hit.textNorm.includes(expect.textIncludes)
  return false
}

/**
 * 归一 / 校验一批用例：兼容裸数组或 `{ cases: [...] }`。
 * 正例须带匹配键（sessionId / textIncludes）；负例带 `negative: true`。其余非法条丢弃。
 * @param {Array|{cases:Array}} input
 */
export function normalizeCases(input) {
  const list = Array.isArray(input) ? input : input?.cases ?? []
  return list
    .filter((c) => c && typeof c.query === 'string' && c.query.trim())
    .filter((c) => Boolean(c.negative === true) || c.match?.sessionId || c.match?.textIncludes)
    .map((c) => ({
      query: c.query.trim(),
      match: c.negative === true ? null : c.match,
      note: String(c.note ?? ''),
      category: String(c.category ?? '未分类').trim() || '未分类',
      negative: c.negative === true,
    }))
}

/** 假命中线：负例最高分 ≥ 此线记误召。缺省沿用正例门槛 minScore；待正负题分布标定后可独立成档。 */
function falseHitFloor(options) {
  return options.negFloor ?? options.minScore ?? DEFAULTS.relevance.minScore
}

/**
 * 跑一批基准用例。
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {Array<{query:string, match:object|null, note?:string, category?:string, negative?:boolean}>} cases
 * @param {object} [options] 透传 search（features / minScore / cwd 等）；negFloor 可单独给负例假命中线
 */
export function runBenchmark(database, cases, options = {}) {
  const floor = falseHitFloor(options)
  return cases.map((c) => {
    const result = search(database, c.query, options)
    const topScore = result.topScore ?? null
    const candidateCount = result.totalCandidates ?? 0

    if (c.negative) {
      const passedFloor = topScore != null && topScore >= floor
      return {
        query: c.query,
        note: c.note,
        category: c.category,
        negative: true,
        rank: null,
        hit: false,
        candidateCount,
        topScore,
        passedFloor,
      }
    }

    const rank = result.hits.findIndex((h) => matches(h, c.match))
    return {
      query: c.query,
      note: c.note,
      category: c.category,
      negative: false,
      rank: rank === -1 ? null : rank + 1,
      hit: rank !== -1,
      candidateCount,
      topScore,
      passedFloor: false,
    }
  })
}

/** Recall@K：期望条目进前 K 的用例占比（只算正例）。 */
export function recallAtK(results, k = 3) {
  const pos = results.filter((r) => !r.negative)
  if (pos.length === 0) return 0
  const hit = pos.filter((r) => r.rank !== null && r.rank <= k).length
  return hit / pos.length
}

/** 位次分布（只算正例）。 */
function rankDist(pos) {
  const dist = { top1: 0, top2: 0, top3: 0, top4: 0, top5: 0, after5: 0, miss: 0 }
  for (const r of pos) {
    if (r.rank == null) dist.miss += 1
    else if (r.rank <= 5) dist[`top${r.rank}`] += 1
    else dist.after5 += 1
  }
  return dist
}

/** 一组正例的 Recall@K 与位次分布。 */
function summarizePos(pos, ks) {
  const total = pos.length
  const recall = {}
  for (const k of ks) recall[`@${k}`] = total ? Number((pos.filter((r) => r.rank !== null && r.rank <= k).length / total).toFixed(4)) : 0
  return { total, recall, dist: rankDist(pos) }
}

/** 一组负例的沉默 / 误召统计。 */
function summarizeNeg(neg) {
  const total = neg.length
  const falseHit = neg.filter((r) => r.passedFloor).length
  const topScores = neg.map((r) => r.topScore).filter((v) => v != null)
  return {
    total,
    falseHit,
    silent: total - falseHit,
    topScoreMax: topScores.length ? Number(Math.max(...topScores).toFixed(4)) : null,
  }
}

/**
 * 多档聚合：正例 Recall@1/3/5 与位次分布；负例沉默 / 误召；按 category 分组拆解。
 * @param {Array} results runBenchmark 结果
 * @param {number[]} ks 要统计的档位
 */
export function summarize(results, ks = [1, 3, 5]) {
  const pos = results.filter((r) => !r.negative)
  const neg = results.filter((r) => r.negative)
  const posSummary = summarizePos(pos, ks)

  const byCategory = {}
  for (const r of results) {
    const cat = r.category ?? '未分类'
    if (!byCategory[cat]) byCategory[cat] = { pos: [], neg: [] }
    byCategory[cat][r.negative ? 'neg' : 'pos'].push(r)
  }
  const categoryOut = {}
  for (const [cat, group] of Object.entries(byCategory)) {
    categoryOut[cat] = {
      ...summarizePos(group.pos, ks),
      negative: summarizeNeg(group.neg),
    }
  }

  return {
    ...posSummary,
    negative: summarizeNeg(neg),
    byCategory: categoryOut,
  }
}

/**
 * 构造脱敏报文：只出序号 / 位次 / 命中与聚合指标，剥查询句、备注、正例匹配键。
 * 类别名属本机对照信息，报文里按 catN 序号带出，不保留明文类别。
 * @param {Array} results runBenchmark 结果
 * @param {{env?:object}} [meta] 可选库画像（条目数等计数，不含身份）
 */
export function buildReport(results, meta = {}) {
  const totals = summarize(results)
  const byCategory = {}
  let ci = 0
  for (const group of Object.values(totals.byCategory)) {
    byCategory[`cat${ci++}`] = group
  }
  return {
    schema: 'xinhai-benchmark-report/1',
    exportedAt: new Date().toISOString(),
    env: meta.env ?? {},
    totals: { ...totals, byCategory },
    cases: results.map((r, i) => ({
      index: i + 1,
      rank: r.rank,
      hit: r.hit,
      negative: !!r.negative,
      passedFloor: !!r.passedFloor,
    })),
    privacy:
      '本报文只含基准命中位次、误召标记与聚合指标，不含查询原句、记忆正文、会话 id、目录路径与明文类别名；正例匹配键不随报文带出。',
  }
}
