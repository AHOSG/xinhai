#!/usr/bin/env node
/**
 * miss / 后排责任分桶（只读，debugInternals 取候选池与门槛前分数）。
 * 桶：
 *   hit-top5      过门槛且进前 5（不计问题桶）
 *   rank-beyond5  过门槛但位次 >5（排序挤后）
 *   folded-out    过门槛但被同簇折叠挤出（排序挤后-折叠）
 *   threshold     池内有、分低于门槛（门槛压；再分 below-relax / near-relax）
 *   recall-miss   候选池内无本条（召回漏）
 *   phrase-gap    池内有且 cover=0（转述词面对不上，附在召回/桶上标注）
 *
 * 用法：node scripts/bench-bucket.mjs [--sample 300] [--seed 7] [--tier both]
 *        [--tiers A_default,B_local] [--detail <file.json>] [--report]
 */
import { writeFileSync } from 'node:fs'
import { search } from '../lib/core/recall/search.js'
import { paths, openDb, buildPool, samplePool, deriveQuery, contentTermN, loadLocalFeatures, TIER_A, makeTier } from './bench-common.mjs'
import { DEFAULTS } from '../lib/core/config.js'

const args = process.argv.slice(2)
const argVal = (name, def) => { const i = args.indexOf(name); return i === -1 ? def : args[i + 1] }
const sampleN = Number(argVal('--sample', 300)) || 300
const seed = Number(argVal('--seed', 7)) || 7
const kindSel = argVal('--tier', 'both')
const report = args.includes('--report')
const detailFile = argVal('--detail', '')

const local = loadLocalFeatures(paths().settings)
const ALL = [
  TIER_A,
  { name: 'B_local', features: local.features },
  makeTier('I_recall', { flags: { recallBoostEnabled: true } }),
  makeTier('I_identity', { flags: { identityBoostEnabled: true } }),
]
const wanted = argVal('--tiers', ALL.map((t) => t.name).join(',')).split(',').map((s) => s.trim())
const TIERS = ALL.filter((t) => wanted.includes(t.name))
const kinds = kindSel === 'both' ? ['full', 'short'] : [kindSel]

const db = openDb(paths().db)
const { pool, observation } = await buildPool(db, { dshHome: paths().dshHome })
const picked = samplePool(pool, sampleN, seed)

const buckets = {}
const detail = []
for (const kind of kinds) {
  buckets[kind] = {}
  for (const t of TIERS) {
    buckets[kind][t.name] = { 'hit-top5': 0, 'rank-beyond5': 0, 'folded-out': 0, threshold: 0, 'threshold-near-relax': 0, 'recall-miss': 0, 'phrase-gap': 0, missTotal: 0 }
  }
}

for (const [idx, c] of picked.entries()) {
  for (const kind of kinds) {
    const query = deriveQuery(c.text, kind)
    const weakShort = kind === 'short' && contentTermN(query) <= 1
    const row = { index: idx + 1, role: c.role, scene: c.scene, kind, weakShort, tiers: {} }
    if (!report) { row.query = query; row.entryId = c.entryId }

    for (const t of TIERS) {
      const res = search(db, query, { features: t.features, fusion: t.fusion ?? undefined, limit: 100, debugInternals: true })
      const ownHit = res.hits.find((h) => h.entryId === c.entryId) ?? null
      const ownIdx = res.hits.findIndex((h) => h.entryId === c.entryId)
      const rank = ownIdx === -1 ? null : ownIdx + 1
      const it = res.internals ?? { candidateIds: [], scoredAll: [], collapsedIds: [], minScore: null, relaxedThreshold: null }
      const inPool = it.candidateIds.includes(c.entryId)
      const scored = it.scoredAll.find((s) => s.entryId === c.entryId) ?? null
      const inCollapsed = it.collapsedIds.includes(c.entryId)
      const b = buckets[kind][t.name]

      let bucket
      let sub = null
      if (rank !== null && rank <= 5) bucket = 'hit-top5'
      else if (!inPool) bucket = 'recall-miss'
      else if (!scored) {
        bucket = 'threshold'
        sub = 'below-relax'
      } else if (!inCollapsed) bucket = 'folded-out'
      else bucket = 'rank-beyond5'

      if (scored && scored.queryTermN > 0 && scored.cover === 0) { b['phrase-gap']++; if (!report) row.tiers[t.name] = { ...(row.tiers[t.name] ?? {}), phraseGap: true } }

      if (bucket === 'threshold' && scored) {
        if (scored.score >= it.relaxedThreshold) b['threshold-near-relax']++
      }
      b[bucket]++
      if (rank === null) b.missTotal++

      row.tiers[t.name] = {
        ...(row.tiers[t.name] ?? {}),
        rank, hit: rank !== null, bucket, sub,
        totalCandidates: res.totalCandidates,
        inPool, inScored: Boolean(scored), inCollapsed,
        ownScore: scored ? Number(scored.score.toFixed(3)) : null,
        ownCover: scored ? Number(scored.cover.toFixed(2)) : null,
        minScore: it.minScore, relaxedThreshold: it.relaxedThreshold == null ? null : Number(it.relaxedThreshold.toFixed(3)),
      }
    }
    detail.push(row)
  }
}

// 观察批里的「库里没存」单列
const notStored = observation.filter((o) => o.reason === 'not-in-db' || o.reason === 'tombstone' || o.reason === 'live-uncommitted').length

const out = {
  schema: 'xinhai-bucket/1',
  env: { sampled: picked.length, observation: observation.length, notStoredObservation: notStored },
  buckets,
  privacy: '报文只出桶计数与类型分布，不含查询原句、entryId、会话 id、路径；逐条责任样例仅在本机明细。',
}
if (detailFile) writeFileSync(detailFile, JSON.stringify({ out, detail }, null, 2), 'utf8')
if (report) console.log(JSON.stringify(out, null, 2))
else {
  console.log(`样本 ${picked.length}｜观察批 ${observation.length}（库里没存口径 ${notStored}）`)
  for (const kind of kinds) {
    console.log(`\n【${kind}】`)
    for (const t of TIERS) console.log(`  ${t.name}:`, JSON.stringify(buckets[kind][t.name]))
  }
  if (detailFile) console.log(`\n明细: ${detailFile}`)
}
db.close()
