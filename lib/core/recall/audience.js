/**
 * audience.js —— 受众门判定底座（中立内核，不绑宿主）。
 *
 * 两层口径：
 *   1. 场景二分类：群聊（scene=group）＝外人侧（guest）；私聊 / 频道 / 判不出 / 缺字段 ＝主人侧（owner）。
 *   2. 条目身份 + 人档可见性：
 *      - 主人侧七档全可见；
 *      - 外人侧按问话人分四档：主人 / 白名单 / 普通群友 / 黑名单；名单只认稳定 userId，昵称不参与匹配。
 *
 * 外人侧规则：
 *   - 黑名单成员的条目，外人侧一律隐藏（不论谁在问）。
 *   - 普通群友：仅当前群 heard 可见。
 *   - 白名单熟人：除当前群 heard 外，可跨群看到 ① 本人发言（条目号＝问话人号）、② 被他 @ 的条目。
 *   - 取不到问话人号：保守按普通群友，不放开白名单跨群。
 *
 * 场景串 / 会话 id / 问话人号由宿主适配层从执行上下文解析后填入 audience；内核只按给定侧别判定。
 * 内核直调 / 测试未传 audience 时按主人侧兼容，不介入过滤。
 */

export const SIDE = { OWNER: 'owner', GUEST: 'guest' }

/** 人档：owner 主人侧 / whitelist 白名单熟人 / guest 普通群友 / blacklist 黑名单。 */
export const TIERS = { OWNER: 'owner', WHITELIST: 'whitelist', GUEST: 'guest', BLACKLIST: 'blacklist' }

/** 身份七档：owner 你说的 / heard 别人说的 / model 她回的 / auto 主动唤醒 / plugin 插件 / external 外部转述 / unknown 兜底。 */
export const IDENTITIES = ['owner', 'heard', 'model', 'auto', 'plugin', 'external', 'unknown']

/** 可见矩阵：主人侧全档；外人侧仅 heard，其余隐藏。external（截图 / 转述 / 别处读到 / 回声回发 / 摘要）外人侧隐藏。 */
const VISIBLE = {
  [SIDE.OWNER]: Object.fromEntries(IDENTITIES.map((id) => [id, true])),
  [SIDE.GUEST]: {
    owner: false,
    heard: true,
    model: false,
    auto: false,
    plugin: false,
    external: false,
    unknown: false,
  },
}

/** 规整号数组：去空去重保序。 */
function normalizeIds(list) {
  if (!Array.isArray(list)) return []
  return [...new Set(list.map((x) => String(x ?? '').trim()).filter(Boolean))]
}

/** 解析条目携带的号数组（落库为 JSON 串，也可能已是数组）；坏件回空数组。 */
function parseEntryIds(raw) {
  if (Array.isArray(raw)) return normalizeIds(raw)
  if (!raw) return []
  try {
    const arr = JSON.parse(String(raw))
    return Array.isArray(arr) ? normalizeIds(arr) : []
  } catch {
    return []
  }
}

/** 场景二分类：group → 外人侧；其余 / 空 / 判不出 → 主人侧（宽松兜底）。scene 先去空格并小写归一。 */
export function classifySide(scene) {
  const s = String(scene ?? '').trim().toLowerCase()
  return s === 'group' ? SIDE.GUEST : SIDE.OWNER
}

/** 判定问话人在该侧别下的人档；主人侧直接 owner。 */
function tierOf(side, userId, whitelist, blacklist) {
  if (side === SIDE.OWNER) return TIERS.OWNER
  if (!userId) return TIERS.GUEST
  if (blacklist.includes(userId)) return TIERS.BLACKLIST
  if (whitelist.includes(userId)) return TIERS.WHITELIST
  return TIERS.GUEST
}

/**
 * 规整受众上下文；缺省返回 null（内核直调兼容，按主人侧不过滤）。
 * @param {{side?:string, sessionId?:string, scene?:string, cwd?:string, userId?:string,
 *   whitelist?:string[], blacklist?:string[]}} [opts]
 */
export function buildAudience({ side, sessionId, scene, cwd, userId, whitelist, blacklist } = {}) {
  if (!side && !scene && !sessionId && !cwd && !userId) return null
  const resolvedSide = side || classifySide(scene)
  const finalSide = resolvedSide === SIDE.GUEST ? SIDE.GUEST : SIDE.OWNER
  const wl = normalizeIds(whitelist)
  const bl = normalizeIds(blacklist)
  const uid = String(userId ?? '').trim()
  return {
    side: finalSide,
    tier: tierOf(finalSide, uid, wl, bl),
    userId: uid,
    whitelist: wl,
    blacklist: bl,
    sessionId: String(sessionId ?? '').trim(),
    scene: String(scene ?? '').trim(),
    cwd: String(cwd ?? '').trim(),
  }
}

/** 某身份在该侧别是否可见（矩阵直查，未知身份按兜底 unknown）。 */
export function identityVisible(identity, side) {
  const id = IDENTITIES.includes(identity) ? identity : 'unknown'
  return Boolean(VISIBLE[side]?.[id])
}

/** 条目号是否命中黑名单（本人号或被 @ 的号命中黑名单，外人侧一律隐藏）。 */
function isBlacklisted(entry, audience) {
  const entryId = String(entry?.userId ?? '').trim()
  if (entryId && audience.blacklist.includes(entryId)) return true
  return parseEntryIds(entry?.mentionedUserIds).some((id) => audience.blacklist.includes(id))
}

/** 白名单豁免：本人别群发言，或本条 @ 到问话人。 */
function whitelistExempt(entry, audience) {
  const uid = audience.userId
  if (!uid) return false
  if (String(entry?.userId ?? '').trim() === uid) return true
  return parseEntryIds(entry?.mentionedUserIds).includes(uid)
}

/**
 * 单条目是否对当前受众可见。
 * 主人侧不过滤；外人侧先过黑名单与身份矩阵，再按问话人档判跨群 / 当前群。
 */
export function entryVisible(entry, audience) {
  if (!audience || audience.side !== SIDE.GUEST) return true
  if (isBlacklisted(entry, audience)) return false
  if (!identityVisible(entry?.identity, SIDE.GUEST)) return false

  // 白名单熟人：本人发言 / 被他 @ 的条目跨群可见；其余回落当前群 heard 规则。
  if (audience.tier === TIERS.WHITELIST && whitelistExempt(entry, audience)) return true

  if (!audience.sessionId) return false
  return entry?.sessionId === audience.sessionId
}

/**
 * 检索 / 写库前置门：返回拒绝原因字符串；放行返回 null。
 * - 外人侧：跨工作区（allWorkspaces）拒；取不到当前群目录拒。
 * - 主人侧：未显式跨区且取不到目录，硬拒绝，不退化全库防串区。
 * - 无 audience（直调 / 测试）放行。
 */
export function gateAudience(audience, { allWorkspaces = false, cwd = '' } = {}) {
  if (!audience) return null
  const dir = String(cwd ?? '').trim()

  if (audience.side === SIDE.GUEST) {
    if (allWorkspaces) return '群聊不允许翻全部工作区。'
    if (!dir) return '取不到当前群目录，已拦截防串区。'
    return null
  }

  // 主人侧：跨区显式允许；否则目录必填，取不到拒绝，不放开全库。
  if (!allWorkspaces && !dir) return '取不到当前工作区目录，已拦截防串区；主人侧可显式指定目录。'
  return null
}
