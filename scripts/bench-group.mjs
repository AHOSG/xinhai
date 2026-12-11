#!/usr/bin/env node
/**
 * 群会话定向对照（只读）：直连库捞 committed 群正例（上限以库内为准），跑 A/B + 隔离档。
 * 用法：node scripts/bench-group.mjs [--tiers ...] [--detail <file>] [--report]
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { search } from '../lib/core/recall/search.js'
import { DEFAULTS } from '../lib/core/config.js'
import { paths, openDb, loadLocalFeatures, deriveQuery, contentTermN, makeTier, TIER_A, rng, shuffle } from './bench-common.mjs'

const args = process.argv.slice(2)
const argVal = (name, def) => { const i = args.indexOf(name); return i === -1 ? def : args[i + 1] }
const report = args.includes('--report')
const detailFile = argVal('--detail', '')
const seed = Number(argVal('--seed', 7)) || 7

const local = loadLocalFeatures(paths().settings)
const ALL = [
  TIER_A,
  makeTier('I_entity', { flags: { entityBoostEnabled: true } }),
  makeTier('I_recall', { flags: { recallBoostEnabled: true } }),
  makeTier('I_identity', { flags: { identityBoostEnabled: true } }),
  makeTier('I_demote', { flags: { coverageDemoteEnabled: true } }),
  makeTier('I_phrase', { flags: { phraseBoostEnabled: true } }),
  makeTier('I_trigram0', { fusion: { ...DEFAULTS.relevance.fusion, trigram: 0 } }),
  { name: 'B_local', features: local.features },
]
const wanted = argVal('--tiers', ALL.map((t) => t.name).join(',')).split(',').map((s) => s.trim())
const TIERS = ALL.filter((t) => wanted.includes(t.name))

const db = openDb(paths().db)
const rows = db.prepare(`
  SELECT e.entryId, e.role, e.identity, e.text, e.textNorm, f.scene
  FROM entries e JOIN frames f ON f.frameId=e.frameId
  JOIN ingest_batches b ON b.batchId=f.batchId
  WHERE e.tombstone=0 AND e.textNorm != '' AND f.scene='group' AND b.status='committed'
  ORDER BY e.date`).all()

const rand = rng(seed)
const picked = shuffle(rows, rand).map((r) => ({
  entryId: r.entryId, role: r.role, scene: r.scene, identity: r.identity,
  text: String(r.text || r.textNorm || '').replace(/\s+/g, ' ').trim(),
}))

const mean = (arr) => (arr.length ? arr.reduce((x, y) => x + y, 0) / arr.length : null)
const pct = (v, n) => (n ? Number(((v / n) * 100).toFixed(1)) : null)

const kinds = ['full', 'short']
const agg = {}
for (const kind of kinds) {
  agg[kind] = {}
  for (const t of TIERS) agg[kind][t.name] = { n: 0, recall1: 0, recall3: 0, recall5: 0, miss: 0, rankSum: 0, hitN: 0, candSum: 0, ownCover: [] }
}
const detail = []

for (const [idx, c] of picked.entries()) {
  for (const kind of kinds) {
    const query = deriveQuery(c.text, kind)
    const weakShort = kind === 'short' && contentTermN(query) <= 1
    const row = { index: idx + 1, role: c.role, identity: c.identity, scene: c.scene, kind, weakShort, tiers: {} }
    if (!report) { row.query = query; row.entryId = c.entryId }
    for (const t of TIERS) {
      const res = search(db, query, { features: t.features, fusion: t.fusion ?? undefined, limit: 100 })
      const own = res.hits.findIndex((h) => h.entryId === c.entryId)
      const rank = own === -1 ? null : own + 1
      const ownHit = own === -1 ? null : res.hits[own]
      const a = agg[kind][t.name]
      a.n++; a.candSum += res.totalCandidates
      if (rank === null) a.miss++
      else {
        a.hitN++; a.rankSum += rank
        if (rank <= 1) a.recall1++
        if (rank <= 3) a.recall3++
        if (rank <= 5) a.recall5++
        if (ownHit) a.ownCover.push(ownHit.cover ?? 1)
      }
      row.tiers[t.name] = { rank, hit: rank !== null, totalCandidates: res.totalCandidates, ownCover: ownHit ? Number((ownHit.cover ?? 1).toFixed(2)) : null }
    }
    detail.push(row)
  }
}

function summarize(a) {
  return {
    n: a.n,
    recall1: pct(a.recall1, a.n), recall3: pct(a.recall3, a.n), recall5: pct(a.recall5, a.n),
    miss: a.miss, avgRank: a.hitN ? Number((a.rankSum / a.hitN).toFixed(2)) : null,
    avgCandidates: a.n ? Number((a.candSum / a.n).toFixed(1)) : null,
    avgOwnCover: mean(a.ownCover) == null ? null : Number(mean(a.ownCover).toFixed(2)),
  }
}

const reportAgg = {}
for (const kind of kinds) {
  reportAgg[kind] = {}
  for (const t of TIERS) reportAgg[kind][t.name] = summarize(agg[kind][t.name])
  const A = agg[kind].A_default
  for (const t of TIERS) {
    if (t.name === 'A_default' || !A) continue
    const X = agg[kind][t.name]
    reportAgg[kind][`delta_${t.name}_minus_A`] = {
      recall1: Number((pct(X.recall1, X.n) - pct(A.recall1, A.n)).toFixed(1)),
      recall3: Number((pct(X.recall3, X.n) - pct(A.recall3, A.n)).toFixed(1)),
      recall5: Number((pct(X.recall5, X.n) - pct(A.recall5, A.n)).toFixed(1)),
      avgRank: (A.hitN && X.hitN) ? Number((X.rankSum / X.hitN - A.rankSum / A.hitN).toFixed(2)) : null,
      miss: X.miss - A.miss,
    }
  }
}

const out = {
  schema: 'xinhai-group/1',
  env: {
    groupCommitted: picked.length,
    sampledByRole: { inbound: picked.filter((p) => p.role === 'inbound').length, outbound: picked.filter((p) => p.role === 'outbound').length },
    note: '群 committed 正例上限以库内为准；样本不足，结论仅作方向参考。',
  },
  tiers: reportAgg,
  privacy: '报文只含位次 / 聚合指标与计数，不含查询原句、entryId、会话 id、路径。',
}
if (detailFile) writeFileSync(detailFile, JSON.stringify({ out, detail }, null, 2), 'utf8')
if (report) console.log(JSON.stringify(out, null, 2))
else {
  console.log(`群正例 ${picked.length}（inbound ${out.env.sampledByRole.inbound} / outbound ${out.env.sampledByRole.outbound}）`)
  for (const kind of kinds) {
    console.log(`\n【${kind}】`)
    for (const t of TIERS) console.log(`  ${t.name}:`, JSON.stringify(reportAgg[kind][t.name]))
    for (const [dk, dv] of Object.entries(reportAgg[kind]).filter(([k]) => k.startsWith('delta_'))) console.log(`  Δ ${dk}:`, JSON.stringify(dv))
  }
  if (detailFile) console.log(`\n明细: ${detailFile}`)
}
db.close()
