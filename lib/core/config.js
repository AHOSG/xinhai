/**
 * core/config.js —— 中立起步阈值常量（D14 / B1）。
 *
 * 这里只存与宿主无关的预算 / 衰减 / 相关度起步值；路径推导归各宿主适配层。
 * 词面检索跑通后再按本体上下文余量与真机分布标定（主稿 11.5 / 7.5）。
 */
export const DEFAULTS = Object.freeze({
  budget: {
    list: 1500,
    find: 2000,
    read: 4000,
    state: 3000,
    /** 10 分钟滑动窗口累计兜底（字符）。 */
    windowMs: 10 * 60 * 1000,
    windowMaxChars: 12000,
    /** thinking 独立分账起步小额度，不混进正文池子。 */
    thinking: 2000,
  },
  recall: {
    /** 复现回声衰减 τ（天）；只数 3τ 窗口内。 */
    tauDays: 14,
    windowTau: 3,
  },
  relevance: {
    /** A4 绝对相关度门槛起步值。 */
    minScore: 0.12,
    /** BM25 饱和变换 K。 */
    satK: 1.2,
  },
  /** 自动采集调度：分源开关，默认全关；关闭时不挂事件监听、不起定时器。 */
  autoCollect: {
    /** 压缩落定（compaction/end 无 error）后单补该会话。 */
    onCompaction: false,
    /** 静止轮询兜底：定时扫未归档会话，文件静止超阈值后采集。 */
    onIdleScan: false,
    /** 静止阈值（小时）：超过这么久没动才纳入兜底采集。 */
    idleHours: 6,
    /** 轮询间隔（毫秒）。 */
    scanIntervalMs: 30 * 60 * 1000,
    /** 自动采集单批份数。 */
    batchSize: 5,
  },
  /**
   * 功能开关：默认全部关闭。能力保留在代码里，由主人在配置里逐项显式打开；
   * 插件不替主人决定启用哪些。关 = 对应入口不注册 / 对应管线步骤跳过 / 对应打分分量不叠加。
   *
   * A 入口：
   *   recallEnabled   检索工具 her_xinhai（list/find/state/read）
   *   collectEnabled  采集工具 her_xinhai_collect 与自动采集钩子
   * B 入库管线（只影响新采集，存量需 refresh 重采）：
   *   thinkingColdEnabled  reasoning 原文落 cold 冷存 + 指针
   *   toolTraceEnabled     工具调用痕迹配对落 toolRefs
   *   entitiesEnabled      规则实体抽取入 entities 表
   *   clusterEnabled       完全重复条目归簇 + 同簇折叠
   *   trivialFilterEnabled  短应答 / 表情 / 标点条剔除
   *   bridgeUnwrapEnabled  群聊桥接信封剥壳、拆说话人
   * C 召回打分（只影响查询当下重排，不动库）：
   *   entityBoostEnabled    实体命中加分分量
   *   recallBoostEnabled   复现回声抬权分量
   *   identityBoostEnabled 身份类型差异化权重
   * D 展示出口（只影响返回文本，即时生效，不动库）：
   *   markersEnabled        行内小标记（思 / ↑ / ↓ / 轮×N / 同簇×N）
   *   toolTraceLineEnabled  read 每轮末尾「本轮工具：…」痕迹行
   *   latencyLineEnabled    返回末尾本次耗时行
   */
  features: {
    recallEnabled: false,
    collectEnabled: false,
    thinkingColdEnabled: false,
    toolTraceEnabled: false,
    entitiesEnabled: false,
    clusterEnabled: false,
    trivialFilterEnabled: false,
    bridgeUnwrapEnabled: false,
    entityBoostEnabled: false,
    recallBoostEnabled: false,
    identityBoostEnabled: false,
    markersEnabled: false,
    toolTraceLineEnabled: false,
    latencyLineEnabled: false,
  },
})

/**
 * 内核直调对照：features 缺省（适配层未传）视为全开，保留既有内核行为；
 * 运行时由适配层把 resolveConfig().features（默认全关）显式传入。
 */
export const ALL_FEATURES_ON = Object.freeze(
  Object.fromEntries(Object.keys(DEFAULTS.features).map((k) => [k, true])),
)

function finiteNumber(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function boolFlag(value, fallback) {
  if (value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  return fallback
}

function clampInt(value, fallback, min, max) {
  const n = finiteNumber(value, fallback)
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

function mergeSection(base, override) {
  const out = {}
  for (const [key, fallback] of Object.entries(base)) {
    out[key] = override?.[key] !== undefined ? finiteNumber(override[key], fallback) : fallback
  }
  return out
}

/**
 * 合并宿主传入的阈值覆盖；缺项 / 非法值回退 DEFAULTS。
 * config 可直接给 `{ budget, recall, relevance, autoCollect }`，也可包一层 `{ xinhai: {...} }`。
 * @param {{budget?:object, recall?:object, relevance?:object, autoCollect?:object, xinhai?:object}} [overrides]
 */
function mergeFeatures(base, override) {
  const out = {}
  for (const key of Object.keys(base)) {
    out[key] = boolFlag(override?.[key], base[key])
  }
  return out
}

export function resolveConfig(overrides = {}) {
  const o = overrides?.xinhai ?? overrides ?? {}
  const ac = o.autoCollect ?? {}
  return {
    budget: mergeSection(DEFAULTS.budget, o.budget),
    recall: mergeSection(DEFAULTS.recall, o.recall),
    relevance: mergeSection(DEFAULTS.relevance, o.relevance),
    autoCollect: {
      onCompaction: boolFlag(ac.onCompaction, DEFAULTS.autoCollect.onCompaction),
      onIdleScan: boolFlag(ac.onIdleScan, DEFAULTS.autoCollect.onIdleScan),
      idleHours: clampInt(ac.idleHours, DEFAULTS.autoCollect.idleHours, 1, 168),
      scanIntervalMs: clampInt(ac.scanIntervalMs, DEFAULTS.autoCollect.scanIntervalMs, 5 * 60 * 1000, 12 * 60 * 60 * 1000),
      batchSize: clampInt(ac.batchSize, DEFAULTS.autoCollect.batchSize, 1, 50),
    },
    features: mergeFeatures(DEFAULTS.features, o.features),
  }
}
