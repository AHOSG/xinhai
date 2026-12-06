/**
 * log.js —— 查询日志（O-10）：本地记一次动作面调用，便于回看检索命中率与延迟。
 *
 * 只落心海自己的 query_log 表，不回写本体 events。写日志失败不影响主流程。
 */

/**
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{query?:string, action:string, hitCount:number, latencyMs:number, note?:string}} entry
 */
export function logQuery(db, entry) {
  try {
    db.prepare(
      'INSERT INTO query_log(at, query, action, hitCount, latencyMs, note) VALUES(?, ?, ?, ?, ?, ?)',
    ).run(
      Date.now(),
      String(entry.query ?? '').slice(0, 200),
      entry.action,
      Number(entry.hitCount) || 0,
      Number(entry.latencyMs) || 0,
      String(entry.note ?? '').slice(0, 200),
    )
  } catch {
    /* 日志落库失败不算检索故障 */
  }
}
