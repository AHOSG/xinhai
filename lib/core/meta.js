/**
 * meta.js —— 库统计缓存（X4）：meta 表存 N（正文条目数）与 avgLen（平均字数）。
 *
 * 中立内核，不绑宿主。每条 find 原先都跑 COUNT(*) + AVG(chars) 全表聚合；
 * 现优先读 meta 缓存，meta 缺表 / 缺键 / 非有限正数时回退全表聚合（兜底口径不变）。
 * idf 的 df 仍按查询词查 terms，不经 meta。
 */

const KEY_COUNT = 'entry_count'
const KEY_AVG = 'avg_chars'

/** 全表聚合兜底口径：`textNorm != ''` 的正文条目。 */
export function aggregateLibraryStats(db) {
  const nRow = db.prepare("SELECT COUNT(*) c FROM entries WHERE textNorm != ''").get()
  const aRow = db.prepare("SELECT AVG(chars) a FROM entries WHERE textNorm != ''").get()
  return {
    N: Math.max(1, Number(nRow?.c ?? 0)),
    avgLen: Math.max(1, Number(aRow?.a ?? 1)),
  }
}

/** 读 meta 缓存；缺表 / 缺键 / 非有限正数返回 null，交调用方回退聚合。 */
export function readLibraryMeta(db) {
  try {
    const rows = db.prepare('SELECT key, value FROM meta').all()
    const map = new Map(rows.map((r) => [r.key, Number(r.value)]))
    const N = map.get(KEY_COUNT)
    const avgLen = map.get(KEY_AVG)
    if (!Number.isFinite(N) || N < 1) return null
    if (!Number.isFinite(avgLen) || avgLen < 1) return null
    return { N, avgLen }
  } catch {
    return null
  }
}

/** 重算并覆盖写 meta；调用方应包 try/catch，回写失败不阻断主流程。 */
export function refreshLibraryMeta(db) {
  const { N, avgLen } = aggregateLibraryStats(db)
  const upsert = db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  )
  upsert.run(KEY_COUNT, String(N))
  upsert.run(KEY_AVG, String(avgLen))
  return { N, avgLen }
}
