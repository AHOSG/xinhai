/**
 * terms.js —— 切词与词频派生（A2 trigram 覆盖的字 + 双字基础；O-2 高频词入库）。
 *
 * CJK：实词单字 + 相邻双字滑窗；拉丁 / 数字串整词保留。高频功能字 / 虚字（停用单字）
 * 入库侧不进倒排，双字与实词单字保留；人称消权在检索侧处理。
 */

import { isStopSingle } from './stopwords.js'

/** 单字是否停用：内置表 ∪ 本机追加集。非单字一律 false。 */
function stoppedSingle(term, extraStop) {
  return term.length === 1 && (isStopSingle(term) || extraStop?.has(term))
}

/** 切词，返回含重复的 token 序列（供词频统计）。 */
export function splitTerms(text, extraStop) {
  const t = String(text ?? '').toLowerCase()
  const tokens = []

  const latin = t.match(/[a-z0-9][a-z0-9_.\-+#]*/g) ?? []
  tokens.push(...latin)

  const cjk = t.match(/[㐀-鿿豈-﫿]+/g) ?? []
  for (const seg of cjk) {
    for (let i = 0; i < seg.length; i++) {
      if (!stoppedSingle(seg[i], extraStop)) tokens.push(seg[i])
      if (i + 1 < seg.length) tokens.push(seg.slice(i, i + 2))
    }
  }
  return tokens.filter(Boolean)
}

/** 词频统计，返回按频次降序的 [{ term, tf }]。 */
export function termFrequencies(text, extraStop) {
  const map = new Map()
  for (const term of splitTerms(text, extraStop)) {
    map.set(term, (map.get(term) ?? 0) + 1)
  }
  return [...map.entries()]
    .map(([term, tf]) => ({ term, tf }))
    .sort((a, b) => b.tf - a.tf)
}

/** 取前 n 个高频词，供 O-2 入库派生量。 */
export function topTerms(text, n = 6) {
  return termFrequencies(text).slice(0, n).map((x) => x.term)
}
