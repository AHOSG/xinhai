#!/usr/bin/env node
/**
 * #615 离线量化探针（只读，不写库、不改出厂默认、不落生产开关）。
 * 三块：
 *  A. 两段打分挤出率：精排档(本机全开) vs 粗排档(关 tri/entity/recall 分量)，
 *     精排 top-K 命中被粗排前 N 挤出多少；全池 vs 前 N 的 tri/entity/recall 装载行数。
 *  B. 三元组正文现算耗时：按正文长度分桶，测 trigrams(textNorm) 现算 ms 与集合大小。
 *  C. 坨块膨胀分布：全库 chars 分桶 + 每桶三元组行数 / 单条 P50/P95/max。
 *
 * 用法：node scripts/bench-twostage-probe.mjs [--sample 300] [--seed 7] [--tier full|short|both] [--out <file.json>]
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { search } from '../lib/core/recall/search.js'
import { trigrams } from '../lib/core/recall/query.js'
import { DEFAULTS } from '../lib/core/config.js'
import {
  paths, openDb, loadLocalFeatures, buildPool, samplePool, deriveQuery, contentTermN,
} from './bench-common.mjs'

const args = process.argv.slice(2)
const argVal = (name, def) => {
  const i = args.indexOf(name)
  return i === -1 ? def : args[i + 1]
}
const sampleN = Number(argVal('--sample', 300)) || 300
const seed = Number(argVal('--seed', 7)) || 7
const kindSel = argVal('--tier', 'both')
const outFile = argVal('--out', '')
const kinds = kindSel === 'both' ? ['full', 'short'] : [kindSel]

const db = openDb(paths().db)
const local = loadLocalFeatures(paths().settings)

// 粗排档：保留 relevance/tag/phrase/identity/cover；去掉 tri/entity/recall 三个要查大表的分量。
const coarseFeatures = { ...local.features, entityBoostEnabled: false, recallBoostEnabled: false }
const coarseFusion = { ...DEFAULTS.relevance.fusion, trigram: 0, entity: 0, recall: 0 }

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null)
const pct = (v, n) => (n ? Number(((v / n) * 100).toFixed(1)) : null)
const quantile = (a, q) => {
  if (!a.length) return null
  const s = [...a].sort((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]
}
const placeholders = (n) => Array(n).fill('?').join(',')

/** 分批统计三表按 entryId 集合的装载行数。 */
function loadRows(ids) {
  const res = { trigrams: 0, entities: 0, recalls: 0 }
  if (!ids.length) return res
  const B = 400
  for (let i = 0; i < ids.length; i += B) {
    const chunk = ids.slice(i, i + B)
    const ph = placeholders(chunk.length)
    res.trigrams += db.prepare(`SELECT COUNT(*) c FROM trigrams WHERE entryId IN (${ph})`).all(...chunk).reduce((s, r) => s + r.c, 0)
    res.entities += db.prepare(`SELECT COUNT(*) c FROM entities WHERE entryId IN (${ph})`).all(...chunk).reduce((s, r) => s + r.c, 0)
    res.recalls += db.prepare(`SELECT COUNT(*) c FROM recalls WHERE refType='entry' AND refId IN (${ph})`).all(...chunk).reduce((s, r) => s + r.c, 0)
  }
  return res
}

// ---------- 块 A：两档对照 ----------
const { pool, observation, files } = await buildPool(db, { dshHome: paths().dshHome })
const picked = samplePool(pool, sampleN, seed)

const LOAD_SAMPLE_N = 30 // 装载行数只抽样前 N 个有候选池的查询，避免全量 COUNT 拖慢
let loadSampled = 0

const agg = {}
for (const kind of kinds) {
  agg[kind] = {
    n: 0, fR5: 0, fR10: 0, fMiss: 0,
    // 精排 top5/top10 命中里，粗排前 N 保留条数
    keep: { 20: 0, 50: 0, 100: 0 },
    pushOut: { 20: 0, 50: 0, 100: 0 },
    candSum: 0, loadN: 0, loadFull: { trigrams: 0, entities: 0, recalls: 0 },
    loadTop: { 50: { trigrams: 0, entities: 0, recalls: 0 }, 100: { trigrams: 0, entities: 0, recalls: 0 } },
    fRank: [], cRank: [],
  }
}

for (const [idx, c] of picked.entries()) {
  for (const kind of kinds) {
    const query = deriveQuery(c.text, kind)
    if (contentTermN(query) === 0) continue
    const a = agg[kind]
    const fRes = search(db, query, { features: local.features, limit: 100, debugInternals: true })
    const cRes = search(db, query, { features: coarseFeatures, fusion: coarseFusion, limit: 100, debugInternals: true })
    const fRank = fRes.hits.findIndex((h) => h.entryId === c.entryId)
    const cRank = cRes.hits.findIndex((h) => h.entryId === c.entryId)
    a.n++; a.candSum += fRes.totalCandidates
    if (fRank === -1) a.fMiss++
    else {
      a.fRank.push(fRank + 1); a.cRank.push(cRank === -1 ? 999 : cRank + 1)
      if (fRank < 5) a.fR5++
      if (fRank < 10) a.fR10++
      for (const N of [20, 50, 100]) {
        if (cRank !== -1 && cRank < N) a.keep[N]++
        else a.pushOut[N]++
      }
    }
    // 装载量：全池 vs 粗排折叠序前 N（抽样前 N 个查询）
    if (loadSampled < LOAD_SAMPLE_N) {
      loadSampled++
      a.loadN++
      const fullIds = fRes.internals?.candidateIds ?? []
      const fullLoad = loadRows(fullIds)
      a.loadFull.trigrams += fullLoad.trigrams
      a.loadFull.entities += fullLoad.entities
      a.loadFull.recalls += fullLoad.recalls
      const coarseOrder = cRes.internals?.collapsedIds ?? []
      for (const N of [50, 100]) {
        const topIds = coarseOrder.slice(0, N)
        const topLoad = loadRows(topIds)
        a.loadTop[N].trigrams += topLoad.trigrams
        a.loadTop[N].entities += topLoad.entities
        a.loadTop[N].recalls += topLoad.recalls
      }
    }
  }
}

function blockAReport(a) {
  const loadAvg = (L) => ({
    sampled: a.loadN,
    trigrams: a.loadN ? Math.round(L.trigrams / a.loadN) : null,
    entities: a.loadN ? Math.round(L.entities / a.loadN) : null,
    recalls: a.loadN ? Math.round(L.recalls / a.loadN) : null,
    total: a.loadN ? Math.round((L.trigrams + L.entities + L.recalls) / a.loadN) : null,
  })
  const keepRate = (K) => ({
    keep: a.keep[K], pushOut: a.pushOut[K],
    keepPct: pct(a.keep[K], a.keep[K] + a.pushOut[K]),
  })
  return {
    n: a.n,
    fMiss: a.fMiss,
    fR5: pct(a.fR5, a.n), fR10: pct(a.fR10, a.n),
    avgCandidates: a.n ? Number((a.candSum / a.n).toFixed(1)) : null,
    fAvgRank: mean(a.fRank) == null ? null : Number(mean(a.fRank).toFixed(2)),
    cAvgRank: mean(a.cRank) == null ? null : Number(mean(a.cRank).toFixed(2)),
    keepByTopN: { 20: keepRate(20), 50: keepRate(50), 100: keepRate(100) },
    loadPerQuery: { full: loadAvg(a.loadFull), top50: loadAvg(a.loadTop[50]), top100: loadAvg(a.loadTop[100]) },
  }
}

// ---------- 块 C：坨块膨胀分布（全库） ----------
const buckets = [
  { name: '<20', min: 0, max: 20 },
  { name: '20-80', min: 20, max: 80 },
  { name: '80-300', min: 80, max: 300 },
  { name: '300-1000', min: 300, max: 1000 },
  { name: '>1000', min: 1000, max: Infinity },
]
const rows = db.prepare(
  `SELECT e.entryId, e.chars, e.textNorm, LENGTH(e.textNorm) AS normLen,
          (SELECT COUNT(*) FROM trigrams t WHERE t.entryId=e.entryId) AS triN
     FROM entries e
     JOIN frames f ON f.frameId=e.frameId
     JOIN ingest_batches b ON b.batchId=f.batchId
    WHERE e.tombstone=0 AND b.status='committed'`,
).all()
const dist = buckets.map((bk) => {
  const inB = rows.filter((r) => r.chars >= bk.min && r.chars < bk.max)
  const triNs = inB.map((r) => r.triN)
  return {
    bucket: bk.name,
    entries: inB.length,
    trigramRows: triNs.reduce((s, x) => s + x, 0),
    triPerEntry: {
      mean: mean(triNs) == null ? null : Number(mean(triNs).toFixed(1)),
      p50: quantile(triNs, 0.5), p95: quantile(triNs, 0.95), max: triNs.length ? Math.max(...triNs) : null,
    },
  }
})

// ---------- 块 B：现算耗时（按桶抽样） ----------
const samplePerBucket = 25
const bench = []
for (const bk of buckets) {
  const inB = rows.filter((r) => r.chars >= bk.min && r.chars < bk.max)
  const pick = inB.slice(0, samplePerBucket)
  for (const r of pick) {
    if (!r.textNorm) continue
    const reps = 5
    let best = Infinity
    let setSize = 0
    for (let k = 0; k < reps; k++) {
      const t0 = process.hrtime.bigint()
      const s = trigrams(r.textNorm)
      const ms = Number(process.hrtime.bigint() - t0) / 1e6
      setSize = s.size
      if (ms < best) best = ms
    }
    bench.push({ bucket: bk.name, chars: r.chars, normLen: r.normLen, triN: r.triN, setSize, ms: Number(best.toFixed(3)) })
  }
}
const byBucket = {}
for (const b of bench) {
  ;(byBucket[b.bucket] ??= []).push(b)
}
const blockB = Object.fromEntries(Object.entries(byBucket).map(([bk, list]) => [bk, {
  n: list.length,
  charsP50: quantile(list.map((x) => x.chars), 0.5),
  setSizeMean: Number(mean(list.map((x) => x.setSize)).toFixed(1)),
  msMean: Number(mean(list.map((x) => x.ms)).toFixed(3)),
  msP95: quantile(list.map((x) => x.ms), 0.95),
  msMax: Math.max(...list.map((x) => x.ms)),
}]))

const out = {
  schema: 'xinhai-twostage-probe/1',
  env: { sessionFiles: files.length, poolPositive: pool.length, observation: observation.length, sampled: picked.length, localFeatureSource: local.source },
  blockA: Object.fromEntries(kinds.map((k) => [k, blockAReport(agg[k])])),
  blockB,
  blockC: dist,
  note: '只读离线探针；粗排档为去掉 tri/entity/recall 分量的对照模拟，非生产开关；装载行数为三表 IN 取回计数，未含 since 窗口过滤。',
  privacy: '报文只含聚合指标与计数，不含查询原句、记忆正文、entryId、会话 id、路径。',
}

if (outFile) writeFileSync(outFile, JSON.stringify(out, null, 2), 'utf8')
console.log(JSON.stringify(out, null, 2))
db.close()
