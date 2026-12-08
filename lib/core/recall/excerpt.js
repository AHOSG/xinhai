/**
 * excerpt.js —— 出口摘录卫生（A9）。
 *
 * 出口层统一清洗：XML / 媒体短标签 / 路径占位 / 控制字剥掉，连续空白折叠，
 * 再按预算截断。只在「给会话看的出口」动手，入库归一文本不动这里的结果。
 */

/** 媒体 / 附件短标签：[图片] [语音] [表情] [文件: xxx] 等。 */
const MEDIA_TAG = /\[(?:图片|语音|视频|表情|文件|链接|消息|卡片|红包|转账|位置|名片)[^\]]*\]/g
/** XML / HTML 残壳。 */
const XML_TAG = /<\/?[a-zA-Z][^>]*>/g
/** 常见本地路径占位（不把整段机器路径甩给会话）。 */
const PATH_PLACEHOLDER = /[A-Za-z]:\\[^\s]+|\/(?:home|Users|tmp|var)\/[^\s]+/g
/** 控制字符：保留换行 / 制表 / 回车，其余控制码与零宽字符剔除。 */
const CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F\u200B-\u200D\uFEFF]/g

/** 折叠连续空白（含全角空格堆叠）为单空格，去首尾。 */
function collapseWhitespace(text) {
  return String(text ?? '')
    .replace(/[ \t　]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim()
}

/** 出口清洗：剥标签 / 占位 / 控制字，折叠空白。 */
export function sanitize(text) {
  return collapseWhitespace(
    String(text ?? '')
      .replace(XML_TAG, ' ')
      .replace(MEDIA_TAG, ' ')
      .replace(PATH_PLACEHOLDER, '〈路径〉')
      .replace(CONTROL, ' '),
  )
}

/**
 * 截断到 maxChars；超出加省略号。按字符数算（CJK 按 1 字）。
 */
export function clip(text, maxChars = 260) {
  const clean = sanitize(text)
  if (clean.length <= maxChars) return clean
  return clean.slice(0, Math.max(1, maxChars - 1)).trimEnd() + '…'
}

/**
 * 命中窗口截取（T-18）：以锚点词（本次命中的查询词 / 扩展词）为中心取前后片段。
 * 锚点落在正文深处时，从头截会看不到关键词；这里让锚点尽量居中，前留约 40%、后留约 60%。
 * 锚点找不到 / 为空，退化为从头截（同 clip）；锚点太靠前 / 靠后则自然顶到边界。
 * @param {string} text 原文
 * @param {number} maxChars 预算字符
 * @param {string[]} anchors 命中词（归一后）；空数组退化为从头截
 */
export function clipAround(text, maxChars = 120, anchors = []) {
  const clean = sanitize(text)
  if (clean.length <= maxChars) return clean
  const words = [...new Set(anchors.map((a) => String(a ?? '').trim()).filter(Boolean))]
  let idx = -1
  for (const w of words) {
    const i = clean.indexOf(w)
    if (i >= 0) { idx = i; break }
  }
  if (idx < 0) return clip(clean, maxChars)
  const lead = Math.round(maxChars * 0.4)
  let start = Math.max(0, idx - lead)
  let end = Math.min(clean.length, start + maxChars)
  start = Math.max(0, end - maxChars)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < clean.length ? '…' : ''
  return prefix + clean.slice(start, end).trim() + suffix
}

/** 行内计费：每行字符 + 行内附加；state 附加 1，find/read 附加 24（D14）。 */
export function lineChars(text, overhead = 24) {
  return sanitize(text).length + overhead
}
