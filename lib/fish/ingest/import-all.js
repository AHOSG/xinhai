/**
 * import-all.js —— 离线存量一次性导入编排（方案 A）。
 *
 * 边界：不进宿主工具面、不挂自动钩子；主人在本机命令行直调，用于重建库 / 大批历史补录。
 * 复用采集链路的冷存隔离、离线解析、落库与幂等去重；不绕批次写隔离、不自动删旧条目。
 * 依赖全部可注入，便于单测用假文件列表 / 假落库替代真实磁盘。
 */

import { planBatch } from '../index.js'
import { listSessionFiles, copyToCold, ingestFile } from './collect.js'
import { loadChannelMap } from './channels.js'
import { loadBridgeHistoryPool, attachBridgeIds } from './bridge-history.js'
import { loadNicknameIdMap, buildNicknameResolver } from './nickname-id.js'
import { writeThinkingCold } from './thinking.js'
import { writeSession } from '../store.js'

const EMPTY_TOTALS = () => ({
  frames: 0,
  entries: 0,
  updated: 0,
  thinkingShell: 0,
  terms: 0,
  entities: 0,
  skipped: 0,
  injections: 0,
  badLines: 0,
})

/** 查已 committed 会话 id 集合（与手动归档 / 自动钩子同一口径）。 */
function knownSessionIds(db) {
  return new Set(
    db
      .prepare(
        `SELECT DISTINCT sessionId FROM frames
         WHERE batchId IN (SELECT batchId FROM ingest_batches WHERE status='committed')`,
      )
      .all()
      .map((r) => r.sessionId),
  )
}

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

/**
 * 跨批循环把待补存量一次性灌完。
 *
 * @param {object} o
 * @param {object} o.paths resolvePaths 产出（dshHome / cold）
 * @param {import('node:sqlite').DatabaseSync} o.db
 * @param {object} o.features 功能开关（必传非空对象；缺省由入口解析）
 * @param {number} [o.batchSize] 每批份数（1~50），默认 10
 * @param {boolean} [o.refresh] 强制重扫已归档会话
 * @param {string} [o.onlySession] 只补指定会话
 * @param {Set<string>} [o.knownIds] 注入已归档集合（测试用；缺省从库内查）
 * @param {Function} [o.listFiles] 注入枚举函数
 * @param {Function} [o.copyFile] 注入冷存拷贝函数
 * @param {Function} [o.ingest] 注入解析函数
 * @param {Function} [o.writeThinking] 注入思考冷存函数
 * @param {Function} [o.write] 注入落库函数
 * @param {Function} [o.log] 进度回调 (level, message)
 */
export async function importAll(o = {}) {
  const paths = o.paths
  const db = o.db
  const features = o.features ?? {}
  const custom = o.custom ?? {}
  const batchSize = clampInt(o.batchSize, 10, 1, 50)
  const refresh = o.refresh === true || o.refresh === 'true'
  const onlySession = String(o.onlySession ?? '').trim()
  const listFiles = o.listFiles ?? listSessionFiles
  const copyFile = o.copyFile ?? copyToCold
  const ingest = o.ingest ?? ingestFile
  const writeThinking = o.writeThinking ?? writeThinkingCold
  const write = o.write ?? writeSession
  const log = o.log ?? (() => {})

  const scopePrefixes = o.scopePrefixes ?? [paths.fishRoot]
  const channelMap = o.channelMap ?? (await loadChannelMap(paths.channels).catch(() => new Map()))
  // 可选回挂桥历史发送者号：开关开才读；目录缺失 / 读失败返回空池，不阻断采集。
  const bridgePool = features.bridgeIdAttachEnabled
    ? (o.bridgePool ?? await loadBridgeHistoryPool(paths.bridgeHistory))
    : null
  // 昵称反查补号：开关开才建对照表；空表时 resolver 全留空，不阻断采集。
  const nicknameResolver = features.nicknameIdAttachEnabled
    ? (o.nicknameResolver ?? buildNicknameResolver(await loadNicknameIdMap(paths.bridgeHistory)))
    : null

  let files
  try {
    files = await listFiles(paths.dshHome, { allowedCwdPrefixes: scopePrefixes })
  } catch (error) {
    return {
      ok: false,
      note: `枚举流水失败：${String(error?.message ?? error).slice(0, 120)}`,
      enumerated: 0,
      total: 0,
      imported: 0,
      failed: 0,
      batches: 0,
      errors: [],
      totals: EMPTY_TOTALS(),
    }
  }

  const knownIds = o.knownIds ?? (db ? knownSessionIds(db) : new Set())
  const totals = EMPTY_TOTALS()
  const errors = []
  let imported = 0
  let failed = 0
  let batches = 0
  let offset = 0
  let total = 0

  for (;;) {
    const plan = planBatch(files, knownIds, { onlySession, refresh, offset, batchSize })
    total = plan.total
    if (plan.slice.length === 0) break
    batches++
    log('info', `第 ${batches} 批：${plan.slice.length} 份（${plan.done}/${total}）`)

    for (const f of plan.slice) {
      try {
        const copy = await copyFile(f.file, paths.cold, f.id)
        const parsed = await ingest(copy.copy, { id: f.id, channelMap })
        if (bridgePool) attachBridgeIds(parsed, bridgePool)
        const thinkingRef = features.thinkingColdEnabled
          ? await writeThinking(paths.cold, f.id, parsed)
          : null
        const res = write(db, parsed, { thinkingRef, size: f.size, nicknameIdResolver: nicknameResolver }, features, custom)
        imported++
        totals.frames += res.frames ?? 0
        totals.entries += res.entries ?? 0
        totals.updated += res.updated ?? 0
        totals.thinkingShell += res.thinkingShell ?? 0
        totals.terms += res.terms ?? 0
        totals.entities += res.entities ?? 0
        totals.skipped += res.skipped ?? 0
        totals.injections += parsed.stats?.injections ?? 0
        totals.badLines += parsed.stats?.badLines ?? 0
      } catch (error) {
        failed++
        errors.push(`${f.id}: ${String(error?.message ?? error).slice(0, 100)}`)
      }
    }

    offset = plan.done
    if (plan.remaining === 0) break
  }

  return { ok: true, enumerated: files.length, total, imported, failed, batches, errors, totals }
}
