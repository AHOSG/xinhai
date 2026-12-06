/**
 * zstd.js —— 会话文件多帧 zstd 解压。
 *
 * 会话文件是「多帧 zstd」：每帧压一段 JSONL，帧与帧首尾相接。Node 自带
 * `zstdDecompressSync()` 读第一帧就停，所以先按 zstd 块结构走一遍帧边界，
 * 再逐帧解压拼起来。移植自 dsh-fish-archive-shelf 同款口径。
 */

import { zstdDecompressSync } from 'node:zlib'

const FRAME_MAGIC = 0xfd2fb528
const SKIPPABLE_MIN = 0x184d2a50
const SKIPPABLE_MAX = 0x184d2a5f

/** 逐帧走一遍。返回 [{ start, end, skippable }]。 */
export function zstdFrames(buffer) {
  const frames = []
  let pos = 0
  while (pos < buffer.length) {
    if (pos + 4 > buffer.length) throw new Error(`zstd 帧头越界（${pos}/${buffer.length}）`)
    const magic = buffer.readUInt32LE(pos)

    if (magic >= SKIPPABLE_MIN && magic <= SKIPPABLE_MAX) {
      if (pos + 8 > buffer.length) throw new Error(`zstd 跳过帧越界（${pos}）`)
      const size = buffer.readUInt32LE(pos + 4)
      const end = pos + 8 + size
      if (end > buffer.length) throw new Error(`zstd 跳过帧长度不对（${pos}）`)
      frames.push({ start: pos, end, skippable: true })
      pos = end
      continue
    }

    if (magic !== FRAME_MAGIC) throw new Error(`第 ${pos} 字节不是 zstd 帧头`)

    const descriptor = buffer[pos + 4]
    const fcsFlag = descriptor >> 6
    const singleSegment = (descriptor >> 5) & 1
    const checksum = (descriptor >> 2) & 1
    const dictFlag = descriptor & 3

    let p = pos + 5
    if (p > buffer.length) throw new Error(`zstd 帧头截断（${pos}）`)
    if (!singleSegment) p += 1
    p += [0, 1, 2, 4][dictFlag]
    p += singleSegment ? [1, 2, 4, 8][fcsFlag] : [0, 2, 4, 8][fcsFlag]
    if (p > buffer.length) throw new Error(`zstd 帧头截断（${pos}）`)

    for (;;) {
      if (p + 3 > buffer.length) throw new Error(`zstd 块头越界（${pos}）`)
      const header = buffer[p] | (buffer[p + 1] << 8) | (buffer[p + 2] << 16)
      p += 3
      const last = header & 1
      const type = (header >> 1) & 3
      const size = header >> 3

      if (type === 0 || type === 2) p += size
      else if (type === 1) p += 1
      else throw new Error(`zstd 保留了未知块类型（${pos}）`)

      if (p > buffer.length) throw new Error(`zstd 块越界（${pos}）`)
      if (last) {
        if (checksum) p += 4
        if (p > buffer.length) throw new Error(`zstd 校验和越界（${pos}）`)
        break
      }
    }

    frames.push({ start: pos, end: p, skippable: false })
    pos = p
  }
  return frames
}

/** 把所有帧解压后拼成一个字符串。 */
export function decompressZstdFrames(buffer) {
  const chunks = []
  for (const frame of zstdFrames(buffer)) {
    if (frame.skippable) continue
    chunks.push(zstdDecompressSync(buffer.subarray(frame.start, frame.end)))
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** 只解第一帧（会话头），筛工作区时省得整份解压。 */
export function decompressFirstFrame(buffer) {
  for (const frame of zstdFrames(buffer)) {
    if (frame.skippable) continue
    return zstdDecompressSync(buffer.subarray(frame.start, frame.end)).toString('utf8')
  }
  return ''
}
