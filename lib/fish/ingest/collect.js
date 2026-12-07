/**
 * collect.js —— 采集编排（主稿 6.1 / 6.3）。
 *
 * 边界：对宿主目录只读；触发采集时才读原 zstd，先把原始副本隔离拷到心海 cold 目录，
 * 离线解析副本阶段。完整性校验不过即抛错作废，下批重试；增量幂等由落库层
 * （entries UNIQUE）兜底。本模块只负责发现、拷贝、解压、解析，不写帧库。
 */

import { readFile, readdir, stat, mkdir, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { decompressZstdFrames, decompressFirstFrame } from './zstd.js'
import { parseSession } from './parse.js'
import { normalizeCwd } from '../../core/ingest/normalize.js'

/** 从首帧 session 事件读工作区目录；读不到返回空串。只解第一帧，省得整份解压。 */
async function readSessionCwd(file, readFrame) {
  try {
    const text = await readFrame(file)
    for (const line of String(text ?? '').split('\n')) {
      const t = line.trim()
      if (!t) continue
      let e
      try { e = JSON.parse(t) } catch { continue }
      if (e.type === 'session' && e.cwd) return normalizeCwd(e.cwd)
    }
  } catch {
    /* 首帧读失败交上层按白名单口径排除 */
  }
  return ''
}

/** 归一前缀列表；空输入返回空数组。 */
function normalizePrefixes(prefixes) {
  return (prefixes ?? []).map((p) => normalizeCwd(p)).filter(Boolean)
}

/**
 * 枚举 `sessions/<编码cwd>/<sessionId>/session.v4.jsonl.zstd`。
 *
 * P0-2：可传 `allowedCwdPrefixes`（真实工作区 cwd 前缀白名单）；非空时逐份解首帧取
 * session.cwd，不在前缀目录树下的会话排除（其他 workspace 私聊不进冷存 / 帧库）。
 * 读不到 cwd 的会话在白名单生效时保守排除。`readFrame` 可注入便于单测。
 */
export async function listSessionFiles(dshHome, opts = {}) {
  const root = join(dshHome, 'sessions')
  const out = []
  const prefixes = normalizePrefixes(opts.allowedCwdPrefixes)
  const readFrame = opts.readFrame ?? (async (file) => decompressFirstFrame(await readFile(file)))
  let cwds = []
  try {
    cwds = await readdir(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const cwd of cwds) {
    if (!cwd.isDirectory()) continue
    let ids = []
    try {
      ids = await readdir(join(root, cwd.name), { withFileTypes: true })
    } catch {
      continue
    }
    for (const id of ids) {
      if (!id.isDirectory()) continue
      let entries = []
      try {
        entries = await readdir(join(root, cwd.name, id.name), { withFileTypes: true })
      } catch {
        continue
      }
      const z = entries.find((e) => e.isFile() && /\.zstd$/i.test(e.name))
      if (!z) continue
      const file = join(root, cwd.name, id.name, z.name)
      let info
      try {
        info = await stat(file)
      } catch {
        continue
      }
      let sessionCwd = ''
      if (prefixes.length) {
        sessionCwd = await readSessionCwd(file, readFrame)
        const inside = prefixes.some((p) => sessionCwd === p || sessionCwd.startsWith(p + '/'))
        if (!inside) continue
      }
      out.push({
        id: id.name,
        dir: join(root, cwd.name, id.name),
        file,
        cwd: sessionCwd,
        size: info.size,
        mtimeMs: info.mtimeMs,
      })
    }
  }
  return out
}

/** 把原 zstd 只读拷进 `cold/<sessionId>/`，留存大小与 sha256 供校验 / 回捞。 */
export async function copyToCold(srcFile, coldDir, sessionId) {
  const destDir = join(coldDir, sessionId)
  await mkdir(destDir, { recursive: true })
  const dest = join(destDir, 'session.v4.jsonl.zstd')
  const srcInfo = await stat(srcFile)
  await copyFile(srcFile, dest)
  const destInfo = await stat(dest)
  if (destInfo.size !== srcInfo.size) {
    throw new Error(`副本大小不一致（${sessionId}：源 ${srcInfo.size} / 副本 ${destInfo.size}）`)
  }
  const copied = await readFile(dest)
  const sha256 = createHash('sha256').update(copied).digest('hex')
  return { copy: dest, size: destInfo.size, mtimeMs: destInfo.mtimeMs, sha256 }
}

/** 读文件 → 解压 → 解析。 */
export async function ingestFile(file, options = {}) {
  const buffer = await readFile(file)
  return ingestBuffer(buffer, { file, id: options.id }, options)
}

/** 字节缓冲 → 解析；供测试与副本回捞复用。 */
export function ingestBuffer(buffer, meta = {}, options = {}) {
  const text = decompressZstdFrames(buffer)
  return parseSession(text, meta, options)
}
