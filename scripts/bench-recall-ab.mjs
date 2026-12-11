#!/usr/bin/env node
/**
 * 心海离线 A/B 召回对照（只读帧库，不写库、不改出厂默认）。
 *
 * 口径：
 *   - 解析 v4 zstd → entryId 对库；committed 且 tombstone=0 算正例，其余进观察批。
 *   - 同一批正例各跑两档：A 出厂默认（DEFAULTS.features 全关）；B 本机装配（settings.json 全开）。
 *   - 查询两层：full=整句复述（截断上限）；short=前段短句。
 *   - 报文默认脱敏：不带查询原句 / entryId / 会话 id / 路径；--detail 落本机明细回看。
 *
 * 用法：
 *   node scripts/bench-recall-ab.mjs [--sample N] [--tier full|short|both] [--seed S]
 *        [--files M] [--detail <file.json>] [--report]
 */
import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { listSessionFiles, ingestFile } from '../lib/fish/ingest/collect.js'
import { search } from '../lib/core/recall/search.js'
import { prepareQuery } from '../lib/core/recall/query.js'
import { DEFAULTS } from '../lib/core/config.js'

const args = process.argv.slice(2)
const argVal = (name, def) => {
  const i = args.indexOf(name)
  return i === -1 ? def : args[i + 1]
}
const sampleN = Number(argVal('--sample', 12)) || 12
const tierKind = argVal('--tier', 'both')
const seed = Number(argVal('--seed', 7)) || 7
const fileCap = Number(argVal('--files', 0)) || 0
const report = args.includes('--report')
const detailFile = argVal('--detail', '')
const sceneFilter = argVal('--scene', '')
const tierSel = argVal('--tiers', 'A_default,B_local')

// ---- 确定性洗牌（mulberry32）----
function rng(seedValue) {
  let a = seedValue >>> 0
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function shuffle(list, rand) {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

// ---- 路径 ----
const dshHome = join(homedir(), '.dsh')
const dbPath = join(homedir(), '.dsh-fish', 'xinhai', 'frames.db')
const settingsPath = join(dshHome, 'state', 'dsh-fish-xinhai', 'settings.json')

// ---- 读本机装配 features（B 档）----
function loadLocalFeatures() {
  if (existsSync(settingsPath)) {
    try {
      const json = JSON.parse(readFileSync(settingsPath, 'utf8'))
      if (json?.features && typeof json.features === 'object') return { features: json.features, source: 'settings.json' }
    } catch {
      /* 坏件回落全真 */
    }
  }
  const allOn = Object.fromEntries(Object.keys(DEFAULTS.features).map((k) => [k, true]))
  return { features: allOn, source: 'all-on-fallback' }
}

const db = new DatabaseSync(dbPath, { readOnly: true })

const committedIds = new Set(
  db
    .prepare(
      `SELECT e.entryId FROM entries e
       JOIN frames f ON f.frameId=e.frameId
       JOIN ingest_batches b ON b.batchId=f.batchId
       WHERE e.tombstone=0 AND b.status='committed'`,
    )
    .all()
    .map((r) => r.entryId),
)
const liveIds = new Set(db.prepare('SELECT entryId FROM entries WHERE tombstone=0').all().map((r) => r.entryId))
const tombIds = new Set(db.prepare('SELECT entryId FROM entries WHERE tombstone=1').all().map((r) => r.entryId))

// ---- 解析全部会话，分正例 / 观察批 ----
const files = await listSessionFiles(dshHome)
const pool = []
const observation = []
const emptyBody = { outbound: 0, inbound: 0 }

const sessionList = fileCap > 0 ? files.slice(0, fileCap) : files
for (const f of sessionList) {
  let doc
  try {
    doc = await ingestFile(f.file, { id: f.id })
  } catch (error) {
    observation.push({ role: 'parse', reason: `parse-fail:${String(error?.message ?? error).slice(0, 80)}` })
    continue
  }
  const scene = doc.session?.scene ?? 'private'
  for (const en of doc.frames.flatMap((fr) => fr.entries)) {
    const text = String(en.text ?? '').replace(/\s+/g, ' ').trim()
    if (!text) { emptyBody[en.role] = (emptyBody[en.role] ?? 0) + 1; continue }
    const base = { entryId: en.entryId, sessionId: f.id, role: en.role, scene, sourceKind: en.sourceKind, text }
    if (committedIds.has(en.entryId)) pool.push(base)
    else if (tombIds.has(en.entryId)) observation.push({ ...base, reason: 'tombstone' })
    else if (liveIds.has(en.entryId)) observation.push({ ...base, reason: 'live-uncommitted' })
    else observation.push({ ...base, reason: 'not-in-db' })
  }
}

if (sceneFilter) {
  for (const p of pool) if (p.scene !== sceneFilter) observation.push({ ...p, reason: 'scene-filtered' })
  for (let i = pool.length - 1; i >= 0; i--) if (pool[i].scene !== sceneFilter) pool.splice(i, 1)
}

// ---- 分层抽样：inbound / outbound 均衡，会话打散 ----
const rand = rng(seed)
const byRole = { inbound: shuffle(pool.filter((p) => p.role === 'inbound'), rand), outbound: shuffle(pool.filter((p) => p.role === 'outbound'), rand) }
const picked = []
let bi = 0, bo = 0
while (picked.length < Math.min(sampleN, pool.length) && (bi < byRole.inbound.length || bo < byRole.outbound.length)) {
  if (bi < byRole.inbound.length && picked.length % 2 === 0) picked.push(byRole.inbound[bi++])
  else if (bo < byRole.outbound.length) picked.push(byRole.outbound[bo++])
  else if (bi < byRole.inbound.length) picked.push(byRole.inbound[bi++])
}

// ---- 查询派生 ----
const FULL_LIMIT = 120
const SHORT_LIMIT = 12
function deriveQuery(text, kind) {
  if (kind === 'full') return text.slice(0, FULL_LIMIT)
  // 短句：按标点 / 空白切段，剥掉开头 markdown 符号与标点，取首个非空片段
  const chunks = text.split(/[\s，。！？!?；;：:、…—()（）【】\[\]"“”'‘’#>*\-_/]+/).map((s) => s.trim()).filter(Boolean)
  const head = chunks[0] ?? text
  return head.slice(0, SHORT_LIMIT)
}
function contentTermN(q) {
  return prepareQuery(q).contentTerms.length
}

// ---- 两档 ----
const local = loadLocalFeatures()
const ALL_TIERS = [
  { name: 'A_default', features: DEFAULTS.features },
  { name: 'B_local', features: local.features },
  { name: 'D_singleDrop', features: { ...DEFAULTS.features, dropCoveredSingleEnabled: true } },
]
const TIERS = ALL_TIERS.filter((t) => tierSel.split(',').map((s) => s.trim()).includes(t.name))
const flagDiff = Object.keys(DEFAULTS.features)
  .filter((k) => Boolean(DEFAULTS.features[k]) !== Boolean(local.features[k]))
  .map((k) => ({ key: k, A: Boolean(DEFAULTS.features[k]), B: Boolean(local.features[k]) }))

const kinds = tierKind === 'both' ? ['full', 'short'] : [tierKind]

// ---- 逐条跑 ----
const detail = []
const agg = {}
for (const kind of kinds) {
  agg[kind] = {}
  for (const tier of TIERS) {
    agg[kind][tier.name] = {
      n: 0, recall1: 0, recall3: 0, recall5: 0, top5: 0, miss: 0,
      rankSum: 0, hitN: 0, candSum: 0, lowTop5: [], lowTop10: [], gap: [], ownCover: [],
      relaxed: 0, weakShort: 0,
    }
  }
}

for (const [idx, c] of picked.entries()) {
  for (const kind of kinds) {
    const query = deriveQuery(c.text, kind)
    const weakShort = kind === 'short' && contentTermN(query) <= 1
    const row = { index: idx + 1, role: c.role, scene: c.scene, kind, weakShort, queries: {}, tiers: {} }
    if (!report) row.query = query
    if (!report) row.entryId = c.entryId
    if (!report) row.sessionId = c.sessionId

    for (const tier of TIERS) {
      const res = search(db, query, { features: tier.features, limit: 100 })
      const own = res.hits.findIndex((h) => h.entryId === c.entryId)
      const rank = own === -1 ? null : own + 1
      const low = (h) => h.queryTermN > 0 && h.cover < 0.5
      const ownHit = own === -1 ? null : res.hits[own]
      const a = agg[kind][tier.name]
      a.n++
      a.candSum += res.totalCandidates
      if (res.relaxed) a.relaxed++
      if (weakShort) a.weakShort++
      if (rank === null) {
        a.miss++
      } else {
        a.hitN++
        a.rankSum += rank
        if (rank <= 1) a.recall1++
        if (rank <= 3) a.recall3++
        if (rank <= 5) { a.recall5++; a.top5++ }
        if (ownHit) a.ownCover.push(ownHit.cover ?? 1)
      }
      a.lowTop5.push(res.hits.slice(0, 5).filter(low).length)
      a.lowTop10.push(res.hits.slice(0, 10).filter(low).length)
      if (res.hits.length > 1) a.gap.push(res.topScore - res.tailScore)

      row.tiers[tier.name] = {
        rank, hit: rank !== null, totalCandidates: res.totalCandidates, relaxed: res.relaxed,
        lowTop5: res.hits.slice(0, 5).filter(low).length,
        lowTop10: res.hits.slice(0, 10).filter(low).length,
        ownCover: ownHit ? Number((ownHit.cover ?? 1).toFixed(2)) : null,
        topScore: res.topScore == null ? null : Number(res.topScore.toFixed(3)),
        tailScore: res.tailScore == null ? null : Number(res.tailScore.toFixed(3)),
      }
    }
    detail.push(row)
  }
}

// ---- 聚合 ----
const mean = (arr) => (arr.length ? arr.reduce((x, y) => x + y, 0) / arr.length : null)
const pct = (v, n) => (n ? Number(((v / n) * 100).toFixed(1)) : null)

function summarize(a) {
  return {
    n: a.n,
    recall1: pct(a.recall1, a.n), recall3: pct(a.recall3, a.n), recall5: pct(a.recall5, a.n),
    top5: `${a.top5}/${a.n}`,
    miss: a.miss,
    avgRank: a.hitN ? Number((a.rankSum / a.hitN).toFixed(2)) : null,
    avgCandidates: a.n ? Number((a.candSum / a.n).toFixed(1)) : null,
    avgLowTop5: mean(a.lowTop5) == null ? null : Number(mean(a.lowTop5).toFixed(2)),
    avgLowTop10: mean(a.lowTop10) == null ? null : Number(mean(a.lowTop10).toFixed(2)),
    avgGap: mean(a.gap) == null ? null : Number(mean(a.gap).toFixed(3)),
    avgOwnCover: mean(a.ownCover) == null ? null : Number(mean(a.ownCover).toFixed(2)),
    relaxed: a.relaxed,
    weakShort: a.weakShort,
  }
}

const reportAgg = {}
for (const kind of kinds) {
  reportAgg[kind] = {}
  for (const tier of TIERS) reportAgg[kind][tier.name] = summarize(agg[kind][tier.name])
  const A = agg[kind].A_default
  for (const tier of TIERS) {
    if (tier.name === 'A_default' || !A) continue
    const X = agg[kind][tier.name]
    reportAgg[kind][`delta_${tier.name}_minus_A`] = {
      recall1: Number((pct(X.recall1, X.n) - pct(A.recall1, A.n)).toFixed(1)),
      recall3: Number((pct(X.recall3, X.n) - pct(A.recall3, A.n)).toFixed(1)),
      recall5: Number((pct(X.recall5, X.n) - pct(A.recall5, A.n)).toFixed(1)),
      avgRank: (A.hitN && X.hitN) ? Number((X.rankSum / X.hitN - A.rankSum / A.hitN).toFixed(2)) : null,
      miss: X.miss - A.miss,
    }
  }
}

const obsByReason = {}
for (const o of observation) obsByReason[o.reason] = (obsByReason[o.reason] ?? 0) + 1
const poolByRole = { inbound: pool.filter((p) => p.role === 'inbound').length, outbound: pool.filter((p) => p.role === 'outbound').length }
const poolByScene = {}
for (const p of pool) poolByScene[p.scene] = (poolByScene[p.scene] ?? 0) + 1

const out = {
  schema: 'xinhai-ab-recall/1',
  env: {
    sessionFiles: files.length,
    poolPositive: pool.length,
    poolByRole, poolByScene,
    observation: observation.length, obsByReason, emptyBody,
    sampled: picked.length,
    sampledByRole: { inbound: picked.filter((p) => p.role === 'inbound').length, outbound: picked.filter((p) => p.role === 'outbound').length },
    localFeatureSource: local.source,
  },
  flagDiff,
  tiers: reportAgg,
  privacy: '报文只含位次 / 聚合指标与计数，不含查询原句、记忆正文、entryId、会话 id、目录路径。',
}

if (detailFile) writeFileSync(detailFile, JSON.stringify({ out, detail }, null, 2), 'utf8')

if (report) {
  console.log(JSON.stringify(out, null, 2))
} else {
  console.log(`会话源 ${out.env.sessionFiles}｜正例池 ${out.env.poolPositive}（inbound ${poolByRole.inbound} / outbound ${poolByRole.outbound}）｜观察批 ${out.env.observation}`, obsByReason)
  console.log(`抽样 ${out.env.sampled}（inbound ${out.env.sampledByRole.inbound} / outbound ${out.env.sampledByRole.outbound}）｜B 档来源 ${local.source}`)
  console.log('开关差异:', flagDiff.map((d) => `${d.key}: A=${d.A} B=${d.B}`).join('；') || '无')
  for (const kind of kinds) {
    console.log(`\n【${kind}】`)
    for (const tier of TIERS) {
      console.log(`  ${tier.name}:`, JSON.stringify(reportAgg[kind][tier.name]))
    }
  for (const [dk, dv] of Object.entries(reportAgg[kind]).filter(([k]) => k.startsWith('delta_'))) {
    console.log(`  Δ ${dk}:`, JSON.stringify(dv))
  }
  }
  if (detailFile) console.log(`\n明细已写: ${detailFile}`)
}

db.close()
