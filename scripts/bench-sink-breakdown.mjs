#!/usr/bin/env node
/**
 * 沉底批分差拆解（只读，A_default 出厂档，short 档，seed 7 同口径抽样）。
 *
 * 目标：在候选池内、未进前 5 的条目（rank-beyond5：6–100 与出页 >100），
 * 对比本体与前排竞品各生效分量，看前排靠什么压过本体；本体弱在哪一项。
 *
 * 口径说明：relevance(BM25 饱和) 系数为 1 且饱和在高位，绝对贡献额天然占优，
 * 不能按贡献额大小判主导；主结论看「竞品均值 − 本体」的分量差（liftComponent）。
 * A_default 生效分量：relevance / trigram 字符覆盖 / tagN 首句命中；
 * entity / phrase / recall / identity 分量出厂关，数值记备查不参与判定。
 * 召回漏（不在候选池）不在本轮拆解范围，上一轮已逐条归因。
 *
 * 用法：node scripts/bench-sink-breakdown.mjs [--sample 300] [--seed 7]
 *        [--detail <file.json>] [--report <file.json>]
 */
import { writeFileSync } from 'node:fs'
import { search } from '../lib/core/recall/search.js'
import { paths, openDb, buildPool, samplePool, deriveQuery, contentTermN, TIER_A } from './bench-common.mjs'
import { DEFAULTS } from '../lib/core/config.js'

const args = process.argv.slice(2)
const argVal = (name, def) => { const i = args.indexOf(name); return i === -1 ? def : args[i + 1] }
const sampleN = Number(argVal('--sample', 300)) || 300
const seed = Number(argVal('--seed', 7)) || 7
const detailFile = argVal('--detail', '')
const reportFile = argVal('--report', '')

const fusion = { ...DEFAULTS.relevance.fusion }
const fusionSum = 1 + fusion.trigram + fusion.tag + fusion.entity + fusion.phrase + fusion.recall

const db = openDb(paths().db)
const { pool, observation } = await buildPool(db, { dshHome: paths().dshHome })
const picked = samplePool(pool, sampleN, seed)

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const COMP_KEYS = ['relevance', 'trigram', 'tagN', 'cover', 'baseHits']

function contributions(h) {
  const relevance = num(h.relevance)
  const trigram = num(h.trigram)
  const tagN = num(h.tagN)
  const identityBoost = num(h.identityBoost) || 1
  const relC = (identityBoost * relevance) / fusionSum
  const triC = (fusion.trigram * trigram) / fusionSum
  const tagC = (fusion.tag * tagN) / fusionSum
  const parts = {
    relevance, trigram, tagN,
    cover: num(h.cover), baseHits: num(h.baseHits),
    entityN: num(h.entityN), phraseN: num(h.phraseN), recallBoost: num(h.recallBoost),
  }
  const eff = { relevance: relC, trigram: triC, tag: tagC }
  let dominant = 'other'
  let max = -1
  for (const [k, v] of Object.entries(eff)) { if (v > max) { max = v; dominant = k } }
  if (max <= 1e-6) dominant = 'none'
  return { entryId: h.entryId, parts, eff, dominant, score: num(h.score) }
}

function meanParts(list) {
  if (list.length === 0) return null
  const out = {}
  for (const k of COMP_KEYS) out[k] = list.reduce((s, x) => s + x.parts[k], 0) / list.length
  return out
}

const rows = []
const liftComponent = { relevance: 0, trigram: 0, tag: 0, tie: 0, missingOwn: 0 }
const leaderDominantItem = { relevance: 0, trigram: 0, tag: 0, other: 0, none: 0 }
const count = { sinkTotal: 0, inPage: 0, offPage: 0, recallMiss: 0 }
const sum = {
  own: { score: 0, relevance: 0, trigram: 0, tagN: 0, cover: 0, baseHits: 0 },
  leaders: { score: 0, relevance: 0, trigram: 0, tagN: 0, cover: 0, baseHits: 0 },
}
let ownCount = 0, leaderItemCount = 0

for (const [idx, c] of picked.entries()) {
  const query = deriveQuery(c.text, 'short')
  const weakShort = contentTermN(query) <= 1
  const res = search(db, query, { features: TIER_A.features, limit: 100, debugInternals: true })
  const it = res.internals ?? { candidateIds: [], scoredAll: [], collapsedIds: [] }
  const inPool = it.candidateIds.includes(c.entryId)
  const ownIdx = res.hits.findIndex((h) => h.entryId === c.entryId)
  const rank = ownIdx === -1 ? null : ownIdx + 1

  if (!inPool) { count.recallMiss++; continue }
  if (rank !== null && rank <= 5) continue // hit-top5 不拆解

  count.sinkTotal++
  if (ownIdx >= 0) count.inPage++; else count.offPage++

  const own = ownIdx >= 0 ? contributions(res.hits[ownIdx]) : null
  const ahead = ownIdx >= 0 ? res.hits.slice(0, ownIdx) : res.hits.slice(0, 5)
  const leaders = ahead.map((h) => contributions(h))
  const lm = meanParts(leaders)

  for (const L of leaders) {
    leaderDominantItem[L.dominant]++
    leaderItemCount++
    for (const k of ['score', 'relevance', 'trigram', 'tagN', 'cover', 'baseHits']) {
      sum.leaders[k] += k === 'score' ? L.score : L.parts[k]
    }
  }

  let lift = null
  if (own && lm) {
    ownCount++
    for (const k of ['score', 'relevance', 'trigram', 'tagN', 'cover', 'baseHits']) {
      sum.own[k] += k === 'score' ? own.score : own.parts[k]
    }
    const diff = {
      relevance: lm.relevance - own.parts.relevance,
      trigram: lm.trigram - own.parts.trigram,
      tag: lm.tagN - own.parts.tagN,
    }
    lift = Object.entries(diff).sort((a, b) => b[1] - a[1])[0]
    lift = { component: lift[0], gap: Number(lift[1].toFixed(3)), diff }
    if (lift.gap <= 0.02) lift.component = 'tie'
    liftComponent[lift.component]++
  } else {
    liftComponent.missingOwn++
  }

  rows.push({
    index: idx + 1, role: c.role, scene: c.scene, weakShort,
    query, entryId: c.entryId, rank, inPool,
    own: own ? { score: own.score, dominant: own.dominant, ...own.parts } : null,
    leadersMean: lm,
    lift,
    leaders: leaders.map((L) => ({ entryId: L.entryId, score: L.score, dominant: L.dominant, ...L.parts })),
  })
}

const mean = {}
for (const grp of ['own', 'leaders']) {
  const n = grp === 'own' ? ownCount : leaderItemCount
  mean[grp] = {}
  for (const k of Object.keys(sum[grp])) mean[grp][k] = n > 0 ? Number((sum[grp][k] / n).toFixed(3)) : null
}

const report = {
  schema: 'xinhai-sink-breakdown/2',
  env: { sampled: picked.length, observation: observation.length, tier: TIER_A.name, kind: 'short', seed },
  fusion, fusionSum,
  counts: { ...count, ownCount, leaderItemCount },
  // 前排竞品相对本体领先最多的生效分量（样本级；tie=差距≤0.02；missingOwn=本体出前 100 取不到分量）
  liftComponent,
  // 绝对贡献额主导项（备查：relevance 饱和天然占优，不代表托分主因）
  leaderDominantItem,
  mean,
  privacy: '报告只出计数与分量均值；逐条 query/entryId/竞品明细仅在本机 detail 文件，不外发。',
}

if (reportFile) writeFileSync(reportFile, JSON.stringify(report, null, 2), 'utf8')
if (detailFile) writeFileSync(detailFile, JSON.stringify({ report, rows }, null, 2), 'utf8')

console.log(JSON.stringify(report, null, 2))
db.close()
