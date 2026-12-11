/**
 * fish/index.js —— fish（dsh/cordis）适配层入口：心海插件契约 apply(ctx, config)。
 *
 * 中立内核（建库 / 检索管线 / 动作面 / 预算 / 日志）在 ../core，本层只负责：
 *   - dsh 插件契约：name / inject / tools.register / execute(args, exec)；
 *   - 从执行上下文取当前工作区 cwd、宿主日志转发；
 *   - fish 数据目录路径推导。
 *
 * 边界（主稿 11.0 / 5.5）：
 *   - 检索只查心海自建帧库；本体 events 仅作分类标签挂接，不进候选集、不参与命中。
 *   - 不改 fish 本体 recall，不改 trillion / 全痕等他方插件，不回写对方 events / 库。
 *   - 心海报错 / 超时 / 库缺失 / 查不到，一律当「心海无补充」，回退本体原有回忆链路，
 *     不向会话抛检索错误、不打断本轮回复。
 *
 * 工具面：统一一个 recall 口 `her_xinhai`，动作面 list / find / state / read（B5 两步式）。
 */

import { resolvePaths } from './config.js'
import { resolveConfig } from '../core/config.js'
import { openDb } from '../core/db.js'
import { runAction } from '../core/recall/actions.js'
import { scanCold, planGc, pruneCold } from '../core/recall/gc.js'
import { BudgetTracker } from '../core/recall/budget.js'
import { logQuery } from '../core/recall/log.js'
import { buildAudience, SIDE } from '../core/recall/audience.js'
import { sceneOf } from './ingest/text.js'
import { listSessionFiles, copyToCold, ingestFile } from './ingest/collect.js'
import { loadChannelMap } from './ingest/channels.js'
import { loadBridgeHistoryPool, attachBridgeIds } from './ingest/bridge-history.js'
import { loadNicknameIdMap, buildNicknameResolver } from './ingest/nickname-id.js'
import { writeThinkingCold } from './ingest/thinking.js'
import { registerAutoCollect } from './auto-collect.js'
import { writeSession } from './store.js'
import { recluster, backfillTrigrams } from '../core/store/writer.js'
import {
  FileStore, deepMerge, registerRoutes, stateDirectory, VERSION,
} from './panel.js'

export const name = 'fish-xinhai'

/** 只依赖 tools：它一定在；别的服务缺了也不影响降级。 */
export const inject = ['tools']

const clamp = (value, fallback, min, max) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(Math.trunc(number), max))
}

/** 查询日志归因指纹：插件版本 + 本次参与打分的分量开关，便于事后分清「库长了」还是「加了分量」。 */
export function featFingerprint(f) {
  const on = (k) => (f[k] ? 1 : 0)
  return `v${VERSION}; phrase=${on('phraseBoostEnabled')},entity=${on('entityBoostEnabled')},ident=${on('identityBoostEnabled')},recall=${on('recallBoostEnabled')},cover=${on('coverageDemoteEnabled')},dedup=${on('dropCoveredSingleEnabled')},tagfloor=${on('tagStopwordFloorEnabled')},tagmulti=${on('tagMultiCharOnlyEnabled')}`
}

/** 分段计时指纹：六段毫秒并进日志备注，定位慢在哪一段；无计时结果不落串。 */
export function timingFingerprint(t) {
  if (!t) return ''
  const parts = [
    ['q', t.query], ['r', t.recall], ['s', t.stats],
    ['f', t.features], ['sc', t.score], ['k', t.rank], ['a', t.attach],
  ]
  const main = parts.map(([k, v]) => `${k}=${Number.isFinite(v) ? Math.trunc(v) : 0}`).join(',')
  // attach 内部分段（仅 find 动作有）：ap 后滤 / am 上下文标记 / ae 回声写库 / al 逐条拼装 / as 规模统计 / ak 尾段拼装；n=出口条数。
  if (Number.isFinite(t.attachShown)) {
    const sub = [
      ['ap', t.attachPost], ['am', t.attachMark], ['ae', t.attachEcho],
      ['al', t.attachLoop], ['as', t.attachStats], ['ak', t.attachPack], ['n', t.attachShown],
    ].map(([k, v]) => `${k}=${Number.isFinite(v) ? Math.trunc(v) : 0}`).join(',')
    return `${main}; ${sub}`
  }
  return main
}

/** 边界段指纹：setup=入口到内核动作前（开库/取上下文/受众解析），core=内核动作，post=返回后记账拼装。 */
export function boundaryFingerprint(b) {
  if (!b) return ''
  const parts = [['setup', b.setup], ['core', b.core], ['post', b.post]]
  return parts.map(([k, v]) => `${k}=${Number.isFinite(v) ? Math.trunc(v) : 0}`).join(',')
}

/**
 * 分批编排：过滤已归档（除单补 / refresh），按 offset 切一批。
 * `known` 兼容两种口径：
 *   - Map<sessionId, size>：增量指纹——无记录或文件字节数变化才重采，一致跳过；
 *   - Set<sessionId>：旧口径，按已归档 id 整份跳过。
 * 返回 { list, total, slice, done, remaining }；纯函数便于单测。
 */
export function planBatch(files, known, { onlySession, refresh, offset, batchSize } = {}) {
  let list = files
  const isMap = known instanceof Map
  if (onlySession) {
    list = list.filter((f) => f.id === onlySession)
  } else if (!refresh) {
    list = list.filter((f) => {
      if (isMap) {
        const prev = known.get(f.id)
        return prev === undefined || prev !== f.size
      }
      return !known.has(f.id)
    })
  }
  const total = list.length
  const start = Math.max(0, Number(offset) || 0)
  const slice = list.slice(start, start + batchSize)
  const done = start + slice.length
  return { list, total, slice, done, remaining: Math.max(0, total - done) }
}

/** 从执行上下文取当前会话出生目录（工作区）；取不到返回空串，交检索层退化为不过滤。 */
function currentCwdOf(exec) {
  return String(
    exec?.agent?.session?.header?.cwd ??
      exec?.agent?.session?.cwd ??
      exec?.session?.header?.cwd ??
      exec?.session?.cwd ??
      '',
  ).trim()
}

/**
 * 从执行上下文取会话 id 与场景，构建受众上下文（场景二分类在内核判定）。
 * - 直调 / 测试：无任何执行上下文 → null，内核按主人侧兼容不过滤。
 * - 运行时有上下文但解析不出会话：保守按外人侧收紧（无 sessionId 全隐藏），不默认主人侧放行。
 * 场景优先查 fish 落盘的 channels 映射，回退标题 / 旧桥前缀约定。
 */
function audienceOf(exec, cwd, channelMap, audienceCfg) {
  const session = exec?.agent?.session ?? exec?.session ?? null
  if (!session && !exec?.message) return null
  const header = session?.header ?? {}
  const msg = exec?.message ?? {}
  const sessionId = String(header.id ?? session?.id ?? '').trim()
  const agentPreset = session?.agentPreset ?? header.agentPreset ?? ''
  const title = String(header.title ?? session?.title ?? '')
  // 问话人稳定号（QQ 号）：取不到留空，内核按普通群友保守处理，不放开白名单跨群。
  const userId = String(msg.userId ?? msg.senderId ?? msg.peerId ?? msg.from ?? header.userId ?? '').trim()
  if (!sessionId) {
    return buildAudience({ side: SIDE.GUEST, sessionId: '', scene: 'unknown', cwd, userId, whitelist: audienceCfg?.whitelist, blacklist: audienceCfg?.blacklist })
  }
  const scene = sceneOf({}, { id: sessionId, agentPreset, title }, { channelMap })
  return buildAudience({ sessionId, scene, cwd, userId, whitelist: audienceCfg?.whitelist, blacklist: audienceCfg?.blacklist })
}

export function apply(ctx, config = {}) {
  const paths = resolvePaths(config)
  const patchRaw = config && typeof config === 'object' ? config : {}
  // 可注入的建库函数，便于测试模拟「库不可用」。
  const openStore = typeof config.openStore === 'function' ? config.openStore : openDb

  const warn = (message) => {
    try {
      ctx.logger?.warn?.(`[xinhai] ${message}`)
    } catch {
      /* 日志失败不算故障 */
    }
  }
  const info = (message) => {
    try {
      ctx.logger?.info?.(`[xinhai] ${message}`)
    } catch {
      /* 忽略 */
    }
  }

  // 面板稀疏覆盖层：部署配置（patchRaw）之上叠加 settings.json；面板写入后即时重算。
  const fileStore = new FileStore({ dir: stateDirectory(), file: 'settings.json' })

  // 帧库打开失败：不注册检索能力，心海缺席时本体照常工作（5.5）。
  let store = null
  let budget = null
  let storeReason = ''
  // N3：存量归簇回填不再开库同步跑（库大后挡首查）；改装载后延迟异步触发，随 dispose 一起收。
  let reclusterTimer = null
  let disposed = false
  let layer = {}
  let cfg = resolveConfig(deepMerge(patchRaw, layer))
  // fish 落盘的场次映射（sessionId → scene）；起步异步载入，采集当批前刷新一次。
  let channelMap = new Map()

  const wiring = {
    ctx,
    paths,
    patchRaw,
    layer,
    store: null,
    storeReason: '',
    cfg,
    registeredTools: [],
    offTools: null,
    offAuto: null,
    logger: { warn, info },
  }

  const reclusterDelayMs = cfg.reclusterDelayMs
  function armRecluster() {
    if (!store || disposed || reclusterTimer !== null) return
    reclusterTimer = setTimeout(() => {
      reclusterTimer = null
      if (disposed) return
      try { recluster(store?.db) } catch { /* 回填失败不阻断检索 */ }
      try { backfillTrigrams(store?.db) } catch { /* 三元组回填失败不阻断检索，查询侧回退现算兜底 */ }
    }, reclusterDelayMs)
  }
  try {
    store = openStore(paths.db)
    budget = new BudgetTracker(cfg.budget)
    wiring.store = store
    armRecluster()
  } catch (error) {
    storeReason = String(error?.message ?? error).slice(0, 120)
    wiring.storeReason = storeReason
    warn(`帧库打开失败，心海检索未挂载：${storeReason}`)
  }

  /**
   * 句柄自愈兜底：轻探当前句柄是否仍可用；若已被关闭 / 失效（database is not open），
   * 按库路径重开并替换 store。重开失败置空走原有静默降级，不在调用路径抛错。
   */
  function ensureOpen() {
    if (!store) return null
    try {
      store.db.prepare('PRAGMA user_version').get()
      wiring.store = store
      return store
    } catch {
      try { store?.close?.() } catch { /* 旧句柄关闭失败忽略 */ }
      try {
        store = openStore(paths.db)
        wiring.store = store
        armRecluster()
        return store
      } catch (error) {
        warn(`帧库重开失败，心海检索未挂载：${String(error?.message ?? error).slice(0, 120)}`)
        store = null
        wiring.store = null
        return null
      }
    }
  }

  // 场次映射异步载入；缺文件 / 解析失败留空 Map，场景判定走兜底规则，不阻断挂载。
  loadChannelMap(paths.channels)
    .then((m) => { if (!disposed) channelMap = m })
    .catch(() => { /* 场次表读不到不阻断 */ })

  const tools = ctx.tools
  if (!tools || typeof tools.register !== 'function') {
    warn('没有 tools 服务，心海工具没注册')
  }

  /**
   * 重挂检索工具：面板改 recallEnabled / 相关档位后先卸旧定义再按最新 cfg 挂回。
   * execute 每轮读闭包内最新 cfg，数值类改动下次调用即生效。
   */
  function syncTools() {
    if (!tools || typeof tools.register !== 'function') return
    if (wiring.offTools) {
      try { wiring.offTools() } catch { /* 旧定义拆除失败忽略 */ }
      wiring.offTools = null
    }
    wiring.registeredTools = []
    if (!cfg.features.recallEnabled) return

    const off = tools.register({
      name: 'her_xinhai',
      description:
        '查心海归档的旧记忆。只读：list 列条目、find 按词找、state 看单条状态、read 取原文。' +
        '归属 / 清理 / 采集 / 诊断等管理动作不在本体工具面开放，请走本机面板或命令行。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'find', 'state', 'read'],
            description: '选动作，默认 list。',
          },
          query: { type: 'string', description: 'find 检索词或大意。' },
          session: { type: 'string', description: '定位会话（read/state/reassign/collect/gc）。' },
          entry: { type: 'string', description: '条目 id（find/list 括号内整串）；纯序号需配 session。' },
          around: { type: 'number', description: 'read 翻轮：0 本条（默认）、1 上一轮、-1 下一轮、2 前后两轮。' },
          thinking: { type: 'boolean', description: 'read 是否回捞本条思考原文；默认只给字数。' },
          detail: { type: 'boolean', description: 'find 是否附相关度分，默认不附。' },
          cwd: { type: 'string', description: 'reassign 目标目录；日常目录自动取。' },
          batchSize: { type: 'number', description: 'collect 每批份数，默认 5（1~50）。' },
          refresh: { type: 'boolean', description: 'collect 强制重扫已归档会话，默认跳过。' },
          since: { type: 'string', description: 'list 起始日期（11-08 / 2026-11-08）。' },
          until: { type: 'string', description: 'list 截止日期。' },
          offset: { type: 'number', description: 'list/find 翻页偏移，续跑取已取条数；collect 续跑同用。' },
          limit: { type: 'number', description: '返回条数上限。' },
          olderThan: { type: 'number', description: 'gc 保留最近 N 天，0 不按日期。' },
          maxBytesMb: { type: 'number', description: 'gc 冷存上限 MB，超了从最旧删，0 不按大小。' },
          withEntries: { type: 'boolean', description: 'gc 连带删库内条目；默认 false，true 才删、不可恢复。' },
          confirm: { type: 'boolean', description: 'gc true 才真删，默认仅预览。' },
          vacuum: { type: 'boolean', description: 'gc 删条目后是否收缩库文件，默认 false。' },
        },
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            ok: { type: 'boolean' },
            text: { type: 'string' },
            note: { type: 'string' },
          },
          required: ['ok'],
        },
        render: (_args, out) => [
          { type: 'text', text: String(out?.ok ? out.text : `[心海无补充：${out?.note || '原因不明'}]`) },
        ],
      },
      async execute(args, exec) {
        const tIn = Date.now()
        const ready = ensureOpen()
        if (!ready) {
          return { ok: false, note: '心海暂不可用，回退本体回忆。' }
        }
        const feat = cfg.features
        const action = String(args?.action ?? 'list').trim().toLowerCase()
        // 工作区隔离：默认只翻当前 cwd；模型接口不暴露 cwd / allWorkspaces，目录由 exec 自动取；直调 / 脚本仍可传 cwd / allWorkspaces 覆盖。
        const base = args ?? {}
        const all = base.allWorkspaces === true || base.allWorkspaces === 'true'
        const effectiveArgs = { ...base, __channel: 'tool' }
        if (!effectiveArgs.cwd && !all) {
          const cwd = currentCwdOf(exec)
          if (cwd) effectiveArgs.cwd = cwd
        }
        // 受众门（独立开关）：解析当前侧别 / 会话 / 群 id 传入检索层；开关关则不带，内核按主人侧兼容。
        let audience = null
        if (feat.audienceGateEnabled) {
          audience = audienceOf(exec, effectiveArgs.cwd || currentCwdOf(exec), channelMap, cfg?.audience)
          effectiveArgs.__audience = audience
        }
        // 检索可见目录白名单（T-39）：只给主人侧；外人侧不享受，仍只认当前群目录。
        if (audience?.side !== SIDE.GUEST) {
          effectiveArgs.__workspaceAllowlist = cfg?.workspace?.allowlist ?? []
        }
        // collect 属写库管理动作：本体工具面不开放，只走面板 / CLI / 自动钩子；这里直接拦。
        if (action === 'collect') {
          return { ok: false, note: '采集等管理动作请走本机面板或命令行，本体工具面不开放。', text: '' }
        }
        const started = Date.now()
        try {
          const result = runAction(ready.db, action, effectiveArgs, budget, { ...cfg, paths, storeReason: wiring.storeReason })
          const tAfterCore = Date.now()
          const latencyMs = Date.now() - started
          const hitCount = Array.isArray(result.hits) ? result.hits.length : result.hits ?? 0
          const fp = featFingerprint(feat)
          const tp = timingFingerprint(result.timings)
          const bp = boundaryFingerprint({ setup: started - tIn, core: latencyMs, post: Date.now() - tAfterCore })
          logQuery(ready.db, {
            query: effectiveArgs.query,
            action,
            hitCount,
            latencyMs,
            note: result.ok ? [fp, tp, bp].filter(Boolean).join('; ') : result.note,
          })
          if (!result.ok) return { ok: false, note: result.note || '心海无补充。' }
          const cost = latencyMs < 1000 ? `${latencyMs}ms` : `${(latencyMs / 1000).toFixed(2)}s`
          const latencyLine = feat.latencyLineEnabled ? `\n（耗时 ${cost}）` : ''
          return { ok: true, text: `${result.text}${latencyLine}`, note: '' }
        } catch (error) {
          // 静默降级：不向会话抛检索错误。
          return { ok: false, note: String(error?.message ?? error).slice(0, 200) }
        }
      },
    })
    wiring.offTools = typeof off === 'function' ? off : null
    wiring.registeredTools = [{ name: 'her_xinhai', reason: 'recallEnabled' }]
  }

  /**
   * 手动采集：枚举宿主 v4 流水 → 只读隔离冷存副本 → 离线解析 → 落帧库。
   * 自动钩子（压缩落定 / 静止兜底）同样复用本链路；幂等由条目 UNIQUE 兜底，
   * 重跑不重复入库；单份失败不中断整轮。不绕隔离、不接宿主中途推送。
   *
   * 分批：默认每次只处理一批（batchSize 份），返回进度 done/total 与剩余份数，
   * 调用方带 offset 再次调用即可续跑，避免全量串行撞上宿主工具超时。
   * 已 committed 的会话默认跳过（重跑只补缺）；refresh=true 强制重扫，session 单补不过滤。
   */
  async function runCollect(args = {}, audience = null) {
    // 写库门：群聊（外人侧）拒采集；自动钩子后台回调不传 audience，按主人侧放行。
    if (audience?.side === SIDE.GUEST) {
      return { ok: false, note: '群聊不可写库采集。', text: '' }
    }
    const feat = cfg.features
    const ready = ensureOpen()
    if (!ready) return { ok: false, note: '心海暂不可用，回退本体回忆。' }
    const onlySession = String(args.session ?? '').trim()
    const refresh = args.refresh === true || args.refresh === 'true'
    const batchSize = clamp(args.batchSize, 5, 1, 50)
    const offset = clamp(args.offset, 0, 0, 1_000_000)

    let files
    try {
      // 采集边界：默认只采 fishRoot 目录树下的会话；cfg.collect.scope 给了前缀白名单则按它。
      const scopePrefixes = cfg.collect.scope.length ? cfg.collect.scope : [paths.fishRoot]
      channelMap = await loadChannelMap(paths.channels).catch(() => new Map())
      files = await listSessionFiles(paths.dshHome, { allowedCwdPrefixes: scopePrefixes })
    } catch (error) {
      return { ok: false, note: `枚举流水失败：${String(error?.message ?? error).slice(0, 120)}` }
    }

    // 可选回挂桥历史发送者号：开关开才读；历史缺失返回空池，不阻断采集。
    const bridgePool = feat.bridgeIdAttachEnabled
      ? await loadBridgeHistoryPool(paths.bridgeHistory).catch(() => null)
      : null
    // 昵称反查补号：开关开才建对照表；历史缺失返回空表，resolver 全留空，不阻断采集。
    const nicknameResolver = feat.nicknameIdAttachEnabled
      ? buildNicknameResolver(await loadNicknameIdMap(paths.bridgeHistory).catch(() => new Map()))
      : null

    // 增量指纹：已 committed 会话记录最近批次的文件字节数；与当前文件 size 比对，变化才重采。
    const knownIds = new Map(
      ready.db
        .prepare(
          `SELECT b.sessionId, b.size FROM ingest_batches b
            WHERE b.status = 'committed'
              AND b.batchId IN (SELECT batchId FROM frames)
              AND b.updatedAt = (
                SELECT MAX(x.updatedAt) FROM ingest_batches x
                 WHERE x.sessionId = b.sessionId AND x.status = 'committed'
              )`,
        )
        .all()
        .map((r) => [r.sessionId, Number(r.size) || 0]),
    )

    const plan = planBatch(files, knownIds, { onlySession, refresh, offset, batchSize })
    const { total, slice, done, remaining } = plan

    const totals = { frames: 0, entries: 0, updated: 0, thinkingShell: 0, terms: 0, entities: 0, skipped: 0, injections: 0, badLines: 0 }
    const errors = []
    let okCount = 0

    for (const f of slice) {
      try {
        const copy = await copyToCold(f.file, paths.cold, f.id)
        // 离线解析只在心海自己的副本上做，全程不回宿主取原文（副本隔离承诺）。
        const parsed = await ingestFile(copy.copy, { id: f.id, channelMap })
        if (bridgePool) attachBridgeIds(parsed, bridgePool)
        // reasoning 原文先落 cold 独立 jsonl，指针随条目落库；原文不进正文列与倒排。
        // thinkingColdEnabled 关：不落 cold jsonl，thinkingRef 留空。
        const thinkingRef = feat.thinkingColdEnabled
          ? await writeThinkingCold(paths.cold, f.id, parsed)
          : null
        const res = writeSession(ready.db, parsed, { thinkingRef, size: f.size, nicknameIdResolver: nicknameResolver }, feat, cfg.custom)
        okCount++
        totals.frames += res.frames
        totals.entries += res.entries
        totals.updated += res.updated ?? 0
        totals.thinkingShell += res.thinkingShell ?? 0
        totals.terms += res.terms
        totals.entities += res.entities ?? 0
        totals.skipped += res.skipped
        totals.injections += parsed.stats.injections
        totals.badLines += parsed.stats.badLines
      } catch (error) {
        errors.push(`${f.id}: ${String(error?.message ?? error).slice(0, 100)}`)
      }
    }

    if (onlySession && okCount === 0 && errors.length === 0) {
      return { ok: false, note: `没找到会话 ${onlySession} 的流水。` }
    }

    const progress = onlySession
      ? `采集进度：本批 ${slice.length} 份`
      : `采集进度：${done}/${total}（枚举 ${files.length} 份，已归档 ${knownIds.size} 份）`
    const summary = `帧 ${totals.frames} · 正文条目 ${totals.entries - totals.thinkingShell} · 思考空壳 ${totals.thinkingShell} · 词项 ${totals.terms} · 实体 ${totals.entities} · 跳过 ${totals.skipped} · 注入 ${totals.injections} · 坏行 ${totals.badLines}`
    const lines = [progress, summary]

    if (remaining > 0) {
      lines.push(`剩余 ${remaining} 份，再次调用 collect（offset: ${done}）继续。`)
    } else {
      lines.push(`采集完成：成功 ${okCount} / 失败 ${errors.length}（共 ${total} 份）`)
    }
    if (errors.length) lines.push('失败：' + errors.slice(0, 5).join('；'))

    // 自动冷存清理：采集收尾顺带跑一档；只清冷存副本，绝不连带删库条目；结果写日志，不进会话出口。
    const gcCfg = cfg.autoCollect?.gc ?? {}
    if (gcCfg.autoGcEnabled) {
      try {
        const rows = scanCold(paths.cold)
        const plan = planGc(rows, ready.db, {
          olderThanDays: gcCfg.gcOlderDays,
          maxBytesMb: gcCfg.gcMaxBytesMb,
        })
        if (plan.candidates.length > 0) {
          const pruned = pruneCold(paths.cold, plan.candidates.map((c) => c.sessionId))
          const mb = (plan.releasedBytes / 1024 / 1024).toFixed(2)
          info(`自动清冷存 ${pruned.removed.length} 份，释放 ${mb} MB；库内条目未自动删除。`)
        }
      } catch (error) {
        warn(`自动冷存清理失败：${String(error?.message ?? error).slice(0, 120)}`)
      }
    }

    return { ok: true, text: lines.join('\n') }
  }

  /**
   * 重挂自动采集钩子：collectEnabled 开关 / 自动采集档位变更后先摘旧钩子再按最新 cfg 挂回。
   */
  function syncAuto() {
    if (wiring.offAuto) {
      try { wiring.offAuto() } catch { /* 旧钩子拆除失败忽略 */ }
      wiring.offAuto = null
    }
    if (!store || !cfg.features.collectEnabled) return
    try {
      const auto = registerAutoCollect(ctx, {
        paths,
        cfg: cfg.autoCollect,
        store,
        collect: (args) => runCollect(args),
        log: (level, msg) => (level === 'warn' ? warn(msg) : info(msg)),
      })
      wiring.offAuto = typeof auto?.dispose === 'function' ? () => auto.dispose() : null
    } catch (error) {
      warn(`自动采集钩子挂载失败：${String(error?.message ?? error).slice(0, 120)}`)
    }
  }

  /** 面板写入覆盖层后：重算生效配置 → 刷新预算 → 重挂工具与自动钩子。 */
  function reload() {
    if (disposed) return
    cfg = resolveConfig(deepMerge(patchRaw, wiring.layer))
    wiring.cfg = cfg
    wiring.storeReason = storeReason
    if (budget) budget.budgets = cfg.budget
    syncTools()
    syncAuto()
  }

  /**
   * 面板管理动作通道：回环面板显式发起，通道标 panel；内核据此放行管理动作，不挂受众兜底。
   * collect 走采集链路；其余动作交内核动作面。本体工具面走 tool 通道，进不到这里。
   */
  wiring.adminAction = async (action, args = {}) => {
    const ready = ensureOpen()
    if (!ready) return { ok: false, note: '心海暂不可用。', text: '' }
    const channelArgs = { ...(args && typeof args === 'object' ? args : {}), __channel: 'panel' }
    if (action === 'collect') return runCollect(channelArgs, null)
    return runAction(ready.db, action, channelArgs, budget, { ...cfg, paths, storeReason: wiring.storeReason })
  }

  syncTools()
  syncAuto()

  // 面板：挂回环只读状态 / 设置两条路由；宿主无 webServer 时静默降级。先读覆盖层再按其重算。
  const offRoutes = registerRoutes(ctx, wiring)
  fileStore.read()
    .then((layer) => { if (!disposed) { wiring.layer = layer; reload() } })
    .catch(() => { /* 覆盖层读不到按空层起步 */ })

  function shutdown() {
    disposed = true
    if (offRoutes) {
      try { offRoutes() } catch { /* 路由拆除失败忽略 */ }
    }
    if (wiring.offTools) {
      try { wiring.offTools() } catch { /* 工具拆除失败忽略 */ }
    }
    if (wiring.offAuto) {
      try { wiring.offAuto() } catch { /* 钩子拆除失败忽略 */ }
    }
    if (reclusterTimer !== null) {
      try { clearTimeout(reclusterTimer) } catch { /* 清不掉不阻断 */ }
      reclusterTimer = null
    }
    try {
      store?.close?.()
    } catch {
      /* 关闭失败不算故障 */
    }
  }

  // cordis 的 ctx.effect(fn) 会立即调用 fn，并把「返回值」当作停用 disposer 注册。
  // 这里必须传工厂 () => shutdown：若直接传 shutdown，装载当下就会执行关库，
  // 且返回 undefined 不注册任何 disposer，句柄随即失效（database is not open）。
  if (typeof ctx.effect === 'function') ctx.effect(() => shutdown, 'xinhai.shutdown')
  else ctx.on?.('dispose', shutdown)

  info(`已挂载（帧库：${paths.db}）`)

  return {
    close() {
      shutdown()
    },
    dispose() {
      shutdown()
    },
    /** 面板 / 测试直调的管理动作通道（channel=panel）；本体工具面不走这里。 */
    adminAction: (action, args) => wiring.adminAction(action, args),
  }
}
