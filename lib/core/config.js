/**
 * core/config.js —— 中立起步阈值常量（D14 / B1）。
 *
 * 这里只存与宿主无关的预算 / 衰减 / 相关度起步值；路径推导归各宿主适配层。
 * 词面检索跑通后再按本体上下文余量与真机分布标定（主稿 11.5 / 7.5）。
 */
import { normalizeProvider } from './archive/provider.js'
import { normalizeCwdPrefixes } from './ingest/normalize.js'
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
    /** read 单条摘录字数起步值（待真机标定）。 */
    readClip: 160,
    /** read 展开一轮时每轮先给的条数，超出标「还有 N 条」按需再展开。 */
    readPerTurn: 2,
    /** list/find 默认返回条数；args.limit 未传时用它。 */
    resultLimit: 20,
    /** list/find 条数硬顶；args.limit 也不得超过它。 */
    resultLimitMax: 50,
    /** list 目录行摘录字数。 */
    listClip: 60,
    /** find 命中行摘录字数。 */
    findClip: 120,
    /** state 引用行摘录字数。 */
    refClip: 120,
    /** read around 方向下限（-1 = 可带下一轮；0 = 只本条）。 */
    aroundMin: -1,
    /** read around 方向上限（2 = 前后两轮都带；1 = 上一轮）。 */
    aroundMax: 2,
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
    /** 压线带上限倍率（待标定）：score ∈ [minScore, minScore×weakBand) 判「勉强对」。 */
    weakBand: 1.2,
    /** 首末分差拉开阈值（待标定）：折叠集首条与末条分差 ≥ marginGap 判「首条突出」，否则「多条接近」。 */
    marginGap: 0.25,
    /** 覆盖率来路标注下限（待标定）：本条命中原查询词占比低于该值才挂「对上 x/n」来路句；只标注不过滤。 */
    coverageTagFloor: 0.3,
    /** 覆盖率软降权强度（待标定）：coverageDemoteEnabled 开时，融合分乘 1−λ·(1−cover)；cover=1 不打折，cover=0 打到 1−λ。只压排序，不踢池、不进门槛。 */
    coverageDemoteLambda: 0.3,
    /** 整段子串分量泛段下限（待标定，0 = 不压制）：段内双字最大 idf 低于该值视为到处都有的泛段，不给 phrase 加成。 */
    phraseIdfFloor: 0,
    /** tag 首句命中泛词下限（待标定，0 = 不压制）：首句碰中的词 idf 低于该值视为到处都有的泛词，不计 tag 加成；仅 tagStopwordFloorEnabled 开时生效。 */
    tagIdfFloor: 0,
    /** 放宽轮系数：首轮空候选时，门槛降到 minScore×relaxFactor；1 = 不放宽。 */
    relaxFactor: 0.6,
    /**
     * BM25 起步参数（待真机分布标定）：k1 词频饱和、b 长度归一。
     * 仅作起步默认；样本够了再按命中 / 无关反馈回调。
     */
    bm25: { k1: 1.5, b: 0.75 },
    /**
     * 融合分量起步权重（待标定）：trigram 字符覆盖、tag 首句命中、
     * identity 身份加权、recall 回声抬权、entity 实体命中、phrase 整段子串命中。
     */
    fusion: { trigram: 0.2, tag: 0.4, identity: 1.0, recall: 1.0, entity: 0.8, phrase: 0.6 },
    /** 身份类型起步权重（待标定）。 */
    identity: { owner: 1.0, heard: 0.95, model: 0.85, auto: 0.6, plugin: 0.6, external: 0.5, unknown: 0.8 },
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
    /**
     * 自动冷存清理：只清冷存副本，绝不自动删库内条目；库条目连带删除只能主人手动显式带参触发。
     * 关则不跑；阈值 0 = 不按该维度清。
     */
    gc: {
      /** 自动清理总开关；关则采集收尾后不跑冷存清理。 */
      autoGcEnabled: false,
      /** 冷存总量阈值（MB），0 = 不按大小清。 */
      gcMaxBytesMb: 0,
      /** 保留天数，早于 cutoff 的会话冷存纳入候选；0 = 不按日期清。 */
      gcOlderDays: 0,
    },
  },
  /**
   * 功能开关：默认全部关闭。能力保留在代码里，由主人在配置里逐项显式打开；
   * 插件不替主人决定启用哪些。关 = 对应入口不注册 / 对应管线步骤跳过 / 对应打分分量不叠加。
   *
   * A 入口：
   *   recallEnabled   检索工具 her_xinhai（list/find/state/read）
   *   collectEnabled  自动采集钩子（压缩落定 / 静止兜底）；手动归档并入 her_xinhai 的 collect 动作，不单独注册工具
   *   audienceGateEnabled 受众门：场景二分类 + 身份可见矩阵（外人侧仅当前群 heard）；独立开关，不随 recallEnabled 绑死
   * B 入库管线（只影响新采集，存量需 refresh 重采）：
   *   thinkingColdEnabled  reasoning 原文落 cold 冷存 + 指针
   *   toolTraceEnabled     工具调用痕迹配对落 toolRefs
   *   entitiesEnabled      规则实体抽取入 entities 表
   *   clusterEnabled       完全重复条目归簇 + 同簇折叠
   *   trivialFilterEnabled  短应答 / 表情 / 标点条剔除
   *   bridgeUnwrapEnabled  群聊桥接信封剥壳、拆说话人
   *   bridgeIdAttachEnabled 采集时可选回挂桥本地历史里的发送者号；历史缺失 / 对不上留空，不构成依赖
   *   nicknameIdAttachEnabled 原话回挂之后，再按昵称对照表补号；多号歧义 / 查不到留空，主人条目不反查
   * C 召回打分（只影响查询当下重排，不动库）：
   *   entityBoostEnabled    实体命中加分分量
   *   recallBoostEnabled   复现回声抬权分量
   *   identityBoostEnabled 身份类型差异化权重
   *   coverageDemoteEnabled 覆盖率软降权：低覆盖条目排序下沉（只压序，不过滤）
   *   phraseBoostEnabled  整段子串命中加分分量：连续 CJK 段在正文整段包含（只抬序，不开召回、不进门槛）
   *   dropCoveredSingleEnabled 被查询内双字相邻覆盖的非停用单字不再单独进召回/打分词项；独立单字保留，入库倒排不动
   *   tagStopwordFloorEnabled tag 首句命中泛词剔除：首句碰中但 idf 低于 tagIdfFloor 的泛词不计 tag 加成（只压序，不开召回、不进门槛）
   *   tagMultiCharOnlyEnabled tag 首句命中只认双字及以上词项：单字首句浮层不计 tag 加成（对齐召回多字才成立口径；只压序，不开召回、不进门槛）
   * D 展示出口（只影响返回文本，即时生效，不动库）：
   *   markersEnabled        行内小标记（思 / ↑ / ↓）+ read 的 model 时效注
   *   evidenceTagEnabled     检索证据标注：find 的「勉强对」弱证据标 + 覆盖率来路句（对上 x%）；与行内小标记解耦，结论 verdict 行不挂此开关
   *   toolTraceLineEnabled  read 每轮末尾「本轮工具：…」痕迹行
   *   latencyLineEnabled    返回末尾本次耗时行
   *   thinkingReadEnabled   read 按需展开调取本条思考原文（与冷存副本开关独立；state 不摊开原文）
   * E 标定样本（只落脱敏骨架，不存原句 / 正文 / 身份）：
   *   usageLogEnabled      本地动作记账：find/read 骨架写入 usage_samples
   *   usageExportEnabled   导出报文附带双字词项（默认关；保守档只给词数与长度，不给词项）
   */
  features: {
    recallEnabled: false,
    collectEnabled: false,
    audienceGateEnabled: false,
    thinkingColdEnabled: false,
    toolTraceEnabled: false,
    entitiesEnabled: false,
    clusterEnabled: false,
    trivialFilterEnabled: false,
    bridgeUnwrapEnabled: false,
    bridgeIdAttachEnabled: false,
    nicknameIdAttachEnabled: false,
    entityBoostEnabled: false,
    recallBoostEnabled: false,
    identityBoostEnabled: false,
    coverageDemoteEnabled: false,
    phraseBoostEnabled: false,
    dropCoveredSingleEnabled: false,
    tagStopwordFloorEnabled: false,
    tagMultiCharOnlyEnabled: false,
    markersEnabled: false,
    evidenceTagEnabled: false,
    toolTraceLineEnabled: false,
    latencyLineEnabled: false,
    thinkingReadEnabled: false,
    usageLogEnabled: false,
    usageExportEnabled: false,
  },
  /**
   * 采集范围边界：只归档白名单工作区目录树下的会话，避免把其他 workspace 的私聊拷进冷存 / 帧库。
   * scope 为真实 cwd 前缀数组；空数组 = 默认只采 fishRoot 目录树下的会话（由适配层注入 fishRoot）。
   */
  collect: {
    scope: [],
  },
  /**
   * 检索可见目录白名单（T-39）：只放宽主人侧检索能翻到哪些工作区目录，与采集 collect.scope 各管各的。
   * 目录前缀匹配（树下都算）；空数组 = 只看当前目录（保守回落，不放成全库）。外人侧不享受本名单，仍只认当前群。
   * 旧布尔 allWorkspaces 仍兼容：true 放开全库，false 当空数组。
   */
  workspace: {
    allowlist: [],
  },
  /**
   * 受众名单：只认稳定 userId（QQ 号），昵称仅显示不参与匹配；出厂都为空。
   * - whitelist 白名单：除当前群 heard 外，可跨群看到本人发言与被 @ 的条目。
   * - blacklist 黑名单：外人侧一律隐藏其条目。
   * 名单为号数组，空 = 不启用对应档。
   */
  audience: {
    whitelist: [],
    blacklist: [],
  },
  /** 归簇回填延迟（毫秒）：开库后延迟一次性触发，不挡首查；仅调谐用，非功能开关。 */
  reclusterDelayMs: 1500,
  /**
   * 本机追加词表：只叠加，不动内置停用单字表 / 同义组。
   * - stopSingle：追加停用单字（仅收单字），入库切词与查询侧共用；只影响新采集，存量需 refresh 重采。
   * - synonyms：追加同义改述组 [基准, ...扩展词]，只在查询侧扩展召回。
   */
  custom: {
    stopSingle: [],
    synonyms: [],
    aliases: [],
  },
  /**
   * 档案来源门面（T-62）：unset/local/trillion/both。第一版只落 local；
   * trillion/both 适配器留空未接，不双写、不读对方内部库。
   */
  archive: {
    provider: 'unset',
  },
})

/**
 * 内核直调对照：features 缺省（适配层未传）视为全开，保留既有内核行为；
 * 运行时由适配层把 resolveConfig().features（默认全关）显式传入。
 * 下列收紧类开关会缩减查询词项集合、可能压低短文本召回分，属新行为，不随兜底全开在内核直调下启用，
 * 保持默认关，待闲时基线验证不误砍后再议默认档位。
 */
const KEEP_OFF_UNDER_ALL_ON = new Set(['dropCoveredSingleEnabled', 'tagStopwordFloorEnabled', 'tagMultiCharOnlyEnabled'])
export const ALL_FEATURES_ON = Object.freeze(
  Object.fromEntries(
    Object.keys(DEFAULTS.features).map((k) => [k, !KEEP_OFF_UNDER_ALL_ON.has(k)]),
  ),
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

/** 嵌套数值表合并：每键独立回退默认；非法值回退默认项。 */
function mergeNested(base, override) {
  const out = {}
  for (const [key, fallback] of Object.entries(base)) {
    out[key] = finiteNumber(override?.[key], fallback)
  }
  return out
}

function clampNum(value, fallback, min, max) {
  const n = finiteNumber(value, fallback)
  return Math.min(max, Math.max(min, n))
}

/** 追加停用单字：只收单字，去空去重。 */
function parseStopSingle(list) {
  if (!Array.isArray(list)) return []
  return [...new Set(list.map((x) => String(x ?? '').trim()).filter((x) => x.length === 1))]
}

/** 追加同义组：每组去空去重，至少两个词才成组。 */
function parseSynGroups(list) {
  if (!Array.isArray(list)) return []
  return list
    .map((group) => (Array.isArray(group) ? group : [group]))
    .map((g) => [...new Set(g.map((x) => String(x ?? '').trim()).filter(Boolean))])
    .filter((g) => g.length >= 2)
}

/** 别名单：每组 [标准名, ...别名]，至少两个词，去空去重；与同义组同形，别名互通召回。 */
function parseAliases(list) {
  return parseSynGroups(list)
}

/** 采集 cwd 前缀白名单：只收非空字符串，去重保序。 */
function parseScope(list) {
  if (!Array.isArray(list)) return []
  return [...new Set(list.map((x) => String(x ?? '').trim()).filter(Boolean))]
}

/** 受众名单号数组：只收非空字符串号，去重保序。 */
function parseIdList(list) {
  if (!Array.isArray(list)) return []
  return [...new Set(list.map((x) => String(x ?? '').trim()).filter(Boolean))]
}

/** 预算与出口密度档位：动作额度保留原有限合并，条数 / 摘录 / 翻轮键带范围钳制。 */
function resolveBudget(override) {
  const b = DEFAULTS.budget
  const o = override ?? {}
  const out = {
    list: finiteNumber(o.list, b.list),
    find: finiteNumber(o.find, b.find),
    read: finiteNumber(o.read, b.read),
    state: finiteNumber(o.state, b.state),
    windowMs: finiteNumber(o.windowMs, b.windowMs),
    windowMaxChars: finiteNumber(o.windowMaxChars, b.windowMaxChars),
    thinking: finiteNumber(o.thinking, b.thinking),
    readClip: clampInt(o.readClip, b.readClip, 20, 500),
    readPerTurn: clampInt(o.readPerTurn, b.readPerTurn, 1, 20),
    resultLimit: clampInt(o.resultLimit, b.resultLimit, 1, 100),
    listClip: clampInt(o.listClip, b.listClip, 20, 500),
    findClip: clampInt(o.findClip, b.findClip, 20, 500),
    refClip: clampInt(o.refClip, b.refClip, 20, 500),
    aroundMin: clampInt(o.aroundMin, b.aroundMin, -1, 0),
    aroundMax: clampInt(o.aroundMax, b.aroundMax, 0, 2),
  }
  out.resultLimitMax = clampInt(o.resultLimitMax, b.resultLimitMax, 1, 100)
  if (out.resultLimitMax < out.resultLimit) out.resultLimitMax = out.resultLimit
  if (out.aroundMax < out.aroundMin) out.aroundMax = out.aroundMin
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
    budget: resolveBudget(o.budget),
    recall: mergeSection(DEFAULTS.recall, o.recall),
    relevance: {
      minScore: finiteNumber(o.relevance?.minScore, DEFAULTS.relevance.minScore),
      satK: finiteNumber(o.relevance?.satK, DEFAULTS.relevance.satK),
      weakBand: finiteNumber(o.relevance?.weakBand, DEFAULTS.relevance.weakBand),
      marginGap: finiteNumber(o.relevance?.marginGap, DEFAULTS.relevance.marginGap),
      coverageTagFloor: finiteNumber(o.relevance?.coverageTagFloor, DEFAULTS.relevance.coverageTagFloor),
      coverageDemoteLambda: finiteNumber(o.relevance?.coverageDemoteLambda, DEFAULTS.relevance.coverageDemoteLambda),
      phraseIdfFloor: finiteNumber(o.relevance?.phraseIdfFloor, DEFAULTS.relevance.phraseIdfFloor),
      tagIdfFloor: finiteNumber(o.relevance?.tagIdfFloor, DEFAULTS.relevance.tagIdfFloor),
      relaxFactor: clampNum(o.relevance?.relaxFactor, DEFAULTS.relevance.relaxFactor, 0.1, 1),
      bm25: mergeNested(DEFAULTS.relevance.bm25, o.relevance?.bm25),
      fusion: mergeNested(DEFAULTS.relevance.fusion, o.relevance?.fusion),
      identity: mergeNested(DEFAULTS.relevance.identity, o.relevance?.identity),
    },
    autoCollect: {
      onCompaction: boolFlag(ac.onCompaction, DEFAULTS.autoCollect.onCompaction),
      onIdleScan: boolFlag(ac.onIdleScan, DEFAULTS.autoCollect.onIdleScan),
      idleHours: clampInt(ac.idleHours, DEFAULTS.autoCollect.idleHours, 1, 168),
      scanIntervalMs: clampInt(ac.scanIntervalMs, DEFAULTS.autoCollect.scanIntervalMs, 5 * 60 * 1000, 12 * 60 * 60 * 1000),
      batchSize: clampInt(ac.batchSize, DEFAULTS.autoCollect.batchSize, 1, 50),
      gc: {
        autoGcEnabled: boolFlag(ac.gc?.autoGcEnabled, DEFAULTS.autoCollect.gc.autoGcEnabled),
        gcMaxBytesMb: clampInt(ac.gc?.gcMaxBytesMb, DEFAULTS.autoCollect.gc.gcMaxBytesMb, 0, 1024 * 1024),
        gcOlderDays: clampInt(ac.gc?.gcOlderDays, DEFAULTS.autoCollect.gc.gcOlderDays, 0, 3650),
      },
    },
    features: mergeFeatures(DEFAULTS.features, o.features),
    reclusterDelayMs: clampInt(o.reclusterDelayMs, DEFAULTS.reclusterDelayMs, 100, 60000),
    collect: {
      scope: parseScope(o.collect?.scope),
    },
    workspace: {
      allowlist: normalizeCwdPrefixes(o.workspace?.allowlist),
    },
    audience: {
      whitelist: parseIdList(o.audience?.whitelist),
      blacklist: parseIdList(o.audience?.blacklist),
    },
    custom: {
      stopSingle: parseStopSingle(o.custom?.stopSingle),
      synonyms: parseSynGroups(o.custom?.synonyms),
      aliases: parseAliases(o.custom?.aliases),
    },
    archive: {
      provider: normalizeProvider(o.archive?.provider),
    },
  }
}
