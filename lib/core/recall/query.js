/**
 * query.js —— 查询侧归一与扩展（O-3 / A1 / A5 / A6 / A7）。
 *
 * 入库归一在 writer；这里是查询侧归一：大小写、全半角、标点控制字折叠，
 * 再切词、拆出消权人称词、挂同义与翻转扩展。纯函数，不碰库。
 */

import { splitTerms } from '../ingest/terms.js'
import { trigrams } from '../ingest/normalize.js'
import { isPronoun, isStopSingle, expandSynonyms, expandContext, expandAliases, flipPronouns } from './pairs.js'

// 向后兼容：trigrams 实现落在 ingest/normalize，查询层再导出供既有引用取用。
export { trigrams } from '../ingest/normalize.js'

const CJK_CHAR = /[㐀-鿿豈-﫿]/u

/** 双字 CJK 词覆盖到的字符并集：相邻双字里的每个字，视为已被该双字证明。 */
function coveredChars(terms) {
  const set = new Set()
  for (const t of terms) {
    if (t.length === 2 && CJK_CHAR.test(t[0]) && CJK_CHAR.test(t[1])) {
      set.add(t[0])
      set.add(t[1])
    }
  }
  return set
}

/** 全角 ASCII 转半角，小写化，标点 / 控制字压成空格。 */
export function normalizeQuery(raw) {
  let t = String(raw ?? '').toLowerCase()
  t = t.replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
  t = t.replace(/[^\p{L}\p{N}]+/gu, ' ')
  return t.trim()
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
 * @param {{stopSingle?:string[], synonyms?:string[][], aliases?:string[][]}} [custom] 本机追加词表
 * @param {{dropCoveredSingle?:boolean}} [opts] dropCoveredSingle：剔被双字覆盖的冗余单字
 * @returns {{norm:string, contentTerms:string[], pronouns:string[], expansions:{term:string,weight:number}[], allTerms:string[], entityTerms:string[], phrases:string[]}}
 */
export function prepareQuery(raw, custom = {}, opts = {}) {
  const norm = normalizeQuery(raw)
  const extraStop = new Set(custom.stopSingle ?? [])
  const allTerms = splitTerms(norm, extraStop)
  const isStopped = (t) => isStopSingle(t) || extraStop.has(t)
  const baseTerms = allTerms.filter((t) => !isPronoun(t) && !isStopped(t))
  const pronouns = allTerms.filter((t) => isPronoun(t))
  // 扩展派生用去重前实词集；被覆盖单字本就弱，不另为它扩同义词。
  const aliasExpansions = expandAliases(baseTerms, custom.aliases)
  const expansions = [
    ...expandSynonyms(baseTerms, custom.synonyms),
    ...expandContext(baseTerms),
    ...aliasExpansions,
    ...flipPronouns(pronouns),
  ]
  // 开关开：被查询内双字相邻覆盖的非停用单字不再单独进召回/打分；独立单字保留。
  const covered = opts.dropCoveredSingle ? coveredChars(baseTerms) : null
  const contentTerms = covered
    ? baseTerms.filter((t) => t.length > 1 || !covered.has(t))
    : baseTerms
  // 实体命中只拿双字及以上词当匹配键，避免单字误贴到昵称 / 作品名上；别名扩展一并纳入匹配。
  const entityTerms = [...new Set([...contentTerms, ...aliasExpansions.map((e) => e.term)])]
    .filter((t) => t.length >= 2)
  const phrases = extractPhrases(norm)
  // 查询侧三元组集合一次备好，打分循环里复用，不再每条候选重算查询三元组。
  const trigramSet = trigrams(norm)
  return { norm, contentTerms, pronouns, expansions, allTerms, entityTerms, phrases, trigramSet }
}
