/**
 * score.js —— 多线索打分（A2/A3/A4/A5/A8/O-14/O-15/O-17）。
 *
 * 各分量分列计算、分开标定权重再融合，不混成一个总分；复现回声分量由 T7 接入，
 * 首版默认 0。时间衰减 / 复现衰减只作软重排压力，不硬过滤（O-17）。
 */

import { trigrams } from './query.js'
import { ALL_FEATURES_ON } from '../config.js'

const K1 = 1.5
const B = 0.75

/** 身份类型权重（A8 / B2）：首版平权起步，真机分布出来后再标定。 */
export const IDENTITY_WEIGHT = {
  owner: 1.0,
  heard: 0.95,
  model: 0.85,
  auto: 0.6,
  plugin: 0.6,
  unknown: 0.8,
}

/** 分量融合权重（起步值，待标定）。 */
export const FUSION = {
  trigram: 0.2,
  tag: 0.4,
  identity: 1.0,
  recall: 1.0,
  entity: 0.8,
}

/** BM25 词面主分。 */
function bm25(cand, weightedTerms, stats) {
  const { N, avgLen, idf } = stats
  const normLen = 1 - B + B * (Math.max(1, cand.chars) / Math.max(1, avgLen))
  let score = 0
  const seen = new Set()
  for (const { term, weight } of weightedTerms) {
    if (seen.has(term)) continue
    seen.add(term)
    const tf0 = cand.tfMap.get(term) ?? 0
    if (!tf0) continue
    const tf = tf0 * weight
    const idfV = idf.get(term) ?? 0
    const denom = tf + K1 * normLen
    score += idfV * ((tf * (K1 + 1)) / denom)
  }
  return score
}

/** trigram 字符覆盖度（分母是查询，不是正文）。 */
function trigramCoverage(text, queryNorm) {
  const qSet = trigrams(queryNorm)
  if (qSet.size === 0) return 0
  const cSet = trigrams(text)
  let hit = 0
  for (const g of qSet) if (cSet.has(g)) hit++
  return hit / qSet.size
}

/** 标签 / 首句命中分量（A3 起步：首句位置先给加权；tags / topic 列落库后再接）。 */
function tagScore(cand, queryTerms) {
  if (!cand.firstSentence) return 0
  const first = cand.firstSentence.toLowerCase()
  let hit = 0
  for (const { term } of queryTerms) {
    if (first.includes(term)) hit++
  }
  return hit
}

/** 实体命中分量（O-14）：查询实词命中条目实体名；精确匹配或双向包含，命中数封顶 2。 */
function entityHit(cand, query) {
  const set = cand.entitySet
  if (!set || set.size === 0) return 0
  let hit = 0
  for (const t of query.entityTerms) {
    for (const en of set) {
      if (en === t || en.includes(t) || t.includes(en)) { hit++; break }
    }
  }
  return Math.min(2, hit)
}

/**
 * 打分一个候选条目。
 * @param {object} cand 条目投影：{ entryId, textNorm, firstSentence, identity, chars, tfMap, recallBoost }
 * @param {ReturnType<import('./query.js').prepareQuery>} query
 * @param {{N:number, avgLen:number, idf:Map<string,number>}} stats
 * @param {{satK?:number}} [opts]
 */
export function scoreCandidate(cand, query, stats, opts = {}) {
  const satK = opts.satK ?? 1.2
  // 打分分量开关缺省全开（内核直调兼容）；运行时由适配层传入默认全关的 features。
  const f = opts.features ?? ALL_FEATURES_ON
  const weightedTerms = [
    ...query.contentTerms.map((term) => ({ term, weight: 1 })),
    ...query.expansions,
  ]

  const bm25Score = bm25(cand, weightedTerms, stats)
  const trigram = trigramCoverage(cand.textNorm, query.norm)
  const tag = tagScore(cand, weightedTerms)
  const identityBoost = f.identityBoostEnabled ? (IDENTITY_WEIGHT[cand.identity] ?? 1) : 1
  const recallBoost = cand.recallBoost ?? 0
  const entityBoost = f.entityBoostEnabled ? entityHit(cand, query) : 0

  const fused =
    bm25Score * identityBoost +
    FUSION.tag * tag +
    FUSION.trigram * trigram +
    FUSION.recall * recallBoost +
    FUSION.entity * entityBoost

  // A4 绝对相关度：饱和变换，分数不随候选集变化。
  const relevance = bm25Score / (bm25Score + satK)

  return {
    entryId: cand.entryId,
    bm25: bm25Score,
    trigram,
    tag,
    identityBoost,
    recallBoost,
    entityBoost,
    relevance,
    score: fused,
  }
}
