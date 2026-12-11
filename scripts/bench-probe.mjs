#!/usr/bin/env node
/**
 * 探针（只读）：库内画像 + 解析对库率摸底。不写库、不改默认。
 * 用法：node scripts/bench-probe.mjs [--files N]
 */
import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { listSessionFiles, ingestFile } from '../lib/fish/ingest/collect.js'

const args = process.argv.slice(2)
const fileN = Number(args[args.indexOf('--files') + 1] ?? 3) || 3

const dshHome = join(homedir(), '.dsh')
const dbPath = join(homedir(), '.dsh-fish', 'xinhai', 'frames.db')
const db = new DatabaseSync(dbPath, { readOnly: true })

const count = (sql, ...p) => db.prepare(sql).get(...p)?.c ?? 0

console.log('== 库内画像 ==')
console.log('entries tombstone=0:', count("SELECT COUNT(*) c FROM entries WHERE tombstone=0 AND textNorm != ''"))
console.log('entries tombstone=0 含空正文:', count('SELECT COUNT(*) c FROM entries WHERE tombstone=0'))
console.log('by role:', db.prepare('SELECT role, COUNT(*) c FROM entries WHERE tombstone=0 GROUP BY role').all())
console.log('by identity:', db.prepare('SELECT identity, COUNT(*) c FROM entries WHERE tombstone=0 GROUP BY identity').all())
console.log('by scene:', db.prepare('SELECT f.scene, COUNT(*) c FROM entries e JOIN frames f ON f.frameId=e.frameId WHERE e.tombstone=0 GROUP BY f.scene').all())
console.log('batches:', db.prepare('SELECT status, COUNT(*) c FROM ingest_batches GROUP BY status').all())
console.log('committed join 可见:', count(`SELECT COUNT(*) c FROM entries e JOIN frames f ON f.frameId=e.frameId JOIN ingest_batches b ON b.batchId=f.batchId WHERE e.tombstone=0 AND b.status='committed'`))

// 库内 entryId 集合（committed + 未 committed 各一份，供排查）
const committedIds = new Set(
  db.prepare(`SELECT e.entryId FROM entries e JOIN frames f ON f.frameId=e.frameId JOIN ingest_batches b ON b.batchId=f.batchId WHERE e.tombstone=0 AND b.status='committed'`).all().map((r) => r.entryId),
)
const allLiveIds = new Set(db.prepare('SELECT entryId FROM entries WHERE tombstone=0').all().map((r) => r.entryId))

console.log('\n== 解析对库摸底 ==')
const files = await listSessionFiles(dshHome)
console.log('session 文件数:', files.length)

let parsed = 0
let inCommitted = 0
let inLiveUncommitted = 0
let notInDb = 0
const roleStat = { inbound: { parsed: 0, inCommitted: 0, notInDb: 0 }, outbound: { parsed: 0, inCommitted: 0, notInDb: 0 } }

for (const f of files.slice(0, fileN)) {
  let parsedDoc
  try {
    parsedDoc = await ingestFile(f.file, { id: f.id })
  } catch (error) {
    console.log(`[解析失败] ${f.id}: ${String(error?.message ?? error).slice(0, 120)}`)
    continue
  }
  const entries = parsedDoc.frames.flatMap((fr) => fr.entries)
  console.log(`\n- ${f.id}  解析条目 ${entries.length}（inbound ${entries.filter((e) => e.role === 'inbound').length} / outbound ${entries.filter((e) => e.role === 'outbound').length}）`)
  for (const en of entries) {
    if (!en.text || !en.text.trim()) continue
    parsed++
    roleStat[en.role].parsed++
    if (committedIds.has(en.entryId)) {
      inCommitted++
      roleStat[en.role].inCommitted++
    } else if (allLiveIds.has(en.entryId)) {
      inLiveUncommitted++
    } else {
      notInDb++
      roleStat[en.role].notInDb++
    }
  }
}

console.log('\n== 汇总（前', fileN, '份）==')
console.log('解析有效正文条目:', parsed)
console.log('对库 committed 正例:', inCommitted)
console.log('在库但未 committed:', inLiveUncommitted)
console.log('库内查无:', notInDb)
console.log('分角色:', roleStat)

db.close()
