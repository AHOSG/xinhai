/**
 * 召回率基准框架（Recall@3）：真机阈值 / 降权 / 泛词表标定前的尺子。
 *
 * 本文件用夹具库自检框架逻辑：每条 case 给一个真实风格查询 + 期望条目匹配键，
 * 看期望条目是否进前 3。真机正例（查询 + 期望条目片段）后续补进 scripts 基准脚本，
 * 不在本测试里依赖真机库。
 *
 * 指标：Recall@3 = 期望条目进前 3 的 case 数 / 总 case 数。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../lib/core/db.js'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { ingestSession } from '../lib/core/store/writer.js'
import { runBenchmark, recallAtK, normalizeCases, summarize, buildReport } from '../lib/core/recall/benchmark.js'

let tmp
let db
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-bench-'))
  db = openDb(join(tmp, 'bench.db')).db

  const TS = 1733452800000
  const line = (obj) => JSON.stringify(obj)
  const sess = (id, userText, assistantText, cwd = 'C:/x') => [
    line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } }),
    line({ type: 'assistant/message', seq: 4, time: TS + 2000, data: { turn: 1, message: { content: [{ type: 'text', text: assistantText }] } } }),
  ].join('\n')

  ingestSession(db, parseSession(sess('session-A', '帮我看下星图的环带结构', '好的，环带分内外两层。'), { id: 'session-A' }))
  ingestSession(db, parseSession(sess('session-B', '今天中午吃饭了', '吃了米饭和青菜。'), { id: 'session-B' }))
  ingestSession(db, parseSession(sess('session-C', '我在重读《剑来》这本小说', '记下了，剑来的事。'), { id: 'session-C' }))
  ingestSession(db, parseSession(sess('session-D', '量子灯塔的坐标记一下', '记下了。'), { id: 'session-D' }))
})

after(() => {
  db?.close()
  rmSync(tmp, { recursive: true, force: true })
})

/**
 * 基准用例：query 为查询词；match 命中判定（按 sessionId 或正文片段）；note 备注。
 * 真机正例照此结构补到 scripts/recall-benchmark.mjs。
 */
const CASES = [
  { query: '星图环带', match: { sessionId: 'session-A' }, note: '词面强匹配' },
  { query: '午饭', match: { sessionId: 'session-B' }, note: '语境相关档对上「吃饭」' },
  { query: '剑来', match: { sessionId: 'session-C' }, note: '作品名实体' },
  { query: '量子灯塔', match: { sessionId: 'session-D' }, note: '专有名词' },
]

/**
 * 难例组（T-14）：近义 / 口语 paraphrase，丢部分实词后可能召不回。
 * 只跑框架出位次，不硬断言进前 3、不据此调参；真机尺子上观察这类改写的漏召位次。
 */
const HARD_CASES = [
  { query: '外环内环是怎么分的', match: { sessionId: 'session-A' }, note: '口语近义改写·难例' },
  { query: '那本小说叫什么来着', match: { sessionId: 'session-C' }, note: '作品名近义提问·难例' },
]

/** 负例沉默卷（T-88）：与夹具库四条无词面 / 实体关联，不带 match。 */
const NEG_CASES = [
  { query: '深海捕捞配额', negative: true, category: '负例·冷词专名', note: '应沉默' },
]

test('基准框架自检：夹具正例全部进前 3，Recall@3 = 1', () => {
  const results = runBenchmark(db, CASES)
  for (const r of results) {
    assert.ok(r.hit, `查询「${r.query}」未召回期望条目（${r.note}）`)
  }
  assert.equal(recallAtK(results, 3), 1)
})

test('基准难例组：框架正常出位次与命中标记，不硬断言召回、不据此调参', () => {
  const results = runBenchmark(db, HARD_CASES)
  assert.equal(results.length, HARD_CASES.length)
  for (const r of results) {
    assert.ok(r.rank === null || Number.isInteger(r.rank), `位次非法：${r.query}`)
    assert.equal(typeof r.hit, 'boolean')
  }
})

test('normalizeCases：兼容裸数组与 cases 包裹，滤掉缺查询 / 缺匹配键的非法条', () => {
  const input = {
    cases: [
      { query: '  星图环带  ', match: { sessionId: 'session-A' }, note: '保留' },
      { query: '晚饭', match: { textIncludes: '米饭' } },
      { query: '', match: { sessionId: 'x' } },
      { query: '缺匹配键' },
      null,
    ],
  }
  const out = normalizeCases(input)
  assert.equal(out.length, 2)
  assert.equal(out[0].query, '星图环带')
  assert.equal(out[0].note, '保留')

  const bare = normalizeCases([{ query: '剑来', match: { sessionId: 'session-C' } }])
  assert.equal(bare.length, 1)
})

test('summarize：多档 Recall 与位次分布', () => {
  const results = [
    { query: 'a', note: '', rank: 1, hit: true },
    { query: 'b', note: '', rank: 3, hit: true },
    { query: 'c', note: '', rank: 6, hit: true },
    { query: 'd', note: '', rank: null, hit: false },
  ]
  const s = summarize(results)
  assert.equal(s.total, 4)
  assert.equal(s.recall['@1'], 0.25)
  assert.equal(s.recall['@3'], 0.5)
  assert.equal(s.recall['@5'], 0.5)
  assert.equal(s.dist.top1, 1)
  assert.equal(s.dist.top3, 1)
  assert.equal(s.dist.after5, 1)
  assert.equal(s.dist.miss, 1)
})

test('buildReport：剥查询句 / 备注 / 正例键，只留序号位次与聚合', () => {
  const results = [
    { query: '星图环带结构原文句', note: '词面强匹配', rank: 2, hit: true },
    { query: '晚饭吃了啥', note: '同义改述', rank: null, hit: false },
  ]
  const report = buildReport(results, { env: { entries: 42 } })
  assert.equal(report.schema, 'xinhai-benchmark-report/1')
  assert.equal(report.env.entries, 42)
  assert.equal(report.cases.length, 2)
  assert.deepEqual(report.cases[0], { index: 1, rank: 2, hit: true, negative: false, passedFloor: false })
  assert.deepEqual(report.cases[1], { index: 2, rank: null, hit: false, negative: false, passedFloor: false })

  const text = JSON.stringify(report)
  assert.ok(!text.includes('星图环带结构原文句'))
  assert.ok(!text.includes('晚饭吃了啥'))
  assert.ok(!text.includes('词面强匹配'))
  assert.ok(!text.includes('session-A'))
  assert.ok(!text.includes('米饭和青菜'))
  assert.ok(report.privacy.length > 0)
})

test('normalizeCases：负例带 negative 标记放行，不带匹配键也保留；缺标记又缺匹配键仍滤掉', () => {
  const input = {
    cases: [
      { query: '深海捕捞配额', negative: true, category: '负例·冷词专名' },
      { query: '剑来', match: { sessionId: 'session-C' }, category: '作品名实体' },
      { query: '既无标记也无匹配键' },
    ],
  }
  const out = normalizeCases(input)
  assert.equal(out.length, 2)
  const neg = out.find((c) => c.negative)
  assert.ok(neg)
  assert.equal(neg.match, null)
  assert.equal(neg.category, '负例·冷词专名')
  const pos = out.find((c) => !c.negative)
  assert.equal(pos.category, '作品名实体')

  const bare = normalizeCases([{ query: '  深海配额  ', negative: true }])
  assert.equal(bare.length, 1)
  assert.equal(bare[0].query, '深海配额')
  assert.equal(bare[0].category, '未分类')
})

test('runBenchmark：负例不找期望条目，记候选数 / 最高分 / 是否过线，rank 恒空、hit 恒假', () => {
  const results = runBenchmark(db, NEG_CASES)
  assert.equal(results.length, 1)
  const r = results[0]
  assert.equal(r.negative, true)
  assert.equal(r.rank, null)
  assert.equal(r.hit, false)
  assert.equal(typeof r.candidateCount, 'number')
  assert.ok(r.topScore === null || typeof r.topScore === 'number')
  assert.equal(typeof r.passedFloor, 'boolean')
})

test('summarize：正例 Recall 与负例沉默 / 误召分开统计，并按 category 分组拆解', () => {
  const results = [
    { query: 'a', note: '', category: '术语混排', negative: false, rank: 1, hit: true, candidateCount: 3, topScore: 0.5, passedFloor: false },
    { query: 'b', note: '', category: '术语混排', negative: false, rank: null, hit: false, candidateCount: 2, topScore: 0.1, passedFloor: false },
    { query: 'c', note: '', category: '负例·冷词', negative: true, rank: null, hit: false, candidateCount: 0, topScore: null, passedFloor: false },
    { query: 'd', note: '', category: '负例·冷词', negative: true, rank: null, hit: false, candidateCount: 1, topScore: 0.3, passedFloor: true },
  ]
  const s = summarize(results)
  assert.equal(s.total, 2)
  assert.equal(s.recall['@1'], 0.5)
  assert.equal(s.negative.total, 2)
  assert.equal(s.negative.falseHit, 1)
  assert.equal(s.negative.silent, 1)
  assert.equal(s.negative.topScoreMax, 0.3)
  assert.equal(s.byCategory['术语混排'].total, 2)
  assert.equal(s.byCategory['负例·冷词'].negative.falseHit, 1)
  assert.equal(s.byCategory['负例·冷词'].negative.silent, 1)
})

test('buildReport：负例带出 negative / passedFloor，仍剥查询句、备注与类别名', () => {
  const results = [
    { query: '深海捕捞配额原句', note: '负例备注', category: '负例·冷词', negative: true, rank: null, hit: false, candidateCount: 0, topScore: null, passedFloor: false },
  ]
  const report = buildReport(results, { env: { entries: 42 } })
  assert.deepEqual(report.cases[0], { index: 1, rank: null, hit: false, negative: true, passedFloor: false })
  const text = JSON.stringify(report)
  assert.ok(!text.includes('深海捕捞配额原句'))
  assert.ok(!text.includes('负例备注'))
  assert.ok(!text.includes('负例·冷词'))
})
