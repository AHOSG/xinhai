/**
 * entities.js —— O-14 规则版命名实体抽取（首版保守规则，不做中文人名切分）。
 *
 * 首版只抽误召率低的三类：
 *   - @提及昵称（person）
 *   - 书名号作品 / 本子名（work）
 *   - 桥接说话人前缀昵称（person，剔除身份通用词）
 * 中文人名 / 外号 / 项目名的规则切分误召率高，留二期词典或 NLP 路。
 */

const MENTION_RE = /@_?([A-Za-z\u4e00-\u9fff][^\s@，。、：:「」『』《》()（）`"'，/.]+)/g
const BOOK_RE = /《([^》]+)》/g

/** 身份通用词，不当作昵称实体。 */
const GENERIC = new Set(['model', 'owner', 'heard', 'user', 'assistant', 'unknown', 'plugin', 'auto', 'external', ''])

/**
 * person 泛称 / 角色 / 普通名词 / 动作残片，不作昵称（整词或子串命中即剔）。
 * 真机规则版误召主要来自 @ 后长句残片与角色词；真昵称（2~8 字中文）不受影响。
 */
const PERSON_STOP = [
  '机器人', '发言人', '助手', '用户', '主人', '昵称', '系统', '插件', '模型', '本人', '对方',
  '客服', '管理员', '群主', '成员', '听众', '读者', '作者', '消息', '提醒', '笔记', '记录',
  '正文', '内容', '句话', '应答', '唤醒', '回复', '说话', '普通消息',
]

/** person 残片开头：结构助词 / 代词 / 被动词，多为 @ 后句子被截断的残片。 */
const PERSON_LEAD_RE = /^(的|了|着|过|被|把|让|我|你|他|她|它|咱|俺|这|那|其|之)/

/** 归一实体名：去前导下划线、首尾引号 / 装饰符、小写、压空白。 */
function normalizeName(name) {
  return String(name ?? '')
    .replace(/^_+/, '')
    .replace(/^[\s_"“”‘’『』《》()（）.～~☆]+|[\s_"“”‘’『』《》()（）.～~☆]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** person 形态收窄：剔路径 / 链接 / 数字编号 / 过长短句 / 助词代词开头残片 / 泛称子串。 */
export function isBadPerson(normalized) {
  if (normalized.length < 2 || normalized.length > 8) return true
  if (/\/|^https?|\d/.test(normalized)) return true
  if (PERSON_LEAD_RE.test(normalized)) return true
  return PERSON_STOP.some((w) => normalized.includes(w))
}

/**
 * 抽实体。
 * @param {string} text 归一后正文
 * @param {string} [speaker] 桥接说话人昵称
 * @returns {{name:string, normalized:string, kind:string}[]}
 */
export function extractEntities(text, speaker = '') {
  const found = new Map()
  const push = (name, kind) => {
    const normalized = normalizeName(name)
    if (!normalized || GENERIC.has(normalized)) return
    if (kind === 'person' && isBadPerson(normalized)) return
    const key = `${kind}:${normalized}`
    if (!found.has(key)) found.set(key, { name: String(name).trim(), normalized, kind })
  }

  let m
  MENTION_RE.lastIndex = 0
  while ((m = MENTION_RE.exec(text))) push(m[1], 'person')

  BOOK_RE.lastIndex = 0
  while ((m = BOOK_RE.exec(text))) {
    const title = m[1].trim()
    // 收窄：2~16 字，不含反引号 / 数字版本号，避免把普通强调短语误当作品名。
    if (title.length >= 2 && title.length <= 16 && !/[`\d]/.test(title)) push(title, 'work')
  }

  if (speaker) push(speaker, 'person')

  return [...found.values()]
}
