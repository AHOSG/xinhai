#!/usr/bin/env node
/**
 * #608 离线只读探针（挂 T-89 / T-14）：现有正例材料按查询形状分组，拆命中率 / 沉底 / miss 桶。
 *
 * 红线：
 * - 真机库只读打开（readOnly: true），不写库、不删文件、不回写 fish 库；
 * - 不改 lib/ 检索内核、不动出厂默认开关、不改本机 settings.json；
 * - 本探针只落仓内 scripts/；本机留档，禁止 git commit/push；
 * - 明细 json 保留查询句 / entryId / sessionId；对外 report 剥这些与路径，类别用 catN。
 *
 * 口径提醒（结论必须随附）：
 * - 派生查询（从目标条目正文切首段 / 短句）存在自召回偏置，本卷不据此调参；
 * - 类别标签为按查询形状打的临时标签，未人工复核，不据此调参。
 *
 * 用法：node scripts/bench-cat-breakdown.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { paths, openDb, loadLocalFeatures, buildPool, samplePool, deriveQuery, contentTermN, rng, shuffle } from './bench-common.mjs'
import { runBenchmark, summarize } from '../lib/core/recall/benchmark.js'
import { DEFAULTS } from '../lib/core/config.js'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const readJson = (f) => JSON.parse(readFileSync(join(SCRIPT_DIR, f), 'utf8'))

// ---------------------------------------------------------------------------
// 1. 盘点：逐个来源核对结构与可回挂键
// ---------------------------------------------------------------------------

const inventory = { reusable: [], nonReusable: [] }

// 1.1 pilot：私聊 12 条 ×（full/short），持久化 entryId / sessionId / query / 既有位次
const pilot = readJson('bench-detail-pilot.json')
const pilotCases = pilot.detail.map((r) => ({
  source: 'bench-detail-pilot.json',
  role: r.role,
  scene: r.scene,
  kind: r.kind,
  weakShort: Boolean(r.weakShort),
  query: r.query,
  match: { entryId: r.entryId, sessionId: r.sessionId },
  persisted: {
    A_default: r.tiers?.A_default ? { rank: r.tiers.A_default.rank, hit: r.tiers.A_default.hit } : null,
    B_local: r.tiers?.B_local ? { rank: r.tiers.B_local.rank, hit: r.tiers.B_local.hit } : null,
  },
  attr: null,
  replay: false,
}))
inventory.reusable.push({ source: 'bench-detail-pilot.json', n: pilotCases.length, shape: '私聊正例，full/short 双档', matchKey: 'entryId + sessionId', note: '既有 A_default / B_local 位次随明细留存' })

// 1.2 bucket-300 抽样 28 条：持久化 entryId / query / bucket / rank
const samples = readJson('bench-bucket-300-samples.json')
const sampleCases = samples.rows.map((r) => ({
  source: 'bench-bucket-300-samples.json',
  role: r.role,
  scene: r.scene,
  kind: r.kind,
  weakShort: Boolean(r.weakShort),
  query: r.query,
  match: { entryId: r.entryId },
  persisted: { A_default: r.rank != null ? { rank: r.rank, hit: true } : { rank: null, hit: false }, B_local: null },
  attr: r.bucket,
  replay: false,
}))
inventory.reusable.push({ source: 'bench-bucket-300-samples.json', n: sampleCases.length, shape: '300 抽样：hit-top5 / rank-beyond5 / recall-miss 混合', matchKey: 'entryId', note: '既有 bucket 桶标随明细留存' })

// 1.3 miss-attr：25 short + 3 full，人工归因四桶
const missAttr = readJson('bench-miss-attr-detail.json')
const missCases = missAttr.rows.map((r) => ({
  source: 'bench-miss-attr-detail.json',
  role: r.role,
  scene: r.scene,
  kind: r.kind,
  weakShort: Boolean(r.weakShort),
  query: r.query,
  match: { entryId: r.entryId },
  persisted: { A_default: { rank: null, hit: false }, B_local: null },
  attr: r.attr,
  replay: false,
}))
inventory.reusable.push({ source: 'bench-miss-attr-detail.json', n: missCases.length, shape: '300 卷里 recall-miss 人工归因（empty-pool / wording-gap / entity-gap / synonym-gap）', matchKey: 'entryId', note: '归因来自逐条对照库内本体原文的人工判读' })

// 1.4 sink-breakdown：87 条私聊沉底观察卷，持久化 entryId / query / rank / inPool
const sink = readJson('bench-sink-breakdown-detail.json')
const sinkCases = sink.rows.map((r) => ({
  source: 'bench-sink-breakdown-detail.json',
  role: r.role,
  scene: r.scene,
  kind: 'short',
  weakShort: Boolean(r.weakShort),
  query: r.query,
  match: { entryId: r.entryId },
  persisted: { A_default: r.rank != null ? { rank: r.rank, hit: true } : { rank: null, hit: false }, B_local: null },
  attr: r.inPool ? 'in-pool-sink' : 'recall-miss',
  replay: false,
}))
inventory.reusable.push({ source: 'bench-sink-breakdown-detail.json', n: sinkCases.length, shape: '私聊沉底观察卷（短查询为主）', matchKey: 'entryId', note: '既有 rank / inPool 随明细留存' })

// 1.5 无键材料：逐条回挂不了，登记原因
inventory.nonReusable.push({
  source: 'bench-detail-group.json', n: 60, reason: '明细只留 role/scene/kind/weakShort/tiers，未持久化 entryId/sessionId/query；不能直接回挂。可由 bench-group.mjs 同口径确定性重放（committed 群条目 ORDER BY e.date，seed 7 抽样 30）恢复键，本次未据重放卷下结论。',
})
inventory.nonReusable.push({
  source: 'bench-bucket-300.json', n: 600, reason: '300×2 分桶明细，未持久化 entryId/query；不能直接回挂。重放路径：buildPool + samplePool seed 7。',
})
inventory.nonReusable.push({
  source: 'bench-detail-300.json', n: 600, reason: 'AB recall 300 明细（A_default/B_local），未持久化 entryId/query；不能直接回挂。',
})
inventory.nonReusable.push({
  source: 'bench-detail-300-D.json', n: 600, reason: '单折减变体明细，未持久化 entryId/query；不能直接回挂。',
})
inventory.nonReusable.push({
  source: 'bench-report-300.json / bench-report-group.json', n: 0, reason: '聚合报文，无逐条匹配键；仅作既有基准结论对照（full/short、A/B 命中率与 miss 计数）。',
})

// 负例独立沉默卷（T-88）：不计入正例拆解，仅登记
const negatives = readJson('bench-negatives.json')
inventory.negatives = { source: 'bench-negatives.json', n: negatives.cases.length, note: '冷词专名 + 泛词托分两组，独立沉默验收卷，不并入本正例分组。' }

// ---------------------------------------------------------------------------
// 2. 去重（entryId + kind）
// ---------------------------------------------------------------------------
const seen = new Set()
const cases = []
for (const c of [...pilotCases, ...sampleCases, ...missCases, ...sinkCases]) {
  const key = `${c.match.entryId}|${c.kind}`
  if (seen.has(key)) continue
  seen.add(key)
  cases.push(c)
}

// ---------------------------------------------------------------------------
// 3. 临时类别标签（按查询形状；未人工复核）
// ---------------------------------------------------------------------------
const LATIN_RE = /[A-Za-z0-9][A-Za-z0-9._-]*|[vV]\d+\.\d+/
function tempCategory(c) {
  const q = c.query.trim()
  if (c.kind === 'short') return '短查询'
  if (LATIN_RE.test(q)) return '术语混排'
  if (q.length <= 24) return '口语首段'
  return '整句长查询'
}
for (const c of cases) c.category = tempCategory(c)

// ---------------------------------------------------------------------------
// 4. 跑基准：本机 settings 档（镜像生产）为主，DEFAULTS 档对照
// ---------------------------------------------------------------------------
const local = loadLocalFeatures(paths().settings)
const db = openDb(paths().db)

const benchCases = cases.map((c) => ({
  query: c.query,
  match: c.match,
  category: c.category,
  negative: false,
  note: c.source,
}))

function runTier(features) {
  const results = runBenchmark(db, benchCases, { features, limit: 100 })
  const summary = summarize(results, [1, 3, 5])
  return { results, summary }
}

const tierLocal = runTier(local.features)
const tierDefault = runTier(DEFAULTS.features)

// ---------------------------------------------------------------------------
// 5. miss 桶归类（参照 bench-bucket / bench-miss-attr-classify 口径）
// ---------------------------------------------------------------------------
const ATTR_BUCKETS = ['empty-pool', 'wording-gap', 'entity-gap', 'synonym-gap']
function missBucket(c, res) {
  if (res.rank != null) return null
  if (res.candidateCount === 0) return 'empty-pool'
  if (c.attr && ATTR_BUCKETS.includes(c.attr)) return c.attr
  return 'other-gap'
}

const detailRows = cases.map((c, i) => {
  const l = tierLocal.results[i]
  const d = tierDefault.results[i]
  return {
    index: i + 1,
    source: c.source,
    role: c.role,
    scene: c.scene,
    kind: c.kind,
    weakShort: c.weakShort,
    query: c.query,
    match: c.match,
    category: c.category,
    persisted: c.persisted,
    runLocal: { rank: l.rank, hit: l.hit, candidateCount: l.candidateCount, topScore: l.topScore },
    runDefault: { rank: d.rank, hit: d.hit, candidateCount: d.candidateCount, topScore: d.topScore },
    missBucket: missBucket(c, l),
  }
})

// 分类别聚合（两档各一份）
function groupByCategory(results) {
  const out = {}
  results.forEach((r, i) => {
    const cat = r.category ?? '未分类'
    if (!out[cat]) out[cat] = []
    out[cat].push({ r, i })
  })
  const agg = {}
  for (const [cat, rows] of Object.entries(out)) {
    const total = rows.length
    const hit = (k) => rows.filter((x) => x.r.rank != null && x.r.rank <= k).length
    const dist = { top1: 0, top2: 0, top3: 0, top4: 0, top5: 0, after5: 0, miss: 0 }
    for (const { r } of rows) {
      if (r.rank == null) dist.miss += 1
      else if (r.rank <= 5) dist[`top${r.rank}`] += 1
      else dist.after5 += 1
    }
    const missBuckets = {}
    for (const { r, i } of rows) {
      if (r.rank == null) {
        const b = missBucket(cases[i], r)
        missBuckets[b] = (missBuckets[b] ?? 0) + 1
      }
    }
    agg[cat] = {
      total,
      recall: { '@1': total ? +(hit(1) / total).toFixed(4) : 0, '@3': total ? +(hit(3) / total).toFixed(4) : 0, '@5': total ? +(hit(5) / total).toFixed(4) : 0 },
      dist,
      sink: dist.after5 + dist.miss,
      missBuckets,
    }
  }
  return agg
}

const byCatLocal = groupByCategory(tierLocal.results)
const byCatDefault = groupByCategory(tierDefault.results)

// 库画像（计数，不含身份）
const envCounts = {
  dbEntries: db.prepare('SELECT COUNT(*) n FROM entries').get().n,
  dbTombstone: db.prepare('SELECT COUNT(*) n FROM entries WHERE tombstone=1').get().n,
  localFeatureSource: local.source,
}
db.close()

// ---------------------------------------------------------------------------
// 6. 脱敏报文
// ---------------------------------------------------------------------------
const catNames = Object.keys(byCatLocal)
const catCode = Object.fromEntries(catNames.map((n, i) => [n, `cat${i}`]))

// ---------------------------------------------------------------------------
// 6. T-14 人工标注缺口对照（对照 bench-cases.example.json 引导类别）
// ---------------------------------------------------------------------------
const t14Gaps = [
  {
    category: '换说法 / 口语 paraphrase',
    existing: '0 条手写改写；现有 154 条查询全部由目标条目正文派生（首段切 120 / 首词块切 12），与本体词面高度重合。',
    gap: '需补：同一本体的口语近义问法、主动丢部分实词的转述句，测换说法能否召回正确本体。',
  },
  {
    category: '否定式',
    existing: '仅 1 条单字否定代词空池例（「不」，empty-pool），不是完整否定问法。',
    gap: '需补：带否定语义的完整问句（如「不是……的那个」），测否定方向下能否召回正确本体，不被反向条目带偏。',
  },
  {
    category: '术语混排',
    existing: '14 条含拉丁字母 / 版本号 token 的派生句；非人工挑词，随正文切片落入。',
    gap: '需补：真实技术词、专名、代号混排的自然问句，测实体 / 术语路反链。',
  },
  {
    category: '短查询',
    existing: '129 条（弱短卷偏重），其中混有空池、零实词应答噪声；有实词的短查询占比不明。',
    gap: '需补：带实词的真实短查询（词少但有信息量），与零实词噪声分开标注。',
  },
  {
    category: '情绪措辞',
    existing: '0 条。',
    gap: '需补：带情绪 / 语气词 / 感叹口吻的问法，测情绪措辞不压实体命中。',
  },
  {
    category: '边界条文',
    existing: '0 条。',
    gap: '需补：规则、约束、条文、口径类检索问法（如某条规矩 / 边界是怎么定的），测条文类本体召回。',
  },
]

const report = {
  schema: 'xinhai-cat-breakdown/1',
  exportedAt: new Date().toISOString(),
  caveats: {
    derivedQueryBias: '本卷查询多为从目标条目正文派生（首段 / 短句切分），存在自召回偏置；结果只作方向观察，不据此调参。',
    tempLabels: '类别为按查询形状打的临时标签（短查询 / 口语首段 / 整句长查询 / 术语混排），未人工复核；不据此调参。',
    tiers: '主档为本地 settings 档（镜像生产开关），DEFAULTS 出厂档仅作对照。',
    privacy: '报文不含查询原句、记忆正文、entryId、会话 id、目录路径；正例匹配键不随报文带出。',
  },
  env: envCounts,
  inventory: { reusable: inventory.reusable, nonReusable: inventory.nonReusable, negatives: inventory.negatives },
  t14Gaps,
  categories: catNames.map((n) => ({ code: catCode[n], label: n })),
  tiers: {
    local_settings: { totals: tierLocal.summary, byCategory: byCatLocal },
    defaults: { totals: tierDefault.summary, byCategory: byCatDefault },
  },
  cases: detailRows.map((r) => ({
    index: r.index,
    hit: r.runLocal.hit,
    rankLocal: r.runLocal.rank,
    rankDefault: r.runDefault.rank,
    category: catCode[r.category],
    missBucket: r.missBucket,
  })),
}

const detailPath = join(SCRIPT_DIR, 'bench-cat-breakdown-detail.json')
const reportPath = join(SCRIPT_DIR, 'bench-cat-breakdown-report.json')
writeFileSync(detailPath, JSON.stringify(detailRows, null, 2), 'utf8')
writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')

// 控制台简报（脱敏）
const pos = tierLocal.summary
const sinkTotal = pos.dist.after5 + pos.dist.miss
console.log(`可复用正例 ${cases.length} 条（已去重）；临时类别 ${catNames.join(' / ')}`)
console.log(`本机 settings 档：R@1=${pos.recall['@1']} R@3=${pos.recall['@3']} R@5=${pos.recall['@5']}；沉底(after5+miss)=${sinkTotal}`)
for (const [cat, agg] of Object.entries(byCatLocal)) {
  console.log(`  ${catCode[cat]} ${cat}: n=${agg.total} R@1=${agg.recall['@1']} R@3=${agg.recall['@3']} R@5=${agg.recall['@5']} 沉底=${agg.sink} miss桶=${JSON.stringify(agg.missBuckets)}`)
}
console.log(`明细: ${detailPath}`)
console.log(`报文: ${reportPath}`)
