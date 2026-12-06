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
import { BudgetTracker } from '../core/recall/budget.js'
import { logQuery } from '../core/recall/log.js'
import { listSessionFiles, copyToCold, ingestFile } from './ingest/collect.js'
import { writeThinkingCold } from './ingest/thinking.js'
import { registerAutoCollect } from './auto-collect.js'
import { writeSession } from './store.js'
import { recluster } from '../core/store/writer.js'

export const name = 'fish-xinhai'

/** 只依赖 tools：它一定在；别的服务缺了也不影响降级。 */
export const inject = ['tools']

const clamp = (value, fallback, min, max) => {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(Math.trunc(number), max))
}

/**
 * 分批编排：过滤已归档（除单补 / refresh），按 offset 切一批。
 * 返回 { list, total, slice, done, remaining }；纯函数便于单测。
 */
export function planBatch(files, knownIds, { onlySession, refresh, offset, batchSize } = {}) {
  let list = files
  if (onlySession) {
    list = list.filter((f) => f.id === onlySession)
  } else if (!refresh) {
    list = list.filter((f) => !knownIds.has(f.id))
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

export function apply(ctx, config = {}) {
  const paths = resolvePaths(config)
  const cfg = resolveConfig(config)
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

  // 帧库打开失败：不注册检索能力，心海缺席时本体照常工作（5.5）。
  let store = null
  let budget = null
  try {
    store = openStore(paths.db)
    budget = new BudgetTracker(cfg.budget)
    try { recluster(store.db) } catch { /* 存量回填失败不阻断检索 */ }
  } catch (error) {
    warn(`帧库打开失败，心海检索未挂载：${String(error?.message ?? error).slice(0, 120)}`)
  }

  /**
   * 句柄自愈兜底：轻探当前句柄是否仍可用；若已被关闭 / 失效（database is not open），
   * 按库路径重开并替换 store。重开失败置空走原有静默降级，不在调用路径抛错。
   */
  function ensureOpen() {
    if (!store) return null
    try {
      store.db.prepare('PRAGMA user_version').get()
      return store
    } catch {
      try { store?.close?.() } catch { /* 旧句柄关闭失败忽略 */ }
      try {
        store = openStore(paths.db)
        try { recluster(store.db) } catch { /* 回填失败不阻断 */ }
        return store
      } catch (error) {
        warn(`帧库重开失败，心海检索未挂载：${String(error?.message ?? error).slice(0, 120)}`)
        store = null
        return null
      }
    }
  }

  const tools = ctx.tools
  if (!tools || typeof tools.register !== 'function') {
    warn('没有 tools 服务，心海工具没注册')
    return
  }

  // 功能开关（默认全关，由主人配置显式打开）：feat.recallEnabled / feat.collectEnabled 闸住入口注册。
  const feat = cfg.features

  if (feat.recallEnabled) {
  tools.register({
    name: 'her_xinhai',
    description:
      '翻心海里归档下来的旧记忆（跨会话长期旁路库）。只读补充层：不吵醒会话、不改不删、不回写本体。' +
      'list=列目录（日期块 / 条数 / 首句 / 话题 / 来源）；find=按词定位命中分布，只给短摘录；' +
      'state=查某条的判断状态侧车；read=取某条原文，需要前后轮上下文时传 around:1。一次只给一小段，细看再用 session / entry 指过去。' +
      (feat.markersEnabled
        ? '行内标记：思=这条带思考块，↑=同会话还有上一轮，↓=还有下一轮，轮×N=同一轮还有其余几条，同簇×N=同一件事的其余完全重复条目；有标记的可优先 read 展开。'
        : '') +
      (feat.toolTraceLineEnabled
        ? 'read 每轮正文末尾挂一行「本轮工具：工具名（成功/出错，结果 N 字）」，只记这轮调过什么、成没成、结果多长，不带入参与结果全文。'
        : '') +
      (feat.latencyLineEnabled ? '末尾一行是本次耗时。' : ''),
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'find', 'state', 'read'],
          description: 'list=列目录；find=按词找；state=查状态侧车；read=取某条原文。不给就是 list。',
        },
        query: { type: 'string', description: 'find 时找什么：几个词或一句大意。' },
        session: { type: 'string', description: 'read / state 定位会话；entry 只给数字 seq 时配合本项回退查找。' },
        entry: { type: 'string', description: 'read / state 指定条目：用 find/list 返回里括号内的整串 id（形如 session:seq）；只给数字 seq 时需同时给 session。' },
        around: { type: 'number', description: 'read 附带前后几轮上下文：0=只出本条（默认）；1=前后各一轮，每轮带整轮正文。' },
        cwd: { type: 'string', description: '限定哪个工作区目录；不给就用当前会话所在工作区。' },
        allWorkspaces: { type: 'boolean', description: 'true=跨工作区翻全部记忆；默认只翻当前工作区。' },
        since: { type: 'string', description: 'list 只看这天及以后：11-08 或 2026-11-08。' },
        until: { type: 'string', description: 'list 只看这天及以前：11-10 或 2026-11-10。' },
        offset: { type: 'number', description: '分页偏移（C2 内联分页）。' },
        limit: { type: 'number', description: '最多给几条 / 几行。' },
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
      const ready = ensureOpen()
      if (!ready) {
        return { ok: false, note: '心海帧库不可用，回退本体回忆。' }
      }
      const action = String(args?.action ?? 'list').trim().toLowerCase()
      // 工作区隔离：默认只翻当前 cwd；显式 allWorkspaces 或显式给 cwd 才放开 / 指定。
      const base = args ?? {}
      const all = base.allWorkspaces === true || base.allWorkspaces === 'true'
      const effectiveArgs = { ...base }
      if (!effectiveArgs.cwd && !all) {
        const cwd = currentCwdOf(exec)
        if (cwd) effectiveArgs.cwd = cwd
      }
      const started = Date.now()
      try {
        const result = runAction(ready.db, action, effectiveArgs, budget, cfg)
        const latencyMs = Date.now() - started
        const hitCount = Array.isArray(result.hits) ? result.hits.length : result.hits ?? 0
        logQuery(ready.db, {
          query: effectiveArgs.query,
          action,
          hitCount,
          latencyMs,
          note: result.ok ? '' : result.note,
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
  async function runCollect(args = {}) {
    const ready = ensureOpen()
    if (!ready) return { ok: false, note: '心海帧库不可用，回退本体回忆。' }
    const onlySession = String(args.session ?? '').trim()
    const refresh = args.refresh === true || args.refresh === 'true'
    const batchSize = clamp(args.batchSize, 5, 1, 50)
    const offset = clamp(args.offset, 0, 0, 1_000_000)

    let files
    try {
      files = await listSessionFiles(paths.dshHome)
    } catch (error) {
      return { ok: false, note: `枚举会话流水失败：${String(error?.message ?? error).slice(0, 120)}` }
    }

    const knownIds = new Set(
      ready.db
        .prepare(`SELECT DISTINCT sessionId FROM frames WHERE batchId IN (SELECT batchId FROM ingest_batches WHERE status='committed')`)
        .all()
        .map((r) => r.sessionId),
    )

    const plan = planBatch(files, knownIds, { onlySession, refresh, offset, batchSize })
    const { total, slice, done, remaining } = plan

    const totals = { frames: 0, entries: 0, thinkingShell: 0, terms: 0, entities: 0, skipped: 0, injections: 0, badLines: 0 }
    const errors = []
    let okCount = 0

    for (const f of slice) {
      try {
        const copy = await copyToCold(f.file, paths.cold, f.id)
        // 离线解析只在心海自己的副本上做，全程不回宿主取原文（副本隔离承诺）。
        const parsed = await ingestFile(copy.copy, { id: f.id })
        // reasoning 原文先落 cold 独立 jsonl，指针随条目落库；原文不进正文列与倒排。
        // thinkingColdEnabled 关：不落 cold jsonl，thinkingRef 留空。
        const thinkingRef = feat.thinkingColdEnabled
          ? await writeThinkingCold(paths.cold, f.id, parsed)
          : null
        const res = writeSession(ready.db, parsed, { thinkingRef }, feat)
        okCount++
        totals.frames += res.frames
        totals.entries += res.entries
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
    return { ok: true, text: lines.join('\n') }
  }

  if (feat.collectEnabled) {
  tools.register({
    name: 'her_xinhai_collect',
    description:
      '手动把 fish 会话流水归档进心海帧库（写库口，区别于只读的 her_xinhai）：只读宿主流水，先隔离冷存副本再离线解析落库；幂等，重跑不重复入库。默认全量扫 sessions，分批处理，返回进度与剩余份数，带 offset 再次调用续跑；传 session 只补采某一会话。',
    parameters: {
      type: 'object',
      properties: {
        session: { type: 'string', description: '只补采该会话 id；不给则全量枚举。' },
        batchSize: { type: 'number', description: '本批处理份数，默认 5，范围 1~50。' },
        offset: { type: 'number', description: '续跑偏移：上次返回的 done 值；从该位置切下一批。' },
        refresh: { type: 'boolean', description: 'true=强制重扫已归档会话做增量；默认跳过已 committed 的会话。' },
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
        { type: 'text', text: String(out?.ok ? out.text : `[心海采集未执行：${out?.note || '原因不明'}]`) },
      ],
    },
    async execute(args) {
      try {
        return await runCollect(args)
      } catch (error) {
        return { ok: false, note: String(error?.message ?? error).slice(0, 200) }
      }
    },
  })
  }

  // 自动采集调度钩子：分源开关，默认全关；帧库不可用时不挂。关停随插件 dispose 一起收。
  // 采集入口总开关关闭时，自动钩子一并不挂（没有写库口可复用）。
  const disposers = []
  if (store && feat.collectEnabled) {
    try {
      const auto = registerAutoCollect(ctx, {
        paths,
        cfg: cfg.autoCollect,
        store,
        collect: (args) => runCollect(args),
        log: (level, msg) => (level === 'warn' ? warn(msg) : info(msg)),
      })
      if (typeof auto?.dispose === 'function') disposers.push(() => auto.dispose())
    } catch (error) {
      warn(`自动采集钩子挂载失败：${String(error?.message ?? error).slice(0, 120)}`)
    }
  }

  function shutdown() {
    for (const d of disposers) {
      try { d() } catch { /* 关停单项失败不阻断其余 */ }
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
  }
}
