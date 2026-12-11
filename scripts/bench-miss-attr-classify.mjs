#!/usr/bin/env node
/**
 * recall-miss 四桶定性回填（只读分析探针）。
 * 映射来自逐条对照库内本体原文的人工判读；拿不准的标 存疑。
 * 原句/entryId 仅留在本机 detail json，stdout 只出掩码计数。
 * 用法：node scripts/bench-miss-attr-classify.mjs [--in scripts/bench-miss-attr-detail.json]
 */
import { readFileSync, writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
const argVal = (n, d) => { const i = args.indexOf(n); return i === -1 ? d : args[i + 1] }
const inFile = argVal('--in', 'scripts/bench-miss-attr-detail.json')

// kind:index -> [attr, note]
const MAP = {
  'short:19': ['empty-pool', '单字否定代词「不」，零实词，early-return 空池'],
  'short:22': ['empty-pool', '单字「想」，零实词，空池'],
  'short:33': ['wording-gap', '版本号 v0.8.4，分词未反链到条目；cand=0'],
  'short:49': ['wording-gap', '指代词「这次」，群聊正文无该词，弱指代'],
  'short:61': ['wording-gap', '指代词「这次」，本体无该词'],
  'short:66': ['empty-pool', '应答「对」，零实词，空池'],
  'short:72': ['empty-pool', '应答「对」，零实词，空池'],
  'short:101': ['wording-gap', '回执壳「已完成」，高频口语词，召回侧未捞到本体'],
  'short:105': ['entity-gap', '专名 qq-bridge-plus，查询片段 qq 未走实体路反链'],
  'short:111': ['wording-gap', '指代词「这次」，群聊引用正文'],
  'short:149': ['wording-gap', '指代词「这次」，群聊引用正文'],
  'short:154': ['wording-gap', '日期号「11」，单字数字，本体为 11-28'],
  'short:164': ['empty-pool', '应答「对」，零实词，空池'],
  'short:167': ['synonym-gap', '「用量」与本体「省 token」近义，同义组未覆盖；存疑'],
  'short:179': ['wording-gap', '路径前缀 @C，单字母 C 单字不成立；本体为完整路径'],
  'short:180': ['empty-pool', '应答「对」，零实词，空池'],
  'short:182': ['empty-pool', '纯序号「③」，零实词，空池'],
  'short:186': ['wording-gap', '日期号「11」，本体为 11-18'],
  'short:189': ['wording-gap', '指代词「这次」，本体无该词'],
  'short:227': ['wording-gap', '路径入库归一化为占位符〈路径〉，原始路径词面对不上；存疑'],
  'short:245': ['wording-gap', '路径前缀 @C，单字母不成立'],
  'short:250': ['empty-pool', '应答「对」，零实词，空池'],
  'short:279': ['wording-gap', '指代词「这次」，群聊引用正文'],
  'short:285': ['wording-gap', '路径前缀单字母 C'],
  'short:291': ['wording-gap', '指代词「这次」，本体仅「收到吗」'],
  'full:149': ['wording-gap', '群聊模板壳前缀，本体为另一条群回复；同群不同条'],
  'full:227': ['wording-gap', '路径原文逐字相同，但入库归一化为〈路径〉占位符；存疑'],
  'full:279': ['wording-gap', '群聊模板壳前缀，本体为另一条群回复'],
}

const j = JSON.parse(readFileSync(inFile, 'utf8'))
const buckets = ['empty-pool', 'synonym-gap', 'entity-gap', 'wording-gap']
const summary = {}
for (const r of j.rows) {
  const key = `${r.kind}:${r.index}`
  const [attr, note] = MAP[key] ?? ['存疑', '未映射，待人工复核']
  r.attr = attr
  r.note = note
  const s = (summary[r.kind] ??= { n: 0, weakShort: 0, emptyPool: 0, nonEmptyPool: 0, byBucket: {}, weakByBucket: {} })
  s.n++
  if (r.weakShort) s.weakShort++
  if (r.totalCandidates === 0) s.emptyPool++
  else s.nonEmptyPool++
  s.byBucket[attr] = (s.byBucket[attr] ?? 0) + 1
  if (r.weakShort) s.weakByBucket[attr] = (s.weakByBucket[attr] ?? 0) + 1
}
writeFileSync(inFile, JSON.stringify(j, null, 2), 'utf8')
console.log(JSON.stringify(summary, null, 2))
