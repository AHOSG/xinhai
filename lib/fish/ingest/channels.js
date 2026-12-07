/**
 * channels.js —— 读取 fish 落盘的场次记录 channels.json，建 sessionId → scene 权威映射。
 *
 * fish 自己维护的场次表（群 / 私）是场景判定的权威来源；离线流水事件里不带 scene/channel
 * 字段，单靠 agentPreset / 前缀认不出现行桥的群会话。文件缺失 / 解析失败 / 条目字段不全
 * 都不抛错，返回空 Map，交上层兜底规则判 private。
 *
 * 兼容两种结构：
 *   - `{ version, list: [ { key, scene, sessionId } ] }`
 *   - 顶层数组 `[ { key, scene, sessionId } ]`
 */

import { readFile } from 'node:fs/promises'

/** 归一合法场景串；非法/空返回空串。 */
function normScene(raw) {
  const s = String(raw ?? '').trim().toLowerCase()
  if (s === 'group' || s === 'private' || s === 'channel') return s
  // key 兜底：qq-group:<群号> / qq-private:<号>
  const key = String(raw ?? '')
  if (/^qq-group[-:]/.test(key)) return 'group'
  if (/^qq-private[-:]/.test(key)) return 'private'
  return ''
}

/**
 * @param {string} file channels.json 绝对路径
 * @returns {Promise<Map<string,string>>} sessionId → scene
 */
export async function loadChannelMap(file) {
  const map = new Map()
  let raw
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return map
  }
  let doc
  try {
    doc = JSON.parse(raw)
  } catch {
    return map
  }
  const list = Array.isArray(doc) ? doc : doc?.list
  if (!Array.isArray(list)) return map

  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const sessionId = String(item.sessionId ?? item.id ?? '').trim()
    if (!sessionId) continue
    const scene = normScene(item.scene || item.key)
    if (scene) map.set(sessionId, scene)
  }
  return map
}
