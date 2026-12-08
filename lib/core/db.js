/**
 * db.js —— 帧库连接与初始化、schema 版本校验、清库重建入口。
 *
 * 用 Node 内置 `node:sqlite`（零外部依赖；实验性警告在宿主日志里静默即可）。
 * 连接失败 / 库缺失 / schema 版本不符由上层按 5.5 静默降级处理，不在此抛断会话。
 *
 * sqlite 模块在函数内按需 require，不在顶层静态 import：宿主内嵌 Node 版本不够、
 * 没有 node:sqlite 时，插件仍能加载，只是帧库不可用走降级，不会整包加载失败。
 */

import { mkdirSync, existsSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { initSchema, SCHEMA_VERSION } from './schema.js'

const require = createRequire(import.meta.url)

/** 按需加载 node:sqlite；版本不够 / 模块缺失时返回 null，交上层降级。 */
function loadSqlite() {
  try {
    return require('node:sqlite')
  } catch {
    return null
  }
}

/** 读现有库的 schema 版本；新库返回 0。 */
function readUserVersion(db) {
  try {
    const row = db.prepare('PRAGMA user_version').get()
    return Number(row?.user_version ?? 0)
  } catch {
    return 0
  }
}

/** 幂等补齐 entries 增量列：列已存在则跳过，缺哪列补哪列；加列失败不阻断首启（查询侧按空处理）。 */
function ensureEntryColumns(db) {
  let cols = []
  try {
    cols = db.prepare('PRAGMA table_info(entries)').all().map((r) => String(r.name ?? ''))
  } catch {
    return
  }
  for (const col of ['mentionedUserIds', 'quotedUserIds']) {
    if (cols.includes(col)) continue
    try {
      db.exec(`ALTER TABLE entries ADD COLUMN ${col} TEXT`)
    } catch {
      /* 已存在 / 加列失败忽略，查询侧按空数组处理 */
    }
  }
}

/**
 * 打开帧库并建好表。schema 版本不符（旧结构 / 降级）抛错，由上层拒绝服务并提示重建。
 * v2 → v3 增量迁移：entries 补 thinkingRef 指针列；历史条目无指针，reasoning 原文回捞走 cold zstd 副本。
 * @param {string} dbPath
 */
export function openDb(dbPath) {
  const sqlite = loadSqlite()
  if (!sqlite?.DatabaseSync) {
    throw new Error('node:sqlite 不可用（需 Node ≥22.5），心海帧库未挂载')
  }
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new sqlite.DatabaseSync(dbPath)

  const existing = readUserVersion(db)
  if (existing !== 0 && existing !== SCHEMA_VERSION && existing !== 2) {
    db.close()
    throw new Error(`帧库 schema 版本不符：库为 v${existing}，当前代码 v${SCHEMA_VERSION}，需清库重建`)
  }

  if (existing === 2) {
    try {
      db.exec('ALTER TABLE entries ADD COLUMN thinkingRef TEXT')
    } catch (error) {
      db.close()
      throw new Error(`v2→v3 迁移失败：${String(error?.message ?? error).slice(0, 120)}`)
    }
  }

  // 向后兼容增量列：旧 v3 库表已存在，CREATE TABLE IF NOT EXISTS 不会补列，按缺啥补啥幂等加。
  ensureEntryColumns(db)

  initSchema(db)
  return {
    db,
    close() {
      try {
        db.close()
      } catch {
        /* 关闭失败不算故障 */
      }
    },
  }
}

/**
 * 清库重建：删除帧库及其 WAL/SHM 旁路文件后重新建表。
 * 用于 schema 不兼容、或既有数据被旧 bug 弄脏后重来（P0-0 重建入口）。
 * @param {string} dbPath
 */
export function resetDatabase(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`
    if (existsSync(file)) {
      try {
        unlinkSync(file)
      } catch {
        /* 删不掉不阻断，交 openDb 报错暴露 */
      }
    }
  }
  return openDb(dbPath)
}

export { SCHEMA_VERSION }

/**
 * 收缩帧库空间：墓碑 / 增量删除后回收空闲页（P1-1 空间回收入口）。
 * 不自动跑——VACUUM 会整库重写、瞬时占额外磁盘与 CPU，仅在归档清理后手动调用。
 * 传 openDb 返回的 store（{db, close}）或裸 DatabaseSync 均可；失败返回 false 不抛。
 * @param {{db?:import('node:sqlite').DatabaseSync}|import('node:sqlite').DatabaseSync} store
 */
export function vacuum(store) {
  const db = store?.db ?? store
  if (!db) return false
  try {
    db.exec('VACUUM')
    return true
  } catch {
    return false
  }
}
