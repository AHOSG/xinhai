#!/usr/bin/env node
/**
 * tag 分量离线 A/B（只读，不改出厂默认 / 不回写库）。
 * A_default 对照：M_multi 双字口径（单字首句浮层不计 tag）；F15/F30/F50 为 idf 地板档（已证不敏感）。
 * 同 seed 7 的 300 主样本，跑 full + short，出 R@1/3/5、miss、avgRank、逐条 vs A 升降。
 *
 * 用法：node scripts/bench-tagfloor-ab.mjs [--sample 300] [--seed 7] [--tier both]
 *        [--detail <file.json>] [--report]
 */
import { writeFileSync } from 'node:fs'
import { search } from '../lib/core/recall/search.js'
import { DEFAULTS } from '../lib/core/config.js'
import {
  paths, openDb, buildPool, samplePool, deriveQuery, contentTermN, TIER_A,
} from './bench-common.mjs'

const args = process.argv.slice(2)
const argVal = (name, def) => { const i = args.indexOf(name); return i === -1 ? def : args[i + 1] }
const sampleN = Number(argVal('--sample', 300)) || 300
const seed = Number(argVal('--seed', 7)) || 7
const kindSel = argVal('--tier', 'both')
const detailFile = argVal('--detail', '')
const report = args.includes('--report')

const TIERS = [
  TIER_A,
  { name: 'M_multi', features: { ...DEFAULTS.features, tagMultiCharOnlyEnabled: true } },
  { name: 'F15', features: { ...DEFAULTS.features, tagStopwordFloorEnabled: true }, tagIdfFloor: 0.15 },
  { name: 'F30', features: { ...DEFAULTS.features, tagStopwordFloorEnabled: true }, tagIdfFloor: 0.30 },
  { name: 'F50', features: { ...DEFAULTS.features, tagStopwordFloorEnabled: true }, tagIdfFloor: 0.50 },
]
const kinds = kindSel === 'both' ? ['full', 'short'] : [kindSel]

const db = openDb(paths().db)
const tPool = Date.now()
const { pool, observation, files } = await buildPool(db, { dshHome: paths().dshHome })
console.error(`pool ready: ${pool.length} 条 / ${files.length} 文件，${Date.now() - tPool}ms`)
const picked = samplePool(pool, sampleN, seed)

const mean = (arr) => (arr.length ? arr.reduce((x, y) => x + y, 0) / arr.length : null)
const pct = (v, n) => (n ? Number(((v / n) * 100).toFixed(1)) : null)
const rankVal = (r) => (r === null ? 99 : r)

const agg = {}
for (const kind of kinds) {
  agg[kind] = {}
  for (const t of TIERS) {
    agg[kind][t.name] = { n: 0, recall1: 0, recall3: 0, recall5: 0, miss: 0, rankSum: 0, hitN: 0, candSum: 0, ownCover: [] }
  }
}
const detail = []

for (const [idx, c] of picked.entries()) {
  if (idx % 50 === 0) console.error(`progress ${idx}/${picked.length}`)
  for (const kind of kinds) {
    const query = deriveQuery(c.text, kind)
    const weakShort = kind === 'short' && contentTermN(query) <= 1
    const row = { index: idx + 1, role: c.role, scene: c.scene, kind, weakShort, tiers: {} }
    if (!report) { row.query = query; row.entryId = c.entryId }

    for (const t of TIERS) {
      const res = search(db, query, {
        features: t.features, fusion: t.fusion ?? undefined,
        tagIdfFloor: t.tagIdfFloor, limit: 100,
      })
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
      row.tiers[t.name] = {
        rank, hit: rank !== null, totalCandidates: res.totalCandidates,
        ownCover: ownHit ? Number((ownHit.cover ?? 1).toFixed(2)) : null,
      }
    }

    const aRank = row.tiers.A_default?.rank ?? null
    for (const t of TIERS) {
      if (t.name === 'A_default') continue
      const xRank = row.tiers[t.name].rank
      row.tiers[t.name].vsA = {
        better: rankVal(xRank) < rankVal(aRank),
        worse: rankVal(xRank) > rankVal(aRank),
        missToHit: aRank === null && xRank !== null,
        hitToMiss: aRank !== null && xRank === null,
      }
    }
    detail.push(row)
  }
}

function summarize(a) {
  return {
    n: a.n,
    recall1: pct(a.recall1, a.n), recall3: pct(a.recall3, a.n), recall5: pct(a.recall5, a.n),
    miss: a.miss,
    avgRank: a.hitN ? Number((a.rankSum / a.hitN).toFixed(2)) : null,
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
    const vs = detail.filter((r) => r.kind === kind && r.tiers[t.name]?.vsA)
    reportAgg[kind][`delta_${t.name}_minus_A`] = {
      recall1: Number((pct(X.recall1, X.n) - pct(A.recall1, A.n)).toFixed(1)),
      recall3: Number((pct(X.recall3, X.n) - pct(A.recall3, A.n)).toFixed(1)),
      recall5: Number((pct(X.recall5, X.n) - pct(A.recall5, A.n)).toFixed(1)),
      avgRank: (A.hitN && X.hitN) ? Number((X.rankSum / X.hitN - A.rankSum / A.hitN).toFixed(2)) : null,
      miss: X.miss - A.miss,
      better: vs.filter((r) => r.tiers[t.name].vsA.better).length,
      worse: vs.filter((r) => r.tiers[t.name].vsA.worse).length,
      missToHit: vs.filter((r) => r.tiers[t.name].vsA.missToHit).length,
      hitToMiss: vs.filter((r) => r.tiers[t.name].vsA.hitToMiss).length,
    }
  }
}

const obsByReason = {}
for (const o of observation) obsByReason[o.reason] = (obsByReason[o.reason] ?? 0) + 1
const out = {
  schema: 'xinhai-tagfloor-ab/1',
  env: {
    sessionFiles: files.length, poolPositive: pool.length, observation: observation.length, obsByReason,
    sampled: picked.length,
    sampledByRole: { inbound: picked.filter((p) => p.role === 'inbound').length, outbound: picked.filter((p) => p.role === 'outbound').length },
  },
  tiers: reportAgg,
  privacy: '报文只含位次 / 聚合指标与计数，不含查询原句、记忆正文、entryId、会话 id、目录路径。',
}

if (detailFile) writeFileSync(detailFile, JSON.stringify({ out, detail }, null, 2), 'utf8')
if (report) console.log(JSON.stringify(out, null, 2))
else {
  console.log(`抽样 ${out.env.sampled}｜正例池 ${pool.length}｜观察 ${observation.length}`)
  for (const kind of kinds) {
    console.log(`\n【${kind}】`)
    for (const t of TIERS) console.log(`  ${t.name}:`, JSON.stringify(reportAgg[kind][t.name]))
    for (const [dk, dv] of Object.entries(reportAgg[kind]).filter(([k]) => k.startsWith('delta_'))) console.log(`  Δ ${dk}:`, JSON.stringify(dv))
  }
  if (detailFile) console.log(`\n明细: ${detailFile}`)
}
db.close()
