#!/usr/bin/env node
/**
 * T-79 只读摸底：门槛 / 弱命中 / 覆盖率分布。
 * 只读帧库、不写库、不改配置；复用内核 search，出厂 features 口径（与真机一致）。
 *
 * 用法：node scripts/score-dist.mjs [--sample N]
 */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { search } from '../lib/core/recall/search.js'
import { DEFAULTS } from '../lib/core/config.js'

const args = process.argv.slice(2)
const sampleN = Number(args[args.indexOf('--sample') + 1] ?? 12) || 12
const shortMode = args.includes('--short')

const dbPath = join(homedir(), '.dsh-fish', 'xinhai', 'frames.db')
const db = new DatabaseSync(dbPath, { readOnly: true })

const MIN = DEFAULTS.relevance.minScore
const WEAK = MIN * DEFAULTS.relevance.weakBand

const total = db.prepare("SELECT COUNT(*) c FROM entries WHERE tombstone = 0 AND textNorm != ''").get().c
console.log(`库有效条目：${total}；门槛 ${MIN}；压线带上限 ${WEAK.toFixed(3)}\n`)

const sample = db
  .prepare("SELECT entryId, textNorm FROM entries WHERE tombstone = 0 AND textNorm != '' ORDER BY date DESC LIMIT ?")
  .all(sampleN)

const fmt = (v) => (v == null ? '  -  ' : v.toFixed(3))
const at = (hits, i) => hits[i] ? { score: hits[i].score, cover: hits[i].cover } : null

// 分数直方图桶；cover 分层；分量拆解样本。
const hist = { '≥.35': 0, '.30-.35': 0, '.25-.30': 0, '.20-.25': 0, '.15-.20': 0, '<.15': 0 }
const coverTier = { 'cover=1': { n: 0, sum: 0 }, '.5-1': { n: 0, sum: 0 }, '.25-.5': { n: 0, sum: 0 }, '<.25': { n: 0, sum: 0 } }
let agg = { candidates: 0, passed: 0, lowCover: 0, weakBand: 0, below: 0 }

function bucketScore(s) {
  if (s >= 0.35) return '≥.35'
  if (s >= 0.30) return '.30-.35'
  if (s >= 0.25) return '.25-.30'
  if (s >= 0.20) return '.20-.25'
  if (s >= 0.15) return '.15-.20'
  return '<.15'
}
function tierOf(c) {
  if (c >= 1) return 'cover=1'
  if (c >= 0.5) return '.5-1'
  if (c >= 0.25) return '.25-.5'
  return '<.25'
}
function parts(h) {
  return `rel${fmt(h.relevance)} tri${fmt(h.trigram)} tag${fmt(h.tagN)} ent${fmt(h.entityN)} phr${fmt(h.phraseN)} rec${h.recallBoost ?? 0}`
}

for (const r of sample) {
  const q = (r.textNorm || '').replace(/\s+/g, ' ').trim().slice(0, shortMode ? 4 : 14)
  const res = search(db, q, { features: DEFAULTS.features, limit: 100 })
  const hits = res.hits
  const n = hits.length
  const lowCover = hits.filter((h) => h.queryTermN > 0 && h.cover < 0.5).length
  const weak = hits.filter((h) => h.score < WEAK).length
  const below = hits.filter((h) => h.score < MIN).length
  agg.candidates += res.totalCandidates
  agg.passed += res.total
  agg.lowCover += lowCover
  agg.weakBand += weak
  agg.below += below

  for (const h of hits) {
    hist[bucketScore(h.score)] += 1
    const t = tierOf(h.cover ?? 0)
    coverTier[t].n += 1
    coverTier[t].sum += h.score
  }

  const marks = [1, 3, 5, Math.min(n, 10), n].map((i) => {
    const h = hits[i - 1]
    return h ? `#${i}:${fmt(h.score)}/c${h.cover?.toFixed(2) ?? '-'}` : `#${i}:-`
  }).join('  ')

  const own = hits.findIndex((h) => h.entryId === r.entryId)
  const ownRank = own === -1 ? '未进' : `#${own + 1}`
  const probe = [hits[0], hits[4], hits[n - 1]].filter(Boolean)
  console.log(`Q：${q}`)
  console.log(`  候选 ${res.totalCandidates}｜过门槛 ${res.total}${res.relaxed ? '（放宽轮）' : ''}｜真答案 ${ownRank}｜低覆盖 ${lowCover}｜压线内 ${weak}`)
  console.log(`  ${marks}`)
  for (const h of probe) console.log(`    ${parts(h)}  score=${fmt(h.score)} cover=${(h.cover ?? 0).toFixed(2)}`)
  console.log()
}

console.log('── 分数直方图（全部过门槛条目）──')
for (const [k, v] of Object.entries(hist)) console.log(`  ${k}: ${v}`)
console.log('── 覆盖率分层（条数 / 均分）──')
for (const [k, v] of Object.entries(coverTier)) {
  console.log(`  ${k}: ${v.n} 条｜均分 ${v.n ? (v.sum / v.n).toFixed(3) : '-'}`)
}

console.log('\n── 跨查询汇总 ──')
console.log(`平均候选 ${(agg.candidates / sample.length).toFixed(1)}｜平均过门槛 ${(agg.passed / sample.length).toFixed(1)}`)
console.log(`低覆盖条目合计 ${agg.lowCover}｜压线内合计 ${agg.weakBand}｜门槛下（放宽轮）合计 ${agg.below}`)

db.close()
