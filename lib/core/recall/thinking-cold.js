/**
 * thinking-cold.js —— reasoning 原文冷存读取（中立内核，不绑宿主）。
 *
 * 冷存 jsonl 每行一条 {entryId, sessionId, seq, ts, chars, text}；条目定位靠 entryId
 * （回退 sessionId + seq），不存行号（整份覆盖重写不错位）。只读 cold 文件，不回写本体。
 * 文件缺失 / 解析失败 / 找不到该条一律返回 null，交出口中性回退，不抛栈。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 取一条思考记录（内部归一）。 */
function thinkingRecord(rec) {
  const text = String(rec?.text ?? '')
  return { text, chars: Number(rec?.chars) || text.length }
}

/**
 * 按 entryId（回退 sessionId + seq）从会话 reasoning.jsonl 回查单条思考原文。
 * @param {string} coldDir cold 根目录
 * @param {string|null} ref 库内 thinkingRef 相对指针（`<sessionId>/reasoning.jsonl`）；缺省时按 sessionId 拼
 * @param {{entryId?:string, sessionId?:string, seq?:number|string}} target
 */
export function readThinkingCold(coldDir, ref, { entryId, sessionId, seq } = {}) {
  if (!coldDir) return null
  const rel = String(ref || (sessionId ? `${sessionId}/reasoning.jsonl` : '')).trim()
  if (!rel) return null
  let raw
  try {
    raw = readFileSync(join(coldDir, rel), 'utf8')
  } catch {
    return null
  }
  const bySeq = []
  for (const line of String(raw).split('\n')) {
    const l = line.trim()
    if (!l) continue
    let rec
    try {
      rec = JSON.parse(l)
    } catch {
      continue
    }
    if (entryId && rec.entryId === entryId) return thinkingRecord(rec)
    bySeq.push(rec)
  }
  if (sessionId && seq !== undefined && seq !== null) {
    const hit = bySeq.find(
      (rec) => rec.sessionId === sessionId && Number(rec.seq) === Number(seq),
    )
    if (hit) return thinkingRecord(hit)
  }
  return null
}
