#!/usr/bin/env node
/**
 * 诊断：300 条 short 查询词项的 idf 分布，判断 tagIdfFloor 各档能剔到多少泛词。
 * 只读离线；只出聚合分位与计数，不打词原句。
 * 用法：node scripts/bench-tagfloor-idfdiag.mjs [--sample 300] [--seed 7]
 */
import { DatabaseSync } from 'node:sqlite'
import { search } from '../lib/core/recall/search.js'
import {
  paths, openDb, buildPool, samplePool, deriveQuery,
} from './bench-common.mjs'
import { prepareQuery } from '../lib/core/recall/query.js'

const args = process.argv.slice(2)
const argVal = (name, def) => { const i = args.indexOf(name); return i === -1 ? def : args[i + 1] }
const sampleN = Number(argVal('--sample', 300)) || 300
const seed = Number(argVal('--seed', 7)) || 7

const db = openDb(paths().db)
const { pool } = await buildPool(db, { dshHome: paths().dshHome })
const picked = samplePool(pool, sampleN, seed)

// N：committed 有效条目总数，与 libraryStats 口径一致。
const N = db.prepare(
  `SELECT COUNT(DISTINCT e.entryId) n FROM entries e
   JOIN frames f ON f.frameId=e.frameId
   JOIN ingest_batches b ON b.batchId=f.batchId
   WHERE e.tombstone=0 AND b.status='committed'`,
).get().n

// 收集 short 查询的全部唯一实词项。
const termSet = new Set()
for (const c of picked) {
  const q = prepareQuery(deriveQuery(c.text, 'short'))
  for (const t of q.contentTerms) termSet.add(t)
}
const terms = [...termSet]

const placeholders = (n) => Array.from({ length: n }, () => '?').join(',')
const df = new Map()
if (terms.length) {
  const rows = db
    .prepare(`SELECT term, COUNT(DISTINCT entryId) df FROM terms WHERE term IN (${placeholders(terms.length)}) GROUP BY term`)
    .all(...terms)
  for (const r of rows) df.set(r.term, r.df)
}

const idfOf = (term) => {
  const d = df.get(term) ?? 0
  return Math.log(1 + (N - d + 0.5) / (d + 0.5))
}
const idfs = terms.map(idfOf)
idfs.sort((a, b) => a - b)

if (args.includes('--peek')) {
  const paired = terms.map((t) => ({ t, df: df.get(t) ?? 0, idf: idfOf(t) }))
  paired.sort((a, b) => a.idf - b.idf)
  console.error('peek lowest idf (本机明细，不外发):')
  for (const p of paired.slice(0, 10)) console.error(`  idf=${p.idf.toFixed(2)} df=${p.df} len=${p.t.length} ${p.t}`)
}

const pct = (p) => idfs.length ? idfs[Math.min(idfs.length - 1, Math.floor(p * idfs.length))] : null
const below = (x) => idfs.filter((v) => v < x).length

const report = {
  N,
  uniqueQueryTerms: terms.length,
  perQueryAvgTerms: Number((terms.length / picked.length).toFixed(2)),
  idfPercentiles: {
    min: idfs[0]?.toFixed(3),
    p25: pct(0.25)?.toFixed(3),
    p50: pct(0.5)?.toFixed(3),
    p75: pct(0.75)?.toFixed(3),
    p90: pct(0.9)?.toFixed(3),
    max: idfs[idfs.length - 1]?.toFixed(3),
  },
  belowFloor: {
    '0.15': below(0.15),
    '0.30': below(0.30),
    '0.50': below(0.50),
    '1.00': below(1.0),
  },
  privacy: '只含聚合分位与计数，不含词原句 / 条目原文 / entryId。',
}
console.log(JSON.stringify(report, null, 2))
db.close()
