/**
 * bridge-history.js —— 可选回挂桥本地历史里的发送者 ID（方案 B）。
 *
 * 边界：心海读的 v4 流水不带稳定发送者号；桥自己落的本地历史 jsonl 里有 userId。
 * 这里在采集解析之后、落库之前，按会话场次 + 时间窗 + 归一原话对齐，把号回挂到条目。
 *
 * 不构成硬依赖：历史目录不存在、读失败、文件坏行、对不上 —— 一律跳过，条目号留空，
 * 不抛错、不阻断采集。开关由上层 features.bridgeIdAttachEnabled 控制。
 */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 匹配时间窗（毫秒）：桥入站到 DSH 落事件有几秒投递延迟，30s 内对齐。 */
const TIME_WINDOW_MS = 30_000

/** 归一比对文本：去 @标记、标点、空白，小写；只留字母数字与中文。 */
function normText(raw) {
  return String(raw ?? '')
    .replace(/@[\w一-龥_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[^\w一-龥]/g, '')
    .trim()
    .toLowerCase()
}

/** 桥 key 分群 / 私；认不出归入私聊池，避免群消息错落到私聊池。 */
function bucketOf(key) {
  return String(key ?? '').startsWith('group:') ? 'group' : 'private'
}

/**
 * 读桥本地历史目录下全部 *.jsonl，分群 / 私两池。
 * 目录缺失或任何读取 / 解析异常都返回空池，交上层当「没有历史」处理。
 * @param {string} dir 桥 history 目录绝对路径（空串返回空池）
 * @returns {Promise<{group: Array<{userId:string,norm:string,time:number}>, private: Array}>}
 */
export async function loadBridgeHistoryPool(dir) {
  const pool = { group: [], private: [] }
  if (!dir) return pool
  let files
  try {
    files = await readdir(dir, { withFileTypes: true })
  } catch {
    return pool
  }
  for (const ent of files) {
    if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.jsonl')) continue
    let text
    try {
      text = await readFile(join(dir, ent.name), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/)) {
      const row = line.trim()
      if (!row) continue
      let m
      try { m = JSON.parse(row) } catch { continue }
      const userId = String(m.userId ?? '').trim()
      if (!userId) continue
      const norm = normText(m.plain ?? m.text ?? '')
      if (!norm) continue
      const atUserIds = [...new Set((Array.isArray(m.atUserIds) ? m.atUserIds : []).map((x) => String(x ?? '').trim()).filter(Boolean))]
      pool[bucketOf(m.key)].push({ userId, norm, time: Number(m.time) || 0, atUserIds })
    }
  }
  return pool
}

/** 同池时间窗内找最匹配的一条；完全相等优先，其次互相包含；都取时间差最小。返回整条记录。 */
function matchRecord(pool, entryNorm, entryTs) {
  let best = null
  let bestScore = Infinity
  for (const rec of pool) {
    if (!rec.time || !entryTs || Math.abs(rec.time - entryTs) > TIME_WINDOW_MS) continue
    if (!rec.norm) continue
    const delta = Math.abs(rec.time - entryTs)
    let score = null
    if (rec.norm === entryNorm) score = 0
    else if (entryNorm.length >= 2 && rec.norm.length >= 2
      && (rec.norm.includes(entryNorm) || entryNorm.includes(rec.norm))) {
      score = 1
    }
    if (score === null) continue
    // 同分（相等 / 包含）取时间更近；相等永远压过包含。
    const rank = score * 10_000 + delta
    if (rank < bestScore) {
      bestScore = rank
      best = rec
    }
  }
  return best
}

/**
 * 就地给解析结果里的 inbound 条目回挂桥历史发送者号。
 * 已有号的条目不覆盖；对不上留空。
 * @param {object} parsed parseSession 产出 { session, frames, stats }
 * @param {object} pool loadBridgeHistoryPool 产出
 * @returns {{entries:number, attached:number}} 扫描条目数与成功回挂数
 */
export function attachBridgeIds(parsed, pool) {
  const result = { entries: 0, attached: 0 }
  if (!parsed || !Array.isArray(parsed.frames)) return result
  for (const frame of parsed.frames) {
    const bucket = frame.scene === 'group' ? 'group' : 'private'
    for (const e of frame.entries ?? []) {
      if (e.role !== 'inbound') continue
      result.entries++
      if (String(e.userId ?? '').trim()) continue
      const norm = normText(e.text)
      if (!norm) continue
      const hit = matchRecord(pool?.[bucket] ?? [], norm, Number(e.ts) || 0)
      if (!hit) continue
      if (!String(e.userId ?? '').trim() && hit.userId) {
        e.userId = hit.userId
        result.attached++
      }
      // 互动关系：本条 @ 到的号并入 mentionedUserIds（去重）；引用对象号桥历史当前不落，quotedUserIds 留空框架。
      const ats = Array.isArray(hit.atUserIds) ? hit.atUserIds : []
      if (ats.length) {
        const merged = [...new Set([...(e.mentionedUserIds ?? []), ...ats.map((x) => String(x ?? '').trim()).filter(Boolean)])]
        e.mentionedUserIds = merged
      }
    }
  }
  return result
}
