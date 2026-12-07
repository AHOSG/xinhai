/**
 * auto-collect.js —— 自动采集调度钩子（二期）。
 *
 * 两条触发源，各自独立开关，默认全关：
 *   - onCompaction：监听 `session/event` 的 `compaction/end`，无 error 落定后单补该会话；
 *   - onIdleScan：定时器轮询，挑未 committed、文件静止超 idleHours 的会话分批兜底采集。
 *
 * 边界：
 *   - 开关关闭时零后台活动：不挂事件监听、不起定时器；
 *   - 触发后复用老采集链路（只读宿主流水 → cold 隔离副本 → 解析落库），不绕隔离、不接宿主中途推送；
 *   - 会话级 busy 闸防重入；单份失败不中断；自动批走分批编排；
 *   - dispose 关停监听与定时器，停用插件不留后台活动。
 */

import { listSessionFiles } from './ingest/collect.js'

/** 从事件会话对象取 sessionId（对齐宿主样板 turns.js / compactionlog.js）。 */
function sessionIdOf(session) {
  return String(session?.header?.id ?? session?.id ?? '').trim()
}

/** 已 committed 会话指纹表：sessionId → 最近批次记录的文件字节数；库不可用时返回空表。 */
function defaultKnownIds(db) {
  if (!db) return new Map()
  try {
    const rows = db.prepare(
      `SELECT b.sessionId, b.size FROM ingest_batches b
        WHERE b.status = 'committed'
          AND b.batchId IN (SELECT batchId FROM frames)
          AND b.updatedAt = (
            SELECT MAX(x.updatedAt) FROM ingest_batches x
             WHERE x.sessionId = b.sessionId AND x.status = 'committed'
          )`,
    ).all()
    return new Map(rows.map((r) => [r.sessionId, Number(r.size) || 0]))
  } catch {
    return new Map()
  }
}

/**
 * @param {any} ctx
 * @param {object} deps
 * @param {object} deps.paths resolvePaths 结果
 * @param {object} deps.cfg resolveConfig().autoCollect
 * @param {object} [deps.store] { db, close }；不可用时不挂任何钩子
 * @param {(args:object)=>Promise<object>} deps.collect 复用 runCollect
 * @param {(db:object)=>Map<string,number>} [deps.knownIds] 已 committed 会话指纹表（sessionId→size，可注入便于单测）
 * @param {(...a:any[])=>void} [deps.log] 日志转发
 */
export function registerAutoCollect(ctx, deps) {
  const {
    paths, cfg, store, collect,
    log = () => {},
    listFiles = listSessionFiles,
    knownIds = defaultKnownIds,
  } = deps

  const busy = new Set()
  let disposed = false
  let off = null
  let timer = null

  async function collectSession(sid, args = {}) {
    if (disposed || !store || !sid || busy.has(sid)) return
    busy.add(sid)
    try {
      await collect({ session: sid, ...args })
    } catch (error) {
      log('warn', `自动采集 ${sid} 失败：${String(error?.message ?? error).slice(0, 120)}`)
    } finally {
      busy.delete(sid)
    }
  }

  // ---- 触发源 1：压缩落定事件 ----
  if (cfg.onCompaction && typeof ctx?.on === 'function') {
    off = ctx.on('session/event', (session, event) => {
      if (disposed) return
      if (String(event?.type ?? '') !== 'compaction/end') return
      // 带 error 的那次压缩没落定，不触发。
      if (event?.data?.error) return
      const sid = sessionIdOf(session)
      if (!sid) return
      void collectSession(sid)
    })
  }

  // ---- 触发源 2：静止轮询兜底 ----
  let running = false
  let tick = async () => {}
  if (cfg.onIdleScan) {
    const idleMs = cfg.idleHours * 3600 * 1000

    tick = async () => {
      if (disposed || running || !store) return
      running = true
      try {
        let files
        try {
          files = await listFiles(paths.dshHome)
        } catch {
          return
        }
        const known = knownIds(store.db)
        const knownIsMap = known instanceof Map
        const now = Date.now()
        const idle = files.filter((f) => {
          // Map：按文件字节指纹增量（未采 / size 变化）；Set：旧口径按已归档 id 跳过。
          const changed = knownIsMap
            ? (known.get(f.id) === undefined || known.get(f.id) !== f.size)
            : !known.has(f.id)
          return changed && (now - f.mtimeMs) >= idleMs
        })
        const slice = idle.slice(0, cfg.batchSize)
        for (const f of slice) {
          if (disposed) break
          await collectSession(f.id)
        }
      } catch (error) {
        log('warn', `静止兜底扫描失败：${String(error?.message ?? error).slice(0, 120)}`)
      } finally {
        running = false
      }
    }

    timer = setInterval(() => { void tick() }, cfg.scanIntervalMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  function dispose() {
    disposed = true
    busy.clear()
    try { off?.() } catch { /* 监听关闭失败不算故障 */ }
    if (timer) {
      clearInterval(timer)
      timer = null
    }
  }

  return { dispose, tick }
}
