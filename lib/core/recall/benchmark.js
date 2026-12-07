/**
 * benchmark.js —— 召回率基准（Recall@K）：阈值 / 降权 / 泛词表标定前的尺子。
 *
 * 纯函数：喂库与用例，返回逐条位次与命中率；不碰写入、不依赖宿主。
 * 用例结构：{ query, match: { sessionId } | { textIncludes }, note }。
 * 正例由人或本机 AI 对照库标注，填进外部 cases 文件；报文只出位次与聚合指标，剥查询句与正例键。
 */

import { search } from './search.js'

/** 判定一条命中是否接近期望条目。 */
export function matches(hit, expect) {
  if (expect.sessionId) return hit.sessionId === expect.sessionId
  if (expect.textIncludes) return hit.textNorm.includes(expect.textIncludes)
  return false
}

/**
 * 归一 / 校验一批用例：兼容裸数组或 `{ cases: [...] }`；丢弃缺查询或缺匹配键的非法条。
 * @param {Array|{cases:Array}} input
 */
export function normalizeCases(input) {
  const list = Array.isArray(input) ? input : input?.cases ?? []
  return list
    .filter((c) => c && typeof c.query === 'string' && c.query.trim() && (c.match?.sessionId || c.match?.textIncludes))
    .map((c) => ({ query: c.query.trim(), match: c.match, note: String(c.note ?? '') }))
}

/**
 * 跑一批基准用例。
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {Array<{query:string, match:object, note?:string}>} cases
 * @param {object} [options] 透传 search（features / minScore / cwd 等）
 */
export function runBenchmark(database, cases, options = {}) {
  return cases.map((c) => {
    const result = search(database, c.query, options)
    const rank = result.hits.findIndex((h) => matches(h, c.match))
    return { query: c.query, note: c.note ?? '', rank: rank === -1 ? null : rank + 1, hit: rank !== -1 }
  })
}

/** Recall@K：期望条目进前 K 的用例占比。 */
export function recallAtK(results, k = 3) {
  if (results.length === 0) return 0
  const hit = results.filter((r) => r.rank !== null && r.rank <= k).length
  return hit / results.length
}

/**
 * 多档聚合：Recall@1/3/5 与位次分布。
 * @param {Array} results runBenchmark 结果
 * @param {number[]} ks 要统计的档位
 */
export function summarize(results, ks = [1, 3, 5]) {
  const total = results.length
  const recall = {}
  for (const k of ks) recall[`@${k}`] = total ? Number(recallAtK(results, k).toFixed(4)) : 0
  const dist = { top1: 0, top2: 0, top3: 0, top4: 0, top5: 0, after5: 0, miss: 0 }
  for (const r of results) {
    if (r.rank == null) dist.miss += 1
    else if (r.rank <= 5) dist[`top${r.rank}`] += 1
    else dist.after5 += 1
  }
  return { total, recall, dist }
}

/**
 * 构造脱敏报文：只出序号 / 位次 / 命中与聚合指标，剥查询句、备注、正例匹配键（sessionId / 正文片段）。
 * @param {Array} results runBenchmark 结果
 * @param {{env?:object}} [meta] 可选库画像（条目数等计数，不含身份）
 */
export function buildReport(results, meta = {}) {
  return {
    schema: 'xinhai-benchmark-report/1',
    exportedAt: new Date().toISOString(),
    env: meta.env ?? {},
    totals: summarize(results),
    cases: results.map((r, i) => ({ index: i + 1, rank: r.rank, hit: r.hit })),
    privacy:
      '本报文只含基准命中位次与聚合指标，不含查询原句、记忆正文、会话 id、目录路径；正例匹配键不随报文带出。',
  }
}
