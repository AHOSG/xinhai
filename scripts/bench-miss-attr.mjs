#!/usr/bin/env node
/**
 * recall-miss 逐条归因探针（只读，本机明细）。
 * 从分桶 detail 筛出 recall-miss，join 抽样文本与库内本体原文，供四桶定性。
 * 原句 / entryId / 会话只写本机 json，stdout 只出掩码计数。
 * 用法：node scripts/bench-miss-attr.mjs [--detail scripts/bench-bucket-300.json] [--sample 300] [--seed 7] [--out scripts/bench-miss-attr-detail.json]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { prepareQuery } from '../lib/core/recall/query.js'
import { paths, openDb, buildPool, samplePool, deriveQuery, contentTermN } from './bench-common.mjs'

const args = process.argv.slice(2)
const argVal = (n, d) => { const i = args.indexOf(n); return i === -1 ? d : args[i + 1] }
const detailFile = argVal('--detail', 'scripts/bench-bucket-300.json')
const outFile = argVal('--out', 'scripts/bench-miss-attr-detail.json')
const sampleN = Number(argVal('--sample', 300)) || 300
const seed = Number(argVal('--seed', 7)) || 7

const j = JSON.parse(readFileSync(detailFile, 'utf8'))
const db = openDb(paths().db)
const { pool } = await buildPool(db, { dshHome: paths().dshHome })
const picked = samplePool(pool, sampleN, seed)

const rows = []
for (const r of j.detail) {
  const t = r.tiers.A_default
  if (t.inPool) continue // 只看召回漏：池内无本体
  const c = picked[r.index - 1]
  const query = deriveQuery(c?.text ?? '', r.kind)
  const q = prepareQuery(query)
  const dbRow = c?.entryId
    ? db.prepare('SELECT entryId, role, text, textNorm, tags, topic, identity, tombstone FROM entries WHERE entryId = ?').get(c.entryId)
    : null
  rows.push({
    index: r.index,
    kind: r.kind,
    role: r.role,
    scene: r.scene,
    weakShort: r.weakShort,
    queryTermN: contentTermN(query),
    queryTerms: q.contentTerms,
    entryId: c?.entryId ?? null,
    query,
    sourceText: c?.text ?? null,
    dbText: dbRow?.text ?? null,
    dbTextNorm: dbRow?.textNorm ?? null,
    dbTags: dbRow?.tags ?? null,
    dbTopic: dbRow?.topic ?? null,
    dbIdentity: dbRow?.identity ?? null,
    dbTombstone: dbRow?.tombstone ?? null,
    totalCandidates: t.totalCandidates,
    minScore: t.minScore,
    attr: null, // 四桶定性后回填：empty-pool / synonym-gap / entity-gap / wording-gap / 存疑
    note: null,
  })
}
db.close()

const byKind = {}
for (const r of rows) {
  byKind[r.kind] = (byKind[r.kind] ?? 0) + 1
}
writeFileSync(outFile, JSON.stringify({ schema: 'xinhai-miss-attr/1', counts: byKind, rows }, null, 2), 'utf8')
console.log(JSON.stringify({ recallMiss: byKind, out: outFile }, null, 2))
