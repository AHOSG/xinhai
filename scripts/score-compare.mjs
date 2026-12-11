#!/usr/bin/env node
/**
 * T-79 离线对照：覆盖率软降权 / tag 权重两档调参，同一批抽样查询比真答案位次与后排清爽度。
 * 只读帧库、不写库；不改出厂默认，只跑对照。
 *
 * 用法：node scripts/score-compare.mjs [--sample N] [--short]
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

const sample = db
  .prepare("SELECT entryId, textNorm FROM entries WHERE tombstone = 0 AND textNorm != '' ORDER BY date DESC LIMIT ?")
  .all(sampleN)

const DEMOTE = { ...DEFAULTS.features, coverageDemoteEnabled: true }
const BASE_FUSION = DEFAULTS.relevance.fusion

const tiers = [
  { name: '基线', features: DEFAULTS.features, fusion: BASE_FUSION },
  { name: '降权开(λ.3)', features: DEMOTE, fusion: BASE_FUSION },
  { name: 'tag→0.2', features: DEFAULTS.features, fusion: { ...BASE_FUSION, tag: 0.2 } },
  { name: '降权+tag.2', features: DEMOTE, fusion: { ...BASE_FUSION, tag: 0.2 } },
]

function runTier(tier) {
  const agg = { ownRank: [], ownTop5: 0, lowTop5: [], lowTop10: [], gap: [], lowTotal: 0, miss: 0 }
  for (const r of sample) {
    const q = (r.textNorm || '').replace(/\s+/g, ' ').trim().slice(0, shortMode ? 4 : 14)
    const res = search(db, q, { features: tier.features, fusion: tier.fusion, limit: 100 })
    const hits = res.hits
    const own = hits.findIndex((h) => h.entryId === r.entryId)
    if (own === -1) { agg.miss += 1; agg.ownRank.push(99) } else { agg.ownRank.push(own + 1); if (own < 5) agg.ownTop5 += 1 }
    const low = (h) => h.queryTermN > 0 && h.cover < 0.5
    agg.lowTop5.push(hits.slice(0, 5).filter(low).length)
    agg.lowTop10.push(hits.slice(0, 10).filter(low).length)
    agg.lowTotal += hits.filter(low).length
    if (hits.length > 1) agg.gap.push(hits[0].score - hits[hits.length - 1].score)
  }
  const avg = (a) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(2) : '-')
  return {
    平均真答案位次: avg(agg.ownRank),
    进前5: `${agg.ownTop5}/${sample.length}`,
    未进候选: agg.miss,
    前5低覆盖均值: avg(agg.lowTop5),
    前10低覆盖均值: avg(agg.lowTop10),
    头尾分差均值: avg(agg.gap),
    低覆盖总数: agg.lowTotal,
  }
}

console.log(`抽样 ${sample.length} 条｜模式：${shortMode ? '短查询' : '复述整句'}\n`)
for (const tier of tiers) {
  const out = runTier(tier)
  console.log(`【${tier.name}】`)
  for (const [k, v] of Object.entries(out)) console.log(`  ${k}: ${v}`)
  console.log()
}

db.close()
