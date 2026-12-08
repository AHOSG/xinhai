/**
 * normalize.js —— 入库前通用归一清洗与派生量（B7 / O-2 / 7.1）。
 *
 * 中立内核：只做与宿主无关的折叠 / 渠道标签 / 旧桥包裹 / 路径 / 引用块清洗，
 * 以及首句 / 长度桶等派生量。fish 群聊桥接信封模板的剥壳在 fish 适配层实现，
 * 通过 writer 的 unwrapBridge 钩子注入。
 */

/** 剥行首渠道标签：【QQ群聊】【QQ私聊】一类。 */
function stripChannelTag(text) {
  return text.replace(/^【[^】]{1,20}】\s*/, '').trim()
}

/** 旧微信桥包裹：「他跟你说话了 … 先把话回给他」，取中间。 */
function unwrapSay(text) {
  const marker = '他跟你说话了'
  const at = text.indexOf(marker)
  if (at < 0) return text
  let body = text.slice(at + marker.length)
  const stop = body.indexOf('先把话回给他')
  if (stop >= 0) body = body.slice(0, stop)
  return body.replace(/^[\s:：]+/, '').trim() || text
}

/** 本地路径占位：不把整段机器路径甩进正文与倒排。覆盖盘符、POSIX 根、UNC 共享与 `..` 相对路径。 */
const PATH_RE = /[A-Za-z]:\\[^\s|]+|\/(?:home|Users|tmp|var)\/[^\s|]+|\\\\[^\s\\|]+(?:\\[^\s|]+)+|(?:\.\.[\\/])+[^\s|]+/g
function maskPath(text) {
  return text.replace(PATH_RE, '〈路径〉')
}

/** 群聊引用块：`[引用 昵称：被引用内容]`，剥成占位，保留后面本句。 */
const QUOTE_RE = /\[引用[^\]]*\]/g
function maskQuote(text) {
  return text.replace(QUOTE_RE, '〈引用〉')
}

/** 思考块标签漏进正文：剥 `<think>` / `</think>` 标记本身，标签内原话保留。 */
const THINK_RE = /<\/?think>/gi
export function stripThinkTags(text) {
  return text.replace(THINK_RE, '')
}

/** 折叠空白：CR 去掉、行内多空白压一、连续空行压成两个换行。 */
export function collapseWhitespace(text) {
  return String(text ?? '')
    .replace(/\r/g, '')
    .replace(/[ \t　]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 入库归一主入口。 */
export function normalizeText(raw) {
  let text = collapseWhitespace(raw)
  text = stripChannelTag(text)
  text = unwrapSay(text)
  text = maskPath(text)
  text = maskQuote(text)
  text = stripThinkTags(text)
  return collapseWhitespace(text)
}

/**
 * 群聊正文前缀切分：行首 `昵称：内容`。
 * 返回 { speaker, body }；首版 speaker 取首条前缀，body 保留原文（前缀不抹，供出口还原）。
 */
export function splitSpeaker(text) {
  const firstLine = String(text ?? '').split('\n')[0] ?? ''
  const m = /^([^\s：:][^\s：:]{0,19})[：:]/.exec(firstLine)
  if (m) return { speaker: m[1], body: text }
  return { speaker: '', body: text }
}

/** 首句：按句号 / 问号 / 感叹号 / 换行截断，限长 60 字。 */
export function firstSentence(text, max = 60) {
  const t = collapseWhitespace(text).replace(/\s+/g, ' ')
  const m = /^[^。！？!?\n]{1,80}/.exec(t)
  const head = (m ? m[0] : t).trim()
  return head.length > max ? head.slice(0, max) : head
}

/** 长度桶：short / medium / long。 */
export function lengthBucket(chars) {
  if (chars < 20) return 'short'
  if (chars < 120) return 'medium'
  return 'long'
}

/**
 * 字符 trigram 集合（A2 覆盖度第二把尺）。去空白后切三元组；短文本（1–2 字）整体入集合。
 * 入库预存与查询现算同口径，纯字符串处理，放 ingest 层供 store / recall 两侧复用。
 */
export function trigrams(text) {
  const t = String(text ?? '').replace(/\s+/g, '')
  const set = new Set()
  if (t.length < 3) {
    if (t.length > 0) set.add(t)
    return set
  }
  for (let i = 0; i + 3 <= t.length; i++) set.add(t.slice(i, i + 3))
  return set
}

const TRIVIAL = /^(嗯|哦|啊|呃|额|哎|哈|好|是|对|行|ok|OK|喔|噢|唔|嗯哼|哈哈+|嘿嘿+|😅|👍|🙏|…|\.|。|，|！|？)+$/

/** 短无意义条剔除判定（7.1）：极短且只是应答 / 表情 / 标点。 */
export function isTrivial(text) {
  const t = collapseWhitespace(text)
  if (t.length === 0) return true
  if (t.length <= 2 && TRIVIAL.test(t)) return true
  return false
}

/**
 * 工作区路径键（B4 工作区隔离）：分隔符统一为 `/`、去尾斜杠；Windows 小写。
 * 入库与查询两侧同口径归一，避免 `C:\x` 与 `c:/x/` 被当成两个工作区。
 */
export function normalizeCwd(cwd) {
  let p = String(cwd ?? '').trim().replace(/\\/g, '/')
  p = p.replace(/\/+$/, '')
  if (process.platform === 'win32') p = p.toLowerCase()
  return p
}

/** 工作区白名单前缀数组：逐项规整、去空去重保序。 */
export function normalizeCwdPrefixes(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const x of list) {
    const p = normalizeCwd(x)
    if (p && !out.includes(p)) out.push(p)
  }
  return out
}

/**
 * 构造可见目录 SQL 片段（T-39）：当前目录等值 + 白名单前缀（等值或树下 LIKE）。
 * 与采集白名单分开，只作用于检索可见范围。空结果返回空 clause = 不限目录（离线 / 降级）。
 * @param {string} cwd 当前目录（可空）
 * @param {string[]} prefixes 已规整前缀数组
 * @returns {{ clause: string, params: any[] }}
 */
export function buildCwdClause(cwd, prefixes) {
  const cur = normalizeCwd(cwd)
  const pres = normalizeCwdPrefixes(prefixes)
  const parts = []
  const params = []
  if (cur) {
    parts.push('f.cwd = ?')
    params.push(cur)
  }
  for (const p of pres) {
    parts.push('f.cwd = ?')
    params.push(p)
    parts.push('f.cwd LIKE ?')
    params.push(`${p}/%`)
  }
  if (parts.length === 0) return { clause: '', params: [] }
  return { clause: `(${parts.join(' OR ')})`, params }
}
