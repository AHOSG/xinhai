#!/usr/bin/env node
/**
 * 负例沉默卷误召托分归因（只读探查，T-88 遗留②）。
 *
 * 逐条跑 15 条负例（冷词专名 10 + 泛词托分 5），取 top 候选，记录 scoreCandidate 全分量，
 * 查 terms 表各查询词 df / idf 备查；按六类口径标托分主因（互斥，可附次要项）。
 *
 * 两档对照：
 *   local    本机 settings 档（loadLocalFeatures 读 settings.json，镜像生产口径）
 *   defaults DEFAULTS 出厂全关档（entity/phrase/echo/identity/coverage 等分量均置 0）
 *
 * 口径红线（沿用 bench-sink-breakdown.mjs）：
 *   relevance(BM25 饱和) 系数为 1 且饱和在高位，绝对贡献额天然占优，不能按贡献额大小判主导；
 *   主因看各分量取值与命中词性质。本探针只标证据与观察，不下调参 / 权重 / 阈值结论。
 *
 * 只读：真机库 openDb(readOnly)；不写库、不改 fish 本体、不回写 fish 库。
 * 脱敏：report 只出序号 / 档位 / 误召标记 / 分量数值 / 托分类别 / 聚合计数；
 *       查询句 / 正文 / entryId / sessionId / 路径仅留在本机 detail 文件。
 *
 * 用法：node scripts/bench-neg-attrib.mjs [--detail <file.json>] [--report <file.json>]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { search } from '../lib/core/recall/search.js'
import { paths, openDb, loadLocalFeatures } from './bench-common.mjs'
import { DEFAULTS } from '../lib/core/config.js'
import { readLibraryMeta, aggregateLibraryStats } from '../lib/core/meta.js'

const args = process.argv.slice(2)
const argVal = (name, def) => { const i = args.indexOf(name); return i === -1 ? def : args[i + 1] }
const here = new URL('.', import.meta.url).pathname.replace(/^\//, '')
const detailFile = argVal('--detail', join(here, 'bench-neg-attrib-detail.json'))
const reportFile = argVal('--report', join(here, 'bench-neg-attrib-report.json'))

const NEG_FILE = join(here, 'bench-negatives.json')
const FLOOR = DEFAULTS.relevance.minScore

const db = openDb(paths().db)
const meta = readLibraryMeta(db) ?? aggregateLibraryStats(db)
const N = meta.N

const cases = JSON.parse(readFileSync(NEG_FILE, 'utf8')).cases
  .filter((c) => c && typeof c.query === 'string' && c.query.trim())
  .map((c, i) => ({ index: i + 1, query: c.query.trim(), note: String(c.note ?? ''), category: String(c.category ?? '') }))

/** 批量查查询词 df；idf 口径与 search/libraryStats 一致。 */
function dfTable(terms) {
  const uniq = [...new Set(terms.filter(Boolean))]
  const df = new Map()
  if (uniq.length > 0) {
    const ph = uniq.map(() => '?').join(',')
    for (const r of db.prepare(`SELECT term, COUNT(DISTINCT entryId) df FROM terms WHERE term IN (${ph}) GROUP BY term`).all(...uniq)) {
      df.set(r.term, r.df)
    }
  }
  const out = {}
  for (const t of uniq) {
    const d = df.get(t) ?? 0
    out[t] = { df: d, idf: Number(Math.log(1 + (N - d + 0.5) / (d + 0.5)).toFixed(4)) }
  }
  return out
}

const COMP_KEYS = [
  'bm25', 'relevance', 'trigram', 'tag', 'tagN', 'identityBoost',
  'entityBoost', 'entityN', 'phraseRaw', 'phraseN', 'recallBoost',
  'baseHits', 'synHits', 'queryTermN', 'cover', 'score',
]
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** 从一条 top 候选投影摘全分量；tfMap 命中双字词备查。 */
function pickCandidate(h) {
  if (!h) return null
  const parts = {}
  for (const k of COMP_KEYS) parts[k] = num(h[k])
  parts.tag = num(h.tag) // scoreCandidate 内 tag 即 tagRaw
  return parts
}

/**
 * 归因证据与主因建议（互斥）。
 * 类别码：
 *   bm25-general-bigram  ① 泛双字 / 通用词面命中（BM25 托分）
 *   single-char-overlap  ② 单字重合托分
 *   tag-first-sentence   ③ tag 首句泛词浮层
 *   trigram-fuzzy        ④ trigram 字符糊配
 *   entity-phrase-echo   ⑤ 实体 / 短语 / 回声分量托分（本机档开、出厂关）
 *   cover-demote         ⑥ 覆盖率降权反向衬托（观察兜底：其余分量均不活跃时落此）
 *   unclassified         存疑，待人工复核
 *
 * 判定口径（沿用 bench-sink-breakdown）：relevance 饱和在高位、绝对贡献额天然占优，
 * 不按贡献额大小判主导；主看分量取值与命中词性质。弱词面条件：仅命中 ≤1 个通用泛词、
 * 饱和相关度 rel < 0.55，此时开档分量（实体 / 短语 / 回声）记为主抬。
 */
const WEAK_REL = 0.55
function attribute(h, queryTerms, dfInfo) {
  const bigramHits = queryTerms.filter((t) => t.length >= 2 && h?.tfMap?.has(t))
  const idfOf = (t) => dfInfo[t]?.idf ?? 0
  const singleOnly = num(h?.queryTermN) === 0 || num(h?.baseHits) === 0
  const tagActive = num(h?.tag) > 0
  const triActive = num(h?.trigram) > 0
  const boostActive = num(h?.entityN) > 0 || num(h?.phraseN) > 0 || num(h?.recallBoost) > 0
  const rel = num(h?.relevance)
  const weakSurface = bigramHits.length <= 1 && rel < WEAK_REL

  const identityBoost = num(h?.identityBoost)
  const flags = { bigramHits, bigramIdf: Object.fromEntries(bigramHits.map((t) => [t, Number(idfOf(t).toFixed(4))])), singleOnly, tagActive, triActive, boostActive, identityBoost, relevance: Number(rel.toFixed(4)) }
  const secondary = []

  let main = 'unclassified'
  if (boostActive && weakSurface) {
    main = 'entity-phrase-echo'
    if (bigramHits.length > 0) secondary.push('bm25-general-bigram')
    if (tagActive) secondary.push('tag-first-sentence')
    if (triActive) secondary.push('trigram-fuzzy')
  } else if (bigramHits.length > 0) {
    main = 'bm25-general-bigram'
    if (tagActive) secondary.push('tag-first-sentence')
    if (triActive) secondary.push('trigram-fuzzy')
    if (boostActive) secondary.push('entity-phrase-echo')
  } else if (singleOnly && triActive && !tagActive) {
    main = 'trigram-fuzzy'
    if (boostActive) secondary.push('entity-phrase-echo')
  } else if (tagActive) {
    main = 'tag-first-sentence'
    if (triActive) secondary.push('trigram-fuzzy')
    if (boostActive) secondary.push('entity-phrase-echo')
  } else if (singleOnly) {
    main = 'single-char-overlap'
    if (boostActive) secondary.push('entity-phrase-echo')
  } else if (num(h?.cover) < 1) {
    main = 'cover-demote'
  }

  // 身份权重 >1 才算抬权托分；<1 是压分，只在 flags 留原值，不挂次要项。
  if (identityBoost > 1 && !secondary.includes('entity-phrase-echo')) secondary.push('identity-boost')
  return { main, secondary, flags }
}

/** 报文 flags 脱敏：只留布尔 / 数值，剥查询侧词项字符串（bigramHits / bigramIdf 仅留 detail）。 */
function sanitizeFlags(flags) {
  if (!flags) return flags
  const out = {}
  for (const k of ['noCandidate', 'singleOnly', 'tagActive', 'triActive', 'boostActive', 'identityBoost', 'relevance']) {
    if (k in flags) out[k] = flags[k]
  }
  return out
}

const tiers = [
  { id: 'local', features: loadLocalFeatures(paths().settings).features },
  { id: 'defaults', features: { ...DEFAULTS.features } },
]

const detailRows = []
const reportTiers = {}

for (const tier of tiers) {
  const rows = []
  const agg = { total: cases.length, falseHit: 0, silent: 0, topScores: [], byGroup: { group0: { total: 0, falseHit: 0, silent: 0, topScores: [] }, group1: { total: 0, falseHit: 0, silent: 0, topScores: [] } }, attributionDist: {}, coverDemoted: 0 }

  for (const c of cases) {
    const res = search(db, c.query, { features: tier.features, limit: 5, debugInternals: true })
    const topScore = res.topScore ?? null
    const passedFloor = topScore != null && topScore >= FLOOR
    const group = c.category.includes('泛词') ? 'group1' : 'group0'

    const top1 = res.hits[0] ?? null
    const top1Parts = pickCandidate(top1)
    const top3 = res.hits.slice(0, 3).map(pickCandidate)

    const queryTerms = res.query.terms
    const expansions = res.query.expansions.map((e) => e.term)
    const dfInfo = dfTable([...queryTerms, ...expansions])

    const attr = top1 ? attribute(top1, queryTerms, dfInfo) : { main: 'unclassified', secondary: [], flags: { noCandidate: true } }
    const coverDemote = {
      enabled: !!tier.features.coverageDemoteEnabled,
      cover: top1Parts?.cover ?? null,
      lowCover: top1Parts != null && top1Parts.cover < 1,
    }
    if (coverDemote.enabled && coverDemote.lowCover) agg.coverDemoted++

    if (passedFloor) agg.falseHit++; else agg.silent++
    agg.byGroup[group].total++
    if (passedFloor) agg.byGroup[group].falseHit++; else agg.byGroup[group].silent++
    if (topScore != null) { agg.topScores.push(topScore); agg.byGroup[group].topScores.push(topScore) }
    agg.attributionDist[attr.main] = (agg.attributionDist[attr.main] ?? 0) + 1

    rows.push({
      index: c.index,
      group,
      passedFloor,
      topScore,
      candidateCount: res.totalCandidates ?? 0,
      relaxed: !!res.relaxed,
      top1: top1Parts,
      top3,
      attribution: { main: attr.main, secondary: attr.secondary, flags: attr.flags },
      coverDemote,
      // 本机留档字段（不进 report）
      _local: {
        query: c.query,
        note: c.note,
        category: c.category,
        entryId: top1?.entryId ?? null,
        sessionId: top1?.sessionId ?? null,
        role: top1?.role ?? null,
        text: String(top1?.textNorm ?? '').slice(0, 120),
        dfInfo,
        queryTerms,
        expansions,
      },
    })
  }

  const finish = (arr) => (arr.length ? Number(Math.max(...arr).toFixed(4)) : null)
  agg.topScoreMax = finish(agg.topScores)
  for (const g of Object.values(agg.byGroup)) g.topScoreMax = finish(g.topScores)

  detailRows.push({ tier: tier.id, features: tier.features, rows })
  reportTiers[tier.id] = {
    totals: {
      total: agg.total,
      falseHit: agg.falseHit,
      silent: agg.silent,
      topScoreMax: agg.topScoreMax,
      coverDemoted: agg.coverDemoted,
    },
    byGroup: Object.fromEntries(Object.entries(agg.byGroup).map(([g, v]) => [g, { total: v.total, falseHit: v.falseHit, silent: v.silent, topScoreMax: v.topScoreMax }])),
    attributionDist: agg.attributionDist,
    cases: rows.map((r) => ({
      index: r.index,
      group: r.group,
      passedFloor: r.passedFloor,
      topScore: r.topScore,
      candidateCount: r.candidateCount,
      relaxed: r.relaxed,
      top1: r.top1,
      // 报文 flags 只留布尔 / 数值标记；bigramHits / bigramIdf 属查询侧词项字符串，只留在本机 detail。
      attribution: { main: r.attribution.main, secondary: r.attribution.secondary, flags: sanitizeFlags(r.attribution.flags) },
      coverDemote: r.coverDemote,
    })),
  }
}

// 两档对照：误召 / 沉默序号集合是否一致，逐例 topScore 差。
const falseHitSet = {}
const silentSet = {}
for (const [tierId, tierReport] of Object.entries(reportTiers)) {
  falseHitSet[tierId] = tierReport.cases.filter((c) => c.passedFloor).map((c) => c.index)
  silentSet[tierId] = tierReport.cases.filter((c) => !c.passedFloor).map((c) => c.index)
}
const [a, b] = Object.keys(reportTiers)
const crossTier = {
  falseHitSameSet: JSON.stringify(falseHitSet[a]) === JSON.stringify(falseHitSet[b]),
  silentSameSet: JSON.stringify(silentSet[a]) === JSON.stringify(silentSet[b]),
  falseHitByTier: falseHitSet,
  silentByTier: silentSet,
  perCase: reportTiers[a].cases.map((ca, i) => {
    const cb = reportTiers[b].cases[i]
    return { index: ca.index, localTopScore: ca.topScore, defaultsTopScore: cb.topScore, delta: ca.topScore != null && cb.topScore != null ? Number((ca.topScore - cb.topScore).toFixed(4)) : null }
  }),
}

const report = {
  schema: 'xinhai-neg-attrib/1',
  exportedAt: new Date().toISOString(),
  env: { entriesN: N, floor: FLOOR, weakRelLine: WEAK_REL },
  tiers: reportTiers,
  crossTier,
  privacy: '本报文只出序号 / 档位 / 误召标记 / 分量数值 / 托分类别与聚合计数；不含查询原句、记忆正文、会话 id、entryId、目录路径与明文类别名。原始键仅在本机 detail 文件。',
}

const detail = {
  schema: 'xinhai-neg-attrib-detail/1',
  exportedAt: report.exportedAt,
  env: { entriesN: N, floor: FLOOR, weakRelLine: WEAK_REL },
  tiers: detailRows,
  privacy: '本机明细：含查询句 / entryId / sessionId / 正文摘录 / 命中词 df，不进版本库、不外发。',
}

writeFileSync(detailFile, JSON.stringify(detail, null, 2), 'utf8')
writeFileSync(reportFile, JSON.stringify(report, null, 2), 'utf8')

console.log(JSON.stringify(report, null, 2))
db.close()
