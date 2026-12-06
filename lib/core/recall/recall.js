/**
 * recall.js —— 复现回声（B1）：同一条记忆被反复调取则抬一点权重。
 *
 * - 本地持久化到 recalls 表，不回写本体 events / 他方库。
 * - 只数 3τ 滑动窗口内的复现次数；τ=14 天，窗口 3τ=42 天（D14 起步，待标定）。
 * - 首版本体计数只作旁参叠加的接口预留；心海本地一套权重单独标定，不与本体混淆。
 * - boost 只作软重排压力，不硬过滤（O-17）。
 */

const DAY_MS = 24 * 60 * 60 * 1000
/** 复现几次封顶到 1.0（起步值，待真机标定）。 */
const CAP_HITS = 3

/** 记一次复现；同 refType/refId/at 幂等去重。 */
export function recordRecall(db, refType, refId, at = Date.now()) {
  db.prepare('INSERT OR IGNORE INTO recalls(refType, refId, at) VALUES(?, ?, ?)').run(
    refType,
    refId,
    at,
  )
}

/** 窗口内复现次数。 */
export function recallCount(db, refType, refId, since) {
  const row = db
    .prepare('SELECT COUNT(*) c FROM recalls WHERE refType = ? AND refId = ? AND at >= ?')
    .get(refType, refId, since)
  return row?.c ?? 0
}

/**
 * 复现回声分量：窗口内次数压到 [0,1]。
 * @param {{tauDays:number, windowTau:number}} recallOpts
 */
export function recallBoost(db, refType, refId, recallOpts, now = Date.now()) {
  const tauDays = recallOpts.tauDays ?? 14
  const windowTau = recallOpts.windowTau ?? 3
  const since = now - tauDays * windowTau * DAY_MS
  const n = recallCount(db, refType, refId, since)
  return Math.min(1, n / CAP_HITS)
}

/**
 * 批量取一批 refId 的回声分量：一条 GROUP BY 取回，避免逐条 COUNT（N+1）。
 * 未命中的 refId 不在 Map 中，调用方按 0 兜底。
 */
export function recallBoostMap(db, refType, refIds, recallOpts, now = Date.now()) {
  const tauDays = recallOpts.tauDays ?? 14
  const windowTau = recallOpts.windowTau ?? 3
  const since = now - tauDays * windowTau * DAY_MS
  const map = new Map()
  if (refIds.length === 0) return map
  const placeholders = refIds.map(() => '?').join(',')
  const rows = db
    .prepare(
      `SELECT refId, COUNT(*) c FROM recalls
         WHERE refType = ? AND at >= ? AND refId IN (${placeholders})
         GROUP BY refId`,
    )
    .all(refType, since, ...refIds)
  for (const r of rows) map.set(r.refId, Math.min(1, Number(r.c ?? 0) / CAP_HITS))
  return map
}
