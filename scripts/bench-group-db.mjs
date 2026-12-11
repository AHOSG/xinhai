import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
const db = new DatabaseSync(join(homedir(), '.dsh-fish', 'xinhai', 'frames.db'), { readOnly: true })
const rows = db.prepare(`
  SELECT e.entryId, e.role, e.identity, e.chars, e.textNorm, f.scene
  FROM entries e JOIN frames f ON f.frameId=e.frameId
  JOIN ingest_batches b ON b.batchId=f.batchId
  WHERE e.tombstone=0 AND e.textNorm != '' AND f.scene='group' AND b.status='committed'
  ORDER BY e.date`).all()
console.log('group committed entries:', rows.length)
console.log('by role:', Object.fromEntries(Object.entries(rows.reduce((m, r) => (m[r.role] = (m[r.role] ?? 0) + 1, m), {}))))
console.log('by identity:', Object.fromEntries(Object.entries(rows.reduce((m, r) => (m[r.identity] = (m[r.identity] ?? 0) + 1, m), {}))))
for (const r of rows.slice(0, 12)) console.log(`[${r.role}/${r.identity}/${r.chars}] ${r.textNorm.slice(0, 40)}`)
db.close()
