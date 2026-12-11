#!/usr/bin/env node
/** 计时探针：单条搜索各阶段耗时（只读）。用法：node scripts/bench-timing.mjs [N] */
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { listSessionFiles, ingestFile } from '../lib/fish/ingest/collect.js'
import { search } from '../lib/core/recall/search.js'
import { DEFAULTS } from '../lib/core/config.js'

const n = Number(process.argv[2] ?? 5) || 5
const db = new DatabaseSync(join(homedir(), '.dsh-fish', 'xinhai', 'frames.db'), { readOnly: true })
const committed = new Set(
  db.prepare(`SELECT e.entryId FROM entries e JOIN frames f ON f.frameId=e.frameId JOIN ingest_batches b ON b.batchId=f.batchId WHERE e.tombstone=0 AND b.status='committed'`).all().map((r) => r.entryId),
)
const files = await listSessionFiles(join(homedir(), '.dsh'))
const pool = []
for (const f of files) {
  const doc = await ingestFile(f.file, { id: f.id })
  for (const en of doc.frames.flatMap((fr) => fr.entries)) {
    const text = String(en.text ?? '').replace(/\s+/g, ' ').trim()
    if (text && committed.has(en.entryId)) pool.push({ text: text.slice(0, 120), role: en.role })
  }
}
const sample = pool.slice(0, n)
const allOn = Object.fromEntries(Object.keys(DEFAULTS.features).map((k) => [k, true]))

for (const [name, features] of [['A', DEFAULTS.features], ['B', allOn]]) {
  let tSum = {}
  let wall = 0
  for (const c of sample) {
    const t0 = Date.now()
    const res = search(db, c.text, { features, limit: 100 })
    wall += Date.now() - t0
    for (const [k, v] of Object.entries(res.timings)) tSum[k] = (tSum[k] ?? 0) + v
    console.log(`${name} cand=${res.totalCandidates} hits=${res.hits.length} ms=${Date.now() - t0}`, JSON.stringify(res.timings))
  }
  console.log(`${name} 合计 wall=${wall}ms`, JSON.stringify(tSum), '\n')
}
db.close()
