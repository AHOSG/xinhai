/**
 * text.js —— 中立解析期共用纯函数：日期拆分、正文块抽取、文本哈希、工具名脱敏。
 * 全部无副作用，便于单测。身份 / 场景判定属 fish 流水口径，在 fish 适配层实现。
 */

import { createHash } from 'node:crypto'

/** epoch ms → { date: YYYY-MM-DD, time: HH:mm }（按指定时区）。 */
export function splitDateTime(ts, timeZone = 'Asia/Shanghai') {
  const number = Number(ts)
  if (!Number.isFinite(number)) return { date: '', time: '' }
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const parts = fmt.formatToParts(number)
  const get = (type) => parts.find((p) => p.type === type)?.value ?? ''
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` }
}

/** 从 content 数组抽正文；图片留占位，思考块不在此抽取。 */
export function contentText(content) {
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if (part.type === 'text' && typeof part.text === 'string') parts.push(part.text)
    else if (part.type === 'image') parts.push('[图片]')
  }
  return parts.join('\n').trim()
}

/** 归一文本哈希，作入库幂等键（sessionId + seq + textHash 唯一）。 */
export function hashText(text) {
  const norm = String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  return createHash('sha1').update(norm).digest('hex').slice(0, 16)
}

/** 简短工具名脱敏：不含密钥外形的直接用名字。 */
export function looksLikeSecret(name) {
  return /key|token|secret|password|credential/i.test(String(name ?? ''))
}
