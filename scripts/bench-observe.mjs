#!/usr/bin/env node
/**
 * 观察批分桶（只读）：解析出但对不上 committed 正例的条目，归类排查方向。
 * 明细仅本机回看；不写库。用法：node scripts/bench-observe.mjs
 */
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { listSessionFiles, ingestFile } from '../lib/fish/ingest/collect.js'
import { DEFAULTS } from '../lib/core/config.js'

const db = new DatabaseSync(join(homedir(), '.dsh-fish', 'xinhai', 'frames.db'), { readOnly: true })
const committed = new Set(
  db.prepare(`SELECT e.entryId FROM entries e JOIN frames f ON f.frameId=e.frameId JOIN ingest_batches b ON b.batchId=f.batchId WHERE e.tombstone=0 AND b.status='committed'`).all().map((r) => r.entryId),
)
const live = new Set(db.prepare('SELECT entryId FROM entries WHERE tombstone=0').all().map((r) => r.entryId))
const tomb = new Set(db.prepare('SELECT entryId FROM entries WHERE tombstone=1').all().map((r) => r.entryId))

// 按 textHash / 归一正文反查是否在库内（别的 entryId）
const byHash = new Map()
for (const r of db.prepare('SELECT entryId, textHash, textNorm, role FROM entries WHERE tombstone=0').all()) {
  if (r.textHash) byHash.set(r.textHash, r)
}

const files = await listSessionFiles(join(homedir(), '.dsh'))
const buckets = { tombstone: [], liveUncommitted: [], shortOrEmoji: [], shellReceipt: [], hashDup: [], other: [] }
const reShell = /(刚才那间房|你回过了|群聊提醒|群号|会话:group|回一句就行|不想回也可以)/
const reEmoji = /^[\s\p{Emoji}\p{Punctuation}]+$/u

for (const f of files) {
  let doc
  try { doc = await ingestFile(f.file, { id: f.id }) } catch { continue }
  for (const en of doc.frames.flatMap((fr) => fr.entries)) {
    const text = String(en.text ?? '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (committed.has(en.entryId)) continue
    const base = { role: en.role, text: text.slice(0, 40), len: text.length }
    if (tomb.has(en.entryId)) buckets.tombstone.push(base)
    else if (live.has(en.entryId)) buckets.liveUncommitted.push(base)
    else if (byHash.has(en.textHash)) buckets.hashDup.push({ ...base, dupUnder: byHash.get(en.textHash).entryId?.slice(-6) })
    else if (text.length <= 4 || reEmoji.test(text)) buckets.shortOrEmoji.push(base)
    else if (reShell.test(text)) buckets.shellReceipt.push(base)
    else buckets.other.push(base)
  }
}

for (const [k, v] of Object.entries(buckets)) {
  console.log(`\n== ${k} (${v.length}) ==`)
  for (const s of v.slice(0, 6)) console.log(`  [${s.role}] (${s.len}) ${s.text}`)
}
db.close()
