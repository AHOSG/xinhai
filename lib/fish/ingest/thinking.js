/**
 * thinking.js —— reasoning 原文冷存（A 方案：明文 reasoning.jsonl + 库内指针列）。
 *
 * 边界：reasoning 原文只落 cold 独立 jsonl，不进 entries 正文列、不进 terms/entities 倒排；
 * entries.thinkingRef 存 `<sessionId>/reasoning.jsonl`（相对 cold 目录），按需调取走 read 展开出口。
 * 每次该会话采集覆盖重写整份 jsonl；条目级定位靠 entryId/seq 在文件内回查，不存行号（重写不错位）。
 */

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '../../core/fs/atomic.js'
import { readThinkingCold } from '../../core/recall/thinking-cold.js'

// 读取口归中立内核（core/recall/thinking-cold.js），这里再导出供适配层复用。
export { readThinkingCold }

/** 从 parsed 帧 / 条目抽出带 reasoning 原文的条目。 */
export function collectThinkingEntries(parsed) {
  const out = []
  for (const frame of parsed?.frames ?? []) {
    for (const e of frame.entries ?? []) {
      const text = String(e?.thinking?.text ?? '')
      if (e?.thinking?.has && text) {
        out.push({
          entryId: e.entryId,
          sessionId: parsed?.session?.id ?? '',
          seq: e.seq,
          ts: e.ts ?? 0,
          chars: e.thinking.chars ?? text.length,
          text,
        })
      }
    }
  }
  return out
}

/**
 * 写冷存 jsonl；返回相对指针 `<sessionId>/reasoning.jsonl`；无思考条目返回 null。
 * @param {string} coldDir cold 根目录
 * @param {string} sessionId 会话 id
 * @param {{session:object, frames:object[]}} parsed parseSession 产出
 */
export async function writeThinkingCold(coldDir, sessionId, parsed) {
  const entries = collectThinkingEntries(parsed)
  if (entries.length === 0) return null
  const rel = `${sessionId}/reasoning.jsonl`
  await mkdir(join(coldDir, sessionId), { recursive: true })
  const body = entries.map((x) => JSON.stringify(x)).join('\n') + '\n'
  await writeFileAtomic(join(coldDir, rel), body, 'utf8')
  return rel
}
