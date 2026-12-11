import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
const db = new DatabaseSync(join(homedir(), '.dsh-fish', 'xinhai', 'frames.db'), { readOnly: true })
console.log(db.prepare('SELECT batchId, sessionId, status, reason, size, lineCount FROM ingest_batches WHERE status != ?').all('committed'))
console.log('committed 批次:', db.prepare("SELECT COUNT(*) c FROM ingest_batches WHERE status='committed'").get().c)
db.close()
