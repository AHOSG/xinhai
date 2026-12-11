import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
const db = new DatabaseSync(join(homedir(), '.dsh-fish', 'xinhai', 'frames.db'), { readOnly: true })
console.log('live textNorm!=empty:', db.prepare("SELECT COUNT(*) c FROM entries WHERE tombstone=0 AND textNorm != ''").get().c)
console.log('all live:', db.prepare('SELECT COUNT(*) c FROM entries WHERE tombstone=0').get().c)
console.log('batches:', db.prepare('SELECT status, COUNT(*) c FROM ingest_batches GROUP BY status').all())
console.log('sessions:', db.prepare('SELECT COUNT(DISTINCT sessionId) c FROM entries').get().c)
console.log('by role:', db.prepare('SELECT role, COUNT(*) c FROM entries WHERE tombstone=0 GROUP BY role').all())
console.log('by scene:', db.prepare('SELECT f.scene, COUNT(*) c FROM entries e JOIN frames f ON f.frameId=e.frameId WHERE e.tombstone=0 GROUP BY f.scene').all())
db.close()
