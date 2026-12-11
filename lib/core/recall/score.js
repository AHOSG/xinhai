/**
 * score.js —— 多线索打分（A2/A3/A4/A5/A8/O-14/O-15/O-17）。
 *
 * 各分量分列计算、分开标定权重再融合，不混成一个总分；复现回声分量由 T7 接入，
 * 首版默认 0。时间衰减 / 复现衰减只作软重排压力，不硬过滤（O-17）。
 */

import { trigrams } from './query.js'
import { ALL_FEATURES_ON, DEFAULTS } from '../config.js'

/** BM25 起步参数（默认值集中在 config，待真机分布标定）。 */
const DEFAULT_BM25 = DEFAULTS.relevance.bm25

/** 身份类型权重（A8 / B2）：首版起步，真机分布出来后再标定。 */
export const IDENTITY_WEIGHT = DEFAULTS.relevance.identity

/** 分量融合权重（起步值，待标定）。 */
export const FUSION = DEFAULTS.relevance.fusion

/** BM25 词面主分（原始加权和，仅作饱和变换输入；同义词权重在饱和项外乘回）。 */
function bm25(cand, weightedTerms, stats, { k1, b }) {
  const { avgLen, idf } = stats
  const normLen = 1 - b + b * (Math.max(1, cand.chars) / Math.max(1, avgLen))
  let score = 0
  const seen = new Set()
  for (const { term, weight } of weightedTerms) {
    if (seen.has(term)) continue
    seen.add(term)
    const tf0 = cand.tfMap.get(term) ?? 0
    if (!tf0) continue
    const idfV = idf.get(term) ?? 0
    const denom = tf0 + k1 * normLen
    // X3：饱和曲线只吃原词频 tf0；同义词 weight 提到饱和项外，干净乘到词项上。
    const termScore = idfV * ((tf0 * (k1 + 1)) / denom)
    score += weight * termScore
  }
  return score
}

/** trigram 字符覆盖度（分母是查询，不是正文）；优先读入库预存集合，缺集回退按正文现算兜底。 */
function trigramCoverage(cand, qSet) {
  if (!qSet || qSet.size === 0) return 0
  const cSet = cand.triSet ?? trigrams(cand.textNorm)
  let hit = 0
  for (const g of qSet) if (cSet.has(g)) hit++
  return hit / qSet.size
}

/** 标签 / 首句命中分量（A3 起步：首句位置先给加权；tags / topic 列落库后再接）。返回原始命中数。
 *  口径约束：首句碰中词还须在正文 tfMap 真命中，否则泛词 / 别名只在首句浮一层不算 tag。
 *  tagFloor > 0 时，idf 低于下限的泛词首句命中不计 tag。
 *  multiOnly 时，单字词项首句浮层不计 tag，只认双字及以上，对齐召回多字才成立口径。 */
function tagScore(cand, queryTerms, stats, tagFloor, multiOnly) {
  if (!cand.firstSentence) return 0
  const first = cand.firstSentence.toLowerCase()
  const idf = stats?.idf ?? new Map()
  let hit = 0
  for (const { term } of queryTerms) {
    if (!first.includes(term) || !cand.tfMap.has(term)) continue
    if (multiOnly && term.length < 2) continue
    if (tagFloor > 0 && (idf.get(term) ?? 0) < tagFloor) continue
    hit++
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

/** 段内双字最大 idf：泛段（到处都出现）双字 idf 普遍偏低，低于 floor 不作整段加成。 */
function phraseSegmentIdf(seg, idf) {
  let max = 0
  for (let i = 0; i + 2 <= seg.length; i++) {
    const v = idf.get(seg.slice(i, i + 2)) ?? 0
    if (v > max) max = v
  }
  return max
}

/**
 * 整段子串命中分量（A 口径）：查询连续 CJK 段在正文整段包含。
 * 段纯字面、不含标点，textNorm 又保留标点换行，includes 不可能跨句 / 跨标点假连续。
 * 只计数命中段数，归一在融合前做；不单独开召回、不进硬门槛。
 */
function phraseHit(cand, query, stats, floor) {
  const text = String(cand.textNorm ?? '').toLowerCase()
  const idf = stats.idf ?? new Map()
  let hit = 0
  for (const ph of query.phrases) {
    if (floor > 0 && phraseSegmentIdf(ph, idf) < floor) continue
    if (text.includes(ph)) hit++
  }
  return hit
}

/**
 * 打分一个候选条目。
 * 各分量先归一到 0–1 再加权融合（X2）；门槛与排序共用同一套归一融合分（X1）。
 * @param {object} cand 条目投影：{ entryId, textNorm, firstSentence, identity, chars, tfMap, recallBoost }
 * @param {ReturnType<import('./query.js').prepareQuery>} query
 * @param {{N:number, avgLen:number, idf:Map<string,number>}} stats
 * @param {{satK?:number}} [opts]
 */
export function scoreCandidate(cand, query, stats, opts = {}) {
  const satK = opts.satK ?? DEFAULTS.relevance.satK
  // 打分分量开关缺省全开（内核直调兼容）；运行时由适配层传入默认全关的 features。
  const f = opts.features ?? ALL_FEATURES_ON
  // 起步默认值来自 config；宿主可在 relevance.bm25 / fusion / identity 段逐项覆盖。
  const bm25p = { ...DEFAULT_BM25, ...(opts.bm25 ?? {}) }
  const fusion = { ...FUSION, ...(opts.fusion ?? {}) }
  const identityW = { ...IDENTITY_WEIGHT, ...(opts.identity ?? {}) }
  const weightedTerms = [
    ...query.contentTerms.map((term) => ({ term, weight: 1 })),
    ...query.expansions,
  ]

  const bm25Score = bm25(cand, weightedTerms, stats, bm25p)
  // BM25 走饱和值，0–1；身份加权只压词面主项，不叠加到其余分量。
  const relevance = bm25Score / (bm25Score + satK)
  const identityBoost = f.identityBoostEnabled ? (identityW[cand.identity] ?? 1) : 1

  // trigram 权重为 0 时该分量对融合无贡献，跳过正文三元组现算；查询集合复用 prepareQuery 缓存。
  const trigramQ = query.trigramSet ?? trigrams(query.norm)
  const trigram = fusion.trigram > 0 ? trigramCoverage(cand, trigramQ) : 0
  const tagFloor = f.tagStopwordFloorEnabled ? (opts.tagIdfFloor ?? DEFAULTS.relevance.tagIdfFloor) : 0
  const tagRaw = tagScore(cand, weightedTerms, stats, tagFloor, f.tagMultiCharOnlyEnabled)
  // X2：首句命中按查询词数归一到 0–1，避免命中多个词就压过词面真命中。
  const tagN = Math.min(1, tagRaw / Math.max(1, weightedTerms.length))
  const recallBoost = cand.recallBoost ?? 0
  const entityBoost = f.entityBoostEnabled ? entityHit(cand, query) : 0
  // X2：实体命中封顶 2，归一到 0–1。
  const entityN = entityBoost / 2

  const phraseFloor = opts.phraseIdfFloor ?? DEFAULTS.relevance.phraseIdfFloor
  const phraseRaw = f.phraseBoostEnabled ? phraseHit(cand, query, stats, phraseFloor) : 0
  // 按查询段数归一到 0–1；无连续段时为 0。
  const phraseN = query.phrases.length > 0 ? Math.min(1, phraseRaw / query.phrases.length) : 0

  // 条目级词覆盖：只数双字及以上实词（单字滑窗不进覆盖率，仍参与打分）；原词对上几个、同义词扩展对上几个。
  const wordTerms = query.contentTerms.filter((t) => t.length >= 2)
  const queryTermN = wordTerms.length
  const baseHits = wordTerms.filter((t) => cand.tfMap.has(t)).length
  const synTerms = new Set(query.expansions.filter((e) => e.kind === 'synonym').map((e) => e.term))
  const synHits = [...synTerms].filter((t) => cand.tfMap.has(t)).length
  // 覆盖率：无查询双字词（纯单字）视为 1，不打折。
  const cover = queryTermN > 0 ? baseHits / queryTermN : 1

  // 融合权重和（BM25 主项系数取 1）；除以权重和把总分压回 0–1，门槛阈值沿用起步口径。
  const fusionSum = 1 + fusion.trigram + fusion.tag + fusion.recall + fusion.entity + fusion.phrase
  const fusedRaw =
    identityBoost * relevance +
    fusion.trigram * trigram +
    fusion.tag * tagN +
    fusion.recall * recallBoost +
    fusion.entity * entityN +
    fusion.phrase * phraseN
  let fused = fusedRaw / fusionSum

  // 覆盖率软降权（只压排序，不踢池、不进门槛）：低覆盖条目乘折扣下沉；cover=1 不打折，纯单字不打折。
  if (f.coverageDemoteEnabled) {
    const lambda = Math.min(1, Math.max(0, opts.demoteLambda ?? DEFAULTS.relevance.coverageDemoteLambda))
    fused = fused * (1 - lambda * (1 - cover))
  }

  return {
    entryId: cand.entryId,
    bm25: bm25Score,
    relevance,
    trigram,
    tag: tagRaw,
    tagN,
    identityBoost,
    recallBoost,
    entityBoost,
    entityN,
    phraseRaw,
    phraseN,
    baseHits,
    synHits,
    queryTermN,
    cover,
    score: fused,
  }
}
