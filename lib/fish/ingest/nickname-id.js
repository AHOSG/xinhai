/**
 * nickname-id.js —— 昵称反查发送者号（方案 C，补原话回挂的缺口）。
 *
 * 背景：#518 按「场次 + 时间窗 + 归一原话」对齐桥历史拿号；原话对不上的条目仍缺号。
 * 桥历史里同一昵称在当前样本基本唯一对应一个号，这里离线扫桥本地历史 jsonl 建
 * 「昵称 -> 号集合」对照表，给缺号条目按昵称补号。
 *
 * 口径（对齐受众门隐私讨论）：
 *  - 一个昵称对应多个号（重名 / 改名换号）-> 判歧义，留空不猜；
 *  - 对照表里查不到 -> 留空；
 *  - 已有号的条目不覆盖；主人（owner）条目不靠昵称反查号；
 *  - 历史目录缺失 / 坏行 / 无号 / 无昵称 -> 跳过，不抛错、不阻断采集。
 *
 * 号属敏感字段：对照表只存本机内存 / 离线脚本，不进导出报文、不进检索出口标注。
 */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 昵称归一：去首尾与内部空白、小写；建表与查表同一口径，避免大小写 / 空格错配。 */
function normName(raw) {
  return String(raw ?? '').replace(/\s+/g, '').trim().toLowerCase()
}

/**
 * 读桥历史建「昵称 -> 号集合」对照表。
 * 目录缺失或任何读取 / 解析异常都返回空表，交上层当「没有对照表」处理。
 * @param {string} dir 桥 history 目录绝对路径（空串返回空表）
 * @returns {Promise<Map<string, Set<string>>>} 归一昵称 -> 号集合
 */
export async function loadNicknameIdMap(dir) {
  const map = new Map()
  if (!dir) return map
  let files
  try {
    files = await readdir(dir, { withFileTypes: true })
  } catch {
    return map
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
      try {
        m = JSON.parse(row)
      } catch {
        continue
      }
      const name = normName(m.sender)
      const userId = String(m.userId ?? '').trim()
      if (!name || !userId) continue
      if (!map.has(name)) map.set(name, new Set())
      map.get(name).add(userId)
    }
  }
  return map
}

/**
 * 按昵称解析号。
 * @param {Map<string, Set<string>>} map loadNicknameIdMap 产出
 * @param {string} speaker 条目剥出的昵称
 * @returns {{userId: string|null, status: 'unique'|'ambiguous'|'missing'}}
 *   unique 唯一命中；ambiguous 多号歧义（留空）；missing 无昵称 / 查表无记录（留空）
 */
export function resolveNicknameId(map, speaker) {
  const name = normName(speaker)
  if (!name) return { userId: null, status: 'missing' }
  const ids = map?.get(name)
  if (!ids || ids.size === 0) return { userId: null, status: 'missing' }
  if (ids.size > 1) return { userId: null, status: 'ambiguous' }
  return { userId: [...ids][0], status: 'unique' }
}

/**
 * 构造给落库层注入的 resolver 回调：主人条目不反查，其余按昵称解析。
 * 已有号不覆盖由落库层在调用前判断，回调只负责给号。
 * @param {Map<string, Set<string>>} map
 * @returns {(ctx:{speaker?:string, identity?:string}) => string|null}
 */
export function buildNicknameResolver(map) {
  return ({ speaker, identity } = {}) => {
    if (identity === 'owner') return null
    return resolveNicknameId(map, speaker).userId
  }
}
