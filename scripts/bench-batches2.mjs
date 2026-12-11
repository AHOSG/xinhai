import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
const db = new DatabaseSync(join(homedir(), '.dsh-fish', 'xinhai', 'frames.db'), { readOnly: true })
const rows = db.prepare("SELECT sessionId, status, reason, size, lineCount, createdAt FROM ingest_batches ORDER BY status, createdAt").all()
for (const r of rows) console.log(`${r.status} ${r.sessionId} size=${r.size} lines=${r.lineCount} ${r.reason}`)
db.close()
