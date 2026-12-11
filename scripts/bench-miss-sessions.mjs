import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { listSessionFiles, ingestFile } from '../lib/fish/ingest/collect.js'

const db = new DatabaseSync(join(homedir(), '.dsh-fish', 'xinhai', 'frames.db'), { readOnly: true })
const committed = new Set(
  db.prepare(`SELECT e.entryId FROM entries e JOIN frames f ON f.frameId=e.frameId JOIN ingest_batches b ON b.batchId=f.batchId WHERE e.tombstone=0 AND b.status='committed'`).all().map((r) => r.entryId),
)
const failedSessions = new Set(db.prepare("SELECT DISTINCT sessionId FROM ingest_batches WHERE status='failed'").all().map((r) => r.sessionId))
const dbSessions = new Set(db.prepare('SELECT DISTINCT sessionId FROM entries').all().map((r) => r.sessionId))

const files = await listSessionFiles(join(homedir(), '.dsh'))
for (const f of files) {
  let doc
  try { doc = await ingestFile(f.file, { id: f.id }) } catch { continue }
  let ok = 0, miss = 0
  const missRoles = { inbound: 0, outbound: 0 }
  for (const en of doc.frames.flatMap((fr) => fr.entries)) {
    const text = String(en.text ?? '').trim()
    if (!text) continue
    if (committed.has(en.entryId)) ok++
    else { miss++; missRoles[en.role]++ }
  }
  if (miss > 0) {
    console.log(`${f.id}  ok=${ok} miss=${miss} (in ${missRoles.inbound}/out ${missRoles.outbound}) 在库会话=${dbSessions.has(f.id)} failed=${failedSessions.has(f.id)}`)
  }
}
db.close()
