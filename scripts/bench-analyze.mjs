#!/usr/bin/env node
/** 明细汇总（本机回看，含查询句/entryId，不外发）。用法：node scripts/bench-analyze.mjs <detail.json> */
import { readFileSync } from 'node:fs'
const file = process.argv[2] ?? 'scripts/bench-detail-300.json'
const j = JSON.parse(readFileSync(file, 'utf8'))
const d = j.detail

const by = (arr, fn) => arr.reduce((m, x) => { const k = fn(x); (m[k] = m[k] ?? []).push(x); return m }, {})

for (const kind of ['full', 'short']) {
  const rows = d.filter((r) => r.kind === kind)
  console.log(`\n===== ${kind} n=${rows.length} =====`)
  for (const tier of ['A_default', 'B_local']) {
    const miss = rows.filter((r) => r.tiers[tier].rank === null)
    const deep = rows.filter((r) => r.tiers[tier].rank !== null && r.tiers[tier].rank > 5)
    const byRole = by(miss, (r) => r.role)
    console.log(`-- ${tier}: miss=${miss.length} 后排(>5)=${deep.length}`)
    for (const [role, list] of Object.entries(byRole)) console.log(`   miss ${role}: ${list.length}`)
  }
  // 弱短句子集
  const weak = rows.filter((r) => r.weakShort)
  if (weak.length) {
    for (const tier of ['A_default', 'B_local']) {
      const miss = weak.filter((r) => r.tiers[tier].rank === null).length
      console.log(`   弱短句(${weak.length}) ${tier} miss=${miss} R@5=${weak.filter((r) => r.tiers[tier].rank && r.tiers[tier].rank <= 5).length}/${weak.length}`)
    }
  }
  // 双方都 miss
  const bothMiss = rows.filter((r) => r.tiers.A_default.rank === null && r.tiers.B_local.rank === null)
  console.log(`   两档都 miss: ${bothMiss.length}`)
  // B 比 A 掉出前5 / A 进前5 B 没进
  const aOkBNo = rows.filter((r) => (r.tiers.A_default.rank ?? 99) <= 5 && (r.tiers.B_local.rank ?? 99) > 5)
  const bOkANo = rows.filter((r) => (r.tiers.B_local.rank ?? 99) <= 5 && (r.tiers.A_default.rank ?? 99) > 5)
  console.log(`   A 进前5 而 B 没进: ${aOkBNo.length}；B 进前5 而 A 没进: ${bOkANo.length}`)
}

// 典型 miss / 后排样例（short+full 各几条，本机回看）
console.log('\n== 样例（本机回看）==')
for (const r of d.filter((r) => r.kind === 'full').slice(0, 0)) {}
const sample = d.filter((r) => r.tiers.A_default.rank === null || r.tiers.B_local.rank === null).slice(0, 12)
for (const r of sample) {
  console.log(`[${r.role}/${r.scene}/${r.kind}${r.weakShort ? '/weak' : ''}] A=${r.tiers.A_default.rank ?? 'miss'} B=${r.tiers.B_local.rank ?? 'miss'} cand=${r.tiers.A_default.totalCandidates} q=${r.query?.slice(0, 36)}`)
}
