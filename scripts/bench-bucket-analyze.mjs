#!/usr/bin/env node
/**
 * 分桶结果二次分析（只读，纯本机）：
 *  - 按门槛分数把「池内有」再拆 below-relax / near-relax / folded-out / rank-beyond5
 *  - weakShort（实词≤1）子集小计、phrase-gap（cover=0）计数
 *  - 挑各类典型样例，query/entryId 只写本机明细，stdout 只出掩码汇总
 * 用法：node scripts/bench-bucket-analyze.mjs --detail scripts/bench-bucket-300.json [--sample 300] [--seed 7]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { paths, openDb, buildPool, samplePool, deriveQuery, contentTermN } from './bench-common.mjs'

const args = process.argv.slice(2)
const argVal = (n, d) => { const i = args.indexOf(n); return i === -1 ? d : args[i + 1] }
const detailFile = argVal('--detail', 'scripts/bench-bucket-300.json')
const sampleN = Number(argVal('--sample', 300)) || 300
const seed = Number(argVal('--seed', 7)) || 7

const j = JSON.parse(readFileSync(detailFile, 'utf8'))
const db = openDb(paths().db)
const { pool } = await buildPool(db, { dshHome: paths().dshHome })
const picked = samplePool(pool, sampleN, seed)
db.close()

function reclassify(t) {
  if (t.rank !== null && t.rank <= 5) return 'hit-top5'
  if (!t.inPool) return 'recall-miss'
  if (!t.inScored) return 'threshold:below-relax'
  if (t.ownScore == null) return 'threshold:below-relax'
  if (t.ownScore < t.relaxedThreshold) return 'threshold:below-relax'
  if (t.ownScore < t.minScore) return 'threshold:near-relax'
  if (!t.inCollapsed) return 'folded-out'
  return 'rank-beyond5'
}

const kinds = ['full', 'short']
const summary = {}
const samples = { full: {}, short: {} }
const LOCAL = { note: 'query/entryId 仅本机明细，不外发', rows: [] }

for (const kind of kinds) {
  const rows = j.detail.filter((r) => r.kind === kind)
  const weak = rows.filter((r) => r.weakShort)
  const bucketOf = (r) => reclassify(r.tiers.A_default)
  const tally = (rs) => {
    const out = {}
    for (const r of rs) { const b = bucketOf(r); out[b] = (out[b] ?? 0) + 1 }
    out.missTotal = rs.filter((r) => r.tiers.A_default.rank === null).length
    out.phraseGap = rs.filter((r) => r.tiers.A_default.ownCover === 0).length
    out.n = rs.length
    return out
  }
  summary[kind] = { all: tally(rows), weakShort: tally(weak), weakShortN: weak.length }

  // 角色分布 / 召回漏细分（空池=零实词 early-return；非空池=词面没召到）/ 排序挤后细分
  const roleCount = {}
  for (const r of rows) roleCount[r.role] = (roleCount[r.role] ?? 0) + 1
  const rm = rows.filter((r) => bucketOf(r) === 'recall-miss')
  summary[kind].recallMiss = {
    total: rm.length,
    emptyPool: rm.filter((r) => r.tiers.A_default.totalCandidates === 0).length,
    nonEmptyPool: rm.filter((r) => r.tiers.A_default.totalCandidates > 0).length,
    byRole: rm.reduce((a, r) => { a[r.role] = (a[r.role] ?? 0) + 1; return a }, {}),
  }
  const rb = rows.filter((r) => bucketOf(r) === 'rank-beyond5')
  summary[kind].rankBeyond = {
    total: rb.length,
    beyondPage: rb.filter((r) => r.tiers.A_default.rank === null).length,
    rank6to100: rb.filter((r) => r.tiers.A_default.rank !== null).length,
    byRole: rb.reduce((a, r) => { a[r.role] = (a[r.role] ?? 0) + 1; return a }, {}),
  }
  summary[kind].roleCount = roleCount

  const by = {}
  for (const r of rows) { const b = bucketOf(r); (by[b] ??= []).push(r) }
  const sampleGroups = {}
  for (const [b, rs] of Object.entries(by)) {
    sampleGroups[b] = rs.slice(0, 5).map((r) => {
      const c = picked[r.index - 1]
      const t = r.tiers.A_default
      LOCAL.rows.push({ index: r.index, kind, role: r.role, scene: r.scene, weakShort: r.weakShort, bucket: b, entryId: c?.entryId, query: deriveQuery(c?.text ?? '', kind), inPool: t.inPool, inScored: t.inScored, inCollapsed: t.inCollapsed, rank: t.rank, ownScore: t.ownScore, ownCover: t.ownCover, minScore: t.minScore, relaxedThreshold: t.relaxedThreshold, totalCandidates: t.totalCandidates })
      return { index: r.index, role: r.role, scene: r.scene, weakShort: r.weakShort, inPool: t.inPool, inScored: t.inScored, inCollapsed: t.inCollapsed, rank: t.rank, ownScore: t.ownScore, ownCover: t.ownCover, minScore: t.minScore, relaxedThreshold: t.relaxedThreshold, totalCandidates: t.totalCandidates }
    })
  }
  samples[kind] = sampleGroups
}

writeFileSync(detailFile.replace(/\.json$/, '-samples.json'), JSON.stringify(LOCAL, null, 2), 'utf8')
console.log(JSON.stringify(summary, null, 2))
console.log('\n样例明细(本机):', detailFile.replace(/\.json$/, '-samples.json'))
