/**
 * core/fs/atomic.js —— 原子写兜底（T-54）。
 *
 * 写配置 JSON / cold 副本 / 台账等持久文件时，先落同目录临时件，flush 后再 rename 覆盖目标；
 * rename 失败按退避重试，全程保留旧件，不拿半截文件覆盖好的。仍失败则抛错，由调用方下轮重试。
 * 日志 / 临时碎片件不强制走这里。
 */
import { writeFile, rename, unlink, mkdir } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import { randomUUID } from 'node:crypto'

const MAX_RETRY = 5
const RETRY_BASE_MS = 30

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 原子写一个文本文件：临时件 → rename 覆盖。目录不存在会先建。
 * @param {string} file 目标绝对路径
 * @param {string} body 文本内容
 * @param {BufferEncoding} [encoding]
 */
export async function writeFileAtomic(file, body, encoding = 'utf8') {
  const dir = dirname(file)
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `.${basename(file)}.tmp-${randomUUID()}`)
  let lastError
  try {
    await writeFile(tmp, body, encoding)
    for (let attempt = 0; attempt < MAX_RETRY; attempt += 1) {
      try {
        await rename(tmp, file)
        return
      } catch (error) {
        lastError = error
        // Windows 偶发占用 / 拒绝写入：退避重试；旧目标文件始终未被触碰。
        await sleep(RETRY_BASE_MS * (attempt + 1))
      }
    }
    throw lastError
  } finally {
    // 清理残留临时件；rename 成功后 tmp 已不存在，ENOENT 吞掉。目标旧件不受影响。
    try {
      await unlink(tmp)
    } catch {
      /* 临时件已被改名或不存在 */
    }
  }
}
