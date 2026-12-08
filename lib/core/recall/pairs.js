/**
 * pairs.js —— 检索侧纯数据表：同义改述对（A1 / O-4）、人称消权词表（A5）、人称翻转对（A6）。
 *
 * 人能读改：同义组首词为基准，其余为扩展；命中任一词补同组其他词，扩展权重 0.6。
 * 坏值整行跳过，不抛错。旧称呼 / 外号别名也收进这里的本地延伸档，不接实时成员表（D12）。
 * 停用单字表下沉到 ingest/stopwords.js（入库切词与查询侧共用），这里兼容再导出。
 */

import { STOP_SINGLE, isStopSingle } from '../ingest/stopwords.js'

export { STOP_SINGLE, isStopSingle }

/** 同义改述组：[基准, ...扩展词]。首版少量通用对，后续按 O-10 漏命中复盘补充。 */
export const SYNONYM_PAIRS = [
  ['记得', '记住', '还记得', '记着'],
  ['睡觉', '入睡'],
  ['名字', '叫法', '称呼', '名称'],
  ['由来', '来历', '来源', '出处'],
  ['取名', '起名', '命名'],
  ['心情', '情绪', '感受', '感觉'],
  ['日记', '账本', '便条'],
  ['群里', '群聊', '群消息'],
  ['图片', '照片', '截图'],
]

/**
 * 语境相关档（B 档）：非严格同义，词义随语境变（中饭 / 午饭 / 晚饭 ↔ 吃饭）。
 * 只在查询侧弱扩展，不并入入库词表；权重低于真同义。
 */
export const CONTEXT_PAIRS = [
  ['吃饭', '中饭', '午饭', '晚饭'],
]

/** 语境相关档扩展权重：低于真同义 0.6。 */
export const CONTEXT_WEIGHT = 0.5

/**
 * 硬反义参照表（T-71）：只收最稳的高频极性对立对；规则版不推断语境反义，表外拿不准的放行。
 * 同义组内任一对互为反义，整组剔出扩展——坏组整行跳过，不拆词保留同向词（拆词判同向规则版判不准）。
 * 强度差（有点烦 / 很烦）第一版不跨强度收；情感评价词第一版不做同义扩展，原词各留。
 */
const ANTONYM_PAIRS = [
  ['好', '坏'], ['喜欢', '讨厌'], ['爱', '恨'], ['是', '非'], ['对', '错'],
  ['有', '无'], ['真', '假'], ['同意', '反对'], ['记得', '忘记'],
]

const ANTONYM_KEYS = new Set(
  ANTONYM_PAIRS.map(([a, b]) => [a, b].sort().join('')),
)

/** 两词是否硬反义（仅参照表命中，不做语境推断）。 */
export function isAntonym(a, b) {
  const [x, y] = [String(a ?? ''), String(b ?? '')].sort()
  return ANTONYM_KEYS.has(`${x}${y}`)
}

/** 剔掉组内含硬反义对的整组；组内无反义才保留。 */
export function filterSynonymGroups(groups) {
  return (groups ?? []).filter((group) => {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        if (isAntonym(group[i], group[j])) return false
      }
    }
    return true
  })
}

/** 高频人称 / 代词：打分中消权，不参与主命中计分（A5）。 */
export const PRONOUNS = new Set([
  '我', '你', '他', '她', '它', '咱', '俺', '自己', '人家',
  '咱们', '我们', '你们', '他们', '她们', '咱俩',
])

/** 人称翻转对（A6）：约定 / 承诺类双向命中用。 */
export const PRONOUN_FLIP = {
  我: '你', 你: '我', 咱: '你', 俺: '你', 咱们: '你们', 我们: '你们',
  他: '她', 她: '他',
}

/** 查询词是否人称词。 */
export function isPronoun(term) {
  return PRONOUNS.has(term)
}

/**
 * 同义扩展：给一组查询实词补同组词。
 * @param {string[]} terms 已切词序列
 * @param {string[][]} [extraGroups] 本机追加同义组，与内置组叠加
 * @returns {{ term: string, weight: number }[]} 扩展词（基准词 weight 1，同义词 0.6）
 */
export function expandSynonyms(terms, extraGroups = []) {
  const owned = new Set(terms)
  const out = new Map()
  const groups = filterSynonymGroups([...SYNONYM_PAIRS, ...extraGroups])
  for (const term of terms) {
    for (const group of groups) {
      if (group.includes(term)) {
        for (const other of group) {
          if (!owned.has(other)) out.set(other, 0.6)
        }
      }
    }
  }
  return [...out.entries()].map(([term, weight]) => ({ term, weight, kind: 'synonym' }))
}

/**
 * 语境相关扩展：命中 B 档组内任一词，补同组其他词；弱权重 0.4，只查询侧扩展，不并入入库词表。
 * @param {string[]} terms 已切词序列
 */
export function expandContext(terms) {
  const owned = new Set(terms)
  const out = new Map()
  const groups = filterSynonymGroups(CONTEXT_PAIRS)
  for (const term of terms) {
    for (const group of groups) {
      if (group.includes(term)) {
        for (const other of group) {
          if (!owned.has(other)) out.set(other, CONTEXT_WEIGHT)
        }
      }
    }
  }
  return [...out.entries()].map(([term, weight]) => ({ term, weight, kind: 'context' }))
}

/**
 * 别名扩展：同一实体的标准名 / 群昵称 / 简称互通。
 * 命中组内任一词补同组其他词；别名进召回词（不只打分加权），权重 0.8，介于原词与同义之间。
 * T-72：一个别名出现在两组及以上 = 一对多歧义，该词不参与别名扩展，也不反查同组其他名，
 * 不硬归并到任一实体（与昵称反查歧义留空同口径）。
 * @param {string[]} terms 已切词序列
 * @param {string[][]} [extraGroups] 本机别名单 [标准名, ...别名]
 */
export function expandAliases(terms, extraGroups = []) {
  const groupCount = new Map()
  for (const group of extraGroups) {
    for (const word of new Set(group)) groupCount.set(word, (groupCount.get(word) ?? 0) + 1)
  }
  const ambiguous = new Set([...groupCount].filter(([, n]) => n > 1).map(([w]) => w))
  const owned = new Set(terms)
  const out = new Map()
  for (const term of terms) {
    if (ambiguous.has(term)) continue
    for (const group of extraGroups) {
      if (group.includes(term)) {
        for (const other of group) {
          if (owned.has(other) || ambiguous.has(other)) continue
          out.set(other, 0.8)
        }
      }
    }
  }
  return [...out.entries()].map(([term, weight]) => ({ term, weight, kind: 'alias' }))
}

/** 人称翻转：把查询里的人称词换成对面称谓，作扩展（A6）；不单独进召回，只作打分加权。 */
export function flipPronouns(terms) {
  const out = new Map()
  for (const term of terms) {
    const flipped = PRONOUN_FLIP[term]
    if (flipped && term !== flipped) out.set(flipped, 0.5)
  }
  return [...out.entries()].map(([term, weight]) => ({ term, weight, kind: 'flip' }))
}
