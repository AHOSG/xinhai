/**
 * audience.js —— 受众门判定底座（中立内核，不绑宿主）。
 *
 * 两层口径（清单 0.1 / 0.2）：
 *   1. 场景二分类：群聊（scene=group）＝外人侧（guest）；私聊 / 频道 / 判不出 / 缺字段 ＝主人侧（owner）。
 *      判不定一律兜底主人侧，宽松不误拒主人；不做细粒度认人。
 *   2. 条目身份可见性：主人侧六档全可见；外人侧仅 heard（别人说的）且只限当前群，
 *      owner / model / auto / plugin / unknown 隐藏；外人侧 model 保守不放开。
 *
 * 场景串 / 会话 id 由宿主适配层从执行上下文解析后填入 audience；内核只按给定侧别判定。
 * 内核直调 / 测试未传 audience 时按主人侧兼容，不介入过滤。
 */

export const SIDE = { OWNER: 'owner', GUEST: 'guest' }

/** 身份六档：owner 你说的 / heard 别人说的 / model 她回的 / auto 主动唤醒 / plugin 插件 / unknown 兜底。 */
export const IDENTITIES = ['owner', 'heard', 'model', 'auto', 'plugin', 'unknown']

/** 可见矩阵：主人侧全档；外人侧仅 heard，其余隐藏。 */
const VISIBLE = {
  [SIDE.OWNER]: Object.fromEntries(IDENTITIES.map((id) => [id, true])),
  [SIDE.GUEST]: {
    owner: false,
    heard: true,
    model: false,
    auto: false,
    plugin: false,
    unknown: false,
  },
}

/** 场景二分类：group → 外人侧；其余 / 空 / 判不出 → 主人侧（宽松兜底）。 */
export function classifySide(scene) {
  return scene === 'group' ? SIDE.GUEST : SIDE.OWNER
}

/** 规整受众上下文；缺省返回 null（内核直调兼容，按主人侧不过滤）。 */
export function buildAudience({ side, sessionId, scene, cwd } = {}) {
  if (!side && !scene && !sessionId && !cwd) return null
  const resolvedSide = side || classifySide(scene)
  return {
    side: resolvedSide === SIDE.GUEST ? SIDE.GUEST : SIDE.OWNER,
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

/**
 * 单条目是否对当前受众可见。
 * 主人侧不过滤；外人侧仅 heard，且 heard 只限当前群会话——取不到当前群 id 时保守隐藏，不放开。
 */
export function entryVisible(entry, audience) {
  if (!audience || audience.side !== SIDE.GUEST) return true
  if (!identityVisible(entry?.identity, SIDE.GUEST)) return false
  if (!audience.sessionId) return false
  return entry?.sessionId === audience.sessionId
}

/**
 * 检索 / 写库前置门：返回拒绝原因字符串；放行返回 null。
 * - 外人侧：跨工作区（allWorkspaces）拒；取不到当前群目录拒。
 * - 主人侧：未显式跨区且取不到目录，按 0.5 拒绝，不退化全库防串区。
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
