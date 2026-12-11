#!/usr/bin/env node
/**
 * 观察批归因收口（只读）：解析出但对不上 committed 正例的条目逐条定性。
 * 分桶：tombstone / live-uncommitted / failed-batch / noise-trivial / receipt-shell / hash-dup / paren-prefix / other-uncollected。
 * 口径：对不上库的一律记「入库侧缺口」，不归因检索漏召。样例 entryId/sessionId 仅落本机明细。
 *
 * 用法：node scripts/bench-observe-attr.mjs [--detail <file.json>] [--report]
 */
import { writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { listSessionFiles, ingestFile } from '../lib/fish/ingest/collect.js'

const args = process.argv.slice(2)
const report = args.includes('--report')
const detailFile = args[args.indexOf('--detail') + 1] ?? ''

const db = new DatabaseSync(join(homedir(), '.dsh-fish', 'xinhai', 'frames.db'), { readOnly: true })
const committed = new Set(
  db.prepare(`SELECT e.entryId FROM entries e JOIN frames f ON f.frameId=e.frameId JOIN ingest_batches b ON b.batchId=f.batchId WHERE e.tombstone=0 AND b.status='committed'`).all().map((r) => r.entryId),
)
const live = new Set(db.prepare('SELECT entryId FROM entries WHERE tombstone=0').all().map((r) => r.entryId))
const tomb = new Set(db.prepare('SELECT entryId FROM entries WHERE tombstone=1').all().map((r) => r.entryId))
const failedSessions = new Set(db.prepare("SELECT DISTINCT sessionId FROM ingest_batches WHERE status='failed'").all().map((r) => r.sessionId))

const byHash = new Map()
for (const r of db.prepare('SELECT entryId, textHash, role FROM entries WHERE tombstone=0').all()) {
  if (r.textHash) byHash.set(r.textHash, r)
}

const reShell = /(刚才那间房|你回过了|群聊提醒|群号|会话:group|回一句就行|不想回也可以|## 这次 ##)/
const reEmoji = /^[\s\p{Emoji}\p{Punctuation}]+$/u
const reParenPrefix = /^\s*[（(][^）)]{1,30}[）)]/

const files = await listSessionFiles(join(homedir(), '.dsh'))
const buckets = {}
const bucketsByRole = {}
const samples = {}
const push = (bucket, item) => {
  buckets[bucket] = (buckets[bucket] ?? 0) + 1
  bucketsByRole[bucket] = bucketsByRole[bucket] ?? {}
  bucketsByRole[bucket][item.role] = (bucketsByRole[bucket][item.role] ?? 0) + 1
  samples[bucket] = samples[bucket] ?? []
  if (samples[bucket].length < 8) samples[bucket].push(item)
}

for (const f of files) {
  let doc
  try { doc = await ingestFile(f.file, { id: f.id }) } catch { continue }
  for (const en of doc.frames.flatMap((fr) => fr.entries)) {
    const text = String(en.text ?? '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (committed.has(en.entryId)) continue
    const base = { entryId: en.entryId, sessionId: f.id, role: en.role, len: text.length, text: text.slice(0, 50) }
    if (tomb.has(en.entryId)) push('tombstone', base)
    else if (live.has(en.entryId)) push('live-uncommitted', base)
    else if (failedSessions.has(f.id)) push('failed-batch', base)
    else if (byHash.has(en.textHash)) push('hash-dup', { ...base, dupUnder: byHash.get(en.textHash).entryId })
    else if (text.length <= 4 || reEmoji.test(text)) push('noise-trivial', base)
    else if (reShell.test(text)) push('receipt-shell', base)
    else if (en.role === 'outbound' && reParenPrefix.test(text)) push('paren-prefix', base)
    else push('other-uncollected', base)
  }
}

// 入库侧 vs 检索侧口径：本批全部对不上库，归入库侧缺口
const total = Object.values(buckets).reduce((x, y) => x + y, 0)
const out = {
  schema: 'xinhai-observe-attr/1',
  verdict: '对不上 committed 正例的条目均计入入库侧缺口（未采 / 被滤 / 口径漂移 / 失败批次 / 墓碑），不计检索漏召。',
  total,
  buckets,
  bucketsByRole,
  privacy: '脱敏计数报文不含原句与身份；样例仅在本机明细文件。',
}

if (detailFile) writeFileSync(detailFile, JSON.stringify({ out, samples }, null, 2), 'utf8')

if (report) console.log(JSON.stringify(out, null, 2))
else {
  console.log(`观察批总数 ${total}`)
  for (const [k, v] of Object.entries(buckets)) console.log(`  ${k}: ${v}`)
  for (const [k, list] of Object.entries(samples)) {
    console.log(`\n== ${k} 样例（本机）==`)
    for (const s of list) console.log(`  [${s.role}] (${s.len}) ${s.text}${s.dupUnder ? ` ≈ ${s.dupUnder}` : ''}`)
  }
  if (detailFile) console.log(`\n明细: ${detailFile}`)
}
db.close()
