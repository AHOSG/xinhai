/**
 * query.js —— 查询侧归一与扩展（O-3 / A1 / A5 / A6 / A7）。
 *
 * 入库归一在 writer；这里是查询侧归一：大小写、全半角、标点控制字折叠，
 * 再切词、拆出消权人称词、挂同义与翻转扩展。纯函数，不碰库。
 */

import { splitTerms } from '../ingest/terms.js'
import { isPronoun, isStopSingle, expandSynonyms, flipPronouns } from './pairs.js'

/** 全角 ASCII 转半角，小写化，标点 / 控制字压成空格。 */
export function normalizeQuery(raw) {
  let t = String(raw ?? '').toLowerCase()
  t = t.replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
  t = t.replace(/[^\p{L}\p{N}]+/gu, ' ')
  return t.trim()
}

/** 字符 trigram 集合（A2 覆盖度第二把尺）。 */
export function trigrams(text) {
  const t = String(text ?? '').replace(/\s+/g, '')
  const set = new Set()
  if (t.length < 3) {
    if (t.length > 0) set.add(t)
    return set
  }
  for (let i = 0; i + 3 <= t.length; i++) set.add(t.slice(i, i + 3))
  return set
}

/**
 * 抽连续 CJK 段（≥3 字），供整段子串命中分量。
 * 拉丁 / 数字整词已由 BM25 整词覆盖，这里不重复收；段内不停用字——字面连续才中得了，
 * 带虚词只会更严，拆开反而可能拼出假连续。段天然不含标点 / 空格，匹配时不会跨句。
 */
export function extractPhrases(norm) {
  const seen = new Set()
  const out = []
  for (const frag of String(norm ?? '').split(/\s+/)) {
    for (const seg of frag.match(/[㐀-鿿豈-﫿]+/g) ?? []) {
      if (seg.length >= 3 && !seen.has(seg)) {
        seen.add(seg)
        out.push(seg)
      }
    }
  }
  return out
}

/**
 * 准备查询：归一 → 切词 → 消权人称 → 同义 / 翻转扩展。
 * @param {string} raw
 * @param {{stopSingle?:string[], synonyms?:string[][]}} [custom] 本机追加词表
 * @returns {{norm:string, contentTerms:string[], pronouns:string[], expansions:{term:string,weight:number}[], allTerms:string[], entityTerms:string[], phrases:string[]}}
 */
export function prepareQuery(raw, custom = {}) {
  const norm = normalizeQuery(raw)
  const extraStop = new Set(custom.stopSingle ?? [])
  const allTerms = splitTerms(norm, extraStop)
  const isStopped = (t) => isStopSingle(t) || extraStop.has(t)
  const contentTerms = allTerms.filter((t) => !isPronoun(t) && !isStopped(t))
  const pronouns = allTerms.filter((t) => isPronoun(t))
  const expansions = [...expandSynonyms(contentTerms, custom.synonyms), ...flipPronouns(pronouns)]
  // 实体命中只拿双字及以上词当匹配键，避免单字误贴到昵称 / 作品名上。
  const entityTerms = contentTerms.filter((t) => t.length >= 2)
  const phrases = extractPhrases(norm)
  return { norm, contentTerms, pronouns, expansions, allTerms, entityTerms, phrases }
}
