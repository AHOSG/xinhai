/**
 * actions.js —— 两步式动作面（B5）：list → find → read，另 state 查侧车。
 *
 * - list  列目录：日期块 / 条数 / 首句 / 话题 / 来源，不甩长原文。
 * - find  按词定位：走检索管线，只给短摘录与命中分量，细看再 read。
 * - read  取某条前后窗口原文（同帧相邻条目），出口过卫生清洗与预算。
 * - state 查某条判断状态侧车（B3）+ 墓碑 / 身份 / 来源；不传 entry 回总览规模。
 *
 * 所有出口文本先过 excerpt 卫生与预算截断；查不到 / 报错回上层静默降级。
 */

import { search } from './search.js'
import { clip, clipAround, sanitize } from './excerpt.js'
import { recordRecall } from './recall.js'
import { collapseClusters } from './cluster.js'
import { scanCold, planGc, pruneCold, deleteEntries, tombstoneEntry, diagInfo } from './gc.js'
import { vacuum } from '../db.js'
import { normalizeCwd, normalizeCwdPrefixes, buildCwdClause } from '../ingest/normalize.js'
import { entryVisible, gateAudience, SIDE, TIERS } from './audience.js'
import { readThinkingCold } from './thinking-cold.js'
import { recordFindSample, attachReadRank, buildReport } from './usage.js'
import { neighborLine } from './neighbors.js'
import { ALL_FEATURES_ON, DEFAULTS } from '../config.js'

const committedOnly = `f.batchId IN (SELECT batchId FROM ingest_batches WHERE status='committed')`

/** 受众上下文：适配层解析后经 args.__audience 传入；直调 / 测试未传则 null（主人侧兼容）。 */
function audienceOfArgs(args) {
  const a = args?.__audience
  return a && typeof a === 'object' ? a : null
}

/** 调用通道：tool=本体 MCP 工具面；panel=本机面板；cli=命令行；direct=内核直调 / 测试。 */
const CHANNELS = { TOOL: 'tool', PANEL: 'panel', CLI: 'cli', DIRECT: 'direct' }

/** 管理动作：归属 / 冷存清理 / 诊断标定等写改删类；撤出本体工具面，只走面板 / CLI / 主人通道。 */
const MANAGEMENT_ACTIONS = new Set(['orphans', 'reassign', 'gc', 'diag', 'usage-report', 'delete-entry', 'review-queue', 'review-done'])

/** 解析调用通道；未传或非法值回退 direct（内核直调 / 测试兼容放行）。 */
function channelOfArgs(args) {
  const c = String(args?.__channel ?? '').trim().toLowerCase()
  return Object.values(CHANNELS).includes(c) ? c : CHANNELS.DIRECT
}

/** 前置门：跨区 / 缺目录按侧别拒绝；放行返回 null。 */
function gateBlock(args) {
  const audience = audienceOfArgs(args)
  const all = args?.allWorkspaces === true || args?.allWorkspaces === 'true'
  return gateAudience(audience, { allWorkspaces: all, cwd: args?.cwd })
}

/** 预算截断出口提示（Y8）：沿用现有动作额度，不另设单次硬上限数字；超预算没给全时告知可缩小范围再调。 */
const TRUNCATED_HINT = '（已按预算截断：缩小 limit / 换更具体的词，或分两次调用。）'

/** 思考原文隔离标注：展开思考块时提示这是当时的思考过程，不等于最终判断；不替本体判状态。 */
const THINK_NOTE = '（当时的思考过程，不等于最终判断。）'
/** model 旧回复时效标注：当时的回复不代表仍成立，结论以当前为准；只挂 model 身份，不断定已改口。 */
const MODEL_STAMP = '（当时的回复，不代表仍成立；结论以当前为准。）'

function scopeArgs(args) {
  const all = args?.allWorkspaces === true || args?.allWorkspaces === 'true'
  const prefixes = normalizeCwdPrefixes(args?.__workspaceAllowlist)
  return { all, prefixes }
}

/** 工作区隔离：显式 allWorkspaces 才跨区；否则按当前目录过滤（空 cwd 退化为不过滤，供离线/降级）。 */
function scopeCwd(args) {
  const { all } = scopeArgs(args)
  return all ? '' : normalizeCwd(args?.cwd)
}

/** 目录过滤片段：all 或空作用域返回空 clause（不限目录）；否则当前目录等值 + 白名单前缀。 */
function scopeClause(args) {
  const { all, prefixes } = scopeArgs(args)
  if (all) return { clause: '', params: [] }
  return buildCwdClause(args?.cwd, prefixes)
}

/**
 * 批量算一批条目各自所属帧在会话内的相邻轮：prev=有上一帧，next=有下一帧。
 * 一次性按涉及会话取帧序，避免每条目单独查库。
 */
function contextFlags(db, items) {
  const sessions = [...new Set(items.map((i) => i.sessionId).filter(Boolean))]
  const flags = new Map()
  if (sessions.length === 0) return flags
  const frames = db
    .prepare(
      `SELECT frameId, sessionId, seq FROM frames
        WHERE sessionId IN (${sessions.map(() => '?').join(',')})
        ORDER BY sessionId ASC, seq ASC`,
    )
    .all(...sessions)
  const bySession = new Map()
  for (const f of frames) {
    const list = bySession.get(f.sessionId)
    if (list) list.push(f)
    else bySession.set(f.sessionId, [f])
  }
  for (const list of bySession.values()) {
    list.forEach((f, idx) => flags.set(f.frameId, { prev: idx > 0, next: idx < list.length - 1 }))
  }
  return flags
}

/** 行内小标记：思=这条带思考块；↑=有上一轮；↓=有下一轮。轮数 / 同簇条数不挂行内标记（Y5 收窄，最有价值的只留思与上下轮）。都没有则空串。 */
function lineMark(row, ctx) {
  const marks = []
  if (row.hasThinking) marks.push('思')
  if (ctx?.prev) marks.push('↑')
  if (ctx?.next) marks.push('↓')
  return marks.length ? `[${marks.join('')}]` : ''
}

/**
 * 压线弱证据标：过了严格门槛但贴线（score ∈ [minScore, minScore×weakBand)）判「勉强对」。
 * 放宽轮条目 score < minScore，不在此标——整轮弱由尾行「已放宽」集合级覆盖，不重复挂。
 */
export function weakTag(row, minScore, weakBand) {
  if (row.score == null) return ''
  if (row.score < minScore) return ''
  return row.score < minScore * weakBand ? '[勉强对]' : ''
}

/**
 * 覆盖率来路句：命中原查询词占比低于下限才挂（只标注、不过滤）。
 * 原词没对上、命中来自同义词扩展 → 「对上 0%，靠扩展词对上」；其余低覆盖 → 「对上 x%」。
 */
export function originTag(row, floor) {
  const n = row.queryTermN ?? 0
  if (n <= 0) return ''
  const base = row.baseHits ?? 0
  if (base / n >= floor) return ''
  const syn = row.synHits ?? 0
  const pct = Math.round((base / n) * 100)
  return base === 0 && syn > 0
    ? '对上 0%，靠扩展词对上'
    : `对上 ${pct}%`
}

/**
 * 检索口径行：本次按哪些实词捞、走了哪些扩展（同义 / 别名 / 人称翻转），让结果可回溯漏没漏。
 */
export function queryLine(result) {
  const q = result?.query
  if (!q || !Array.isArray(q.terms) || q.terms.length === 0) return ''
  const parts = [`检索词：${q.terms.join('、')}`]
  const byKind = (kind) => (q.expansions ?? []).filter((e) => e.kind === kind).map((e) => e.term)
  const syn = byKind('synonym')
  const ali = byKind('alias')
  const flip = byKind('flip')
  if (syn.length) parts.push(`同义：${syn.join('、')}`)
  if (ali.length) parts.push(`别名：${ali.join('、')}`)
  if (flip.length) parts.push(`人称：${flip.join('、')}`)
  return parts.join('；')
}

/**
 * 命中分布结论（主判断，一行）：
 * - 首条覆盖率也低于下限：没对上大半（分差再大也是矮子里拔将军，不夸突出）；
 * - 只有一条够上：不是不可靠，是没有旁证；
 * - 首末拉开：首条突出；
 * - 首末挤在一起：多条接近，词偏泛。
 * 锚点分数仍只走 detail，这里只给结论。
 */
export function hitVerdict(result, marginGap, floor = DEFAULTS.relevance.coverageTagFloor) {
  const first = result.hits?.[0]
  const n = first?.queryTermN ?? 0
  const base = first?.baseHits ?? 0
  if (n > 0 && base / n < floor) return '没对上大半。'
  if (result.total <= 1) return '只有一条够上，无旁证。'
  const top = result.topScore
  const tail = result.tailScore
  if (top == null || tail == null) return ''
  return top - tail >= marginGap ? '首条突出。' : '多条接近，词偏泛。'
}

/**
 * 帧级工具痕迹行：把 toolRefs 按工具名聚合成一行（次数 / 出错 / 结果字数）。
 * 只出轻痕迹，不带入参与结果全文；无痕迹返回 null。
 */
function toolTraceLine(toolRefsJson) {
  let refs = []
  try {
    const parsed = JSON.parse(String(toolRefsJson ?? ''))
    if (Array.isArray(parsed)) refs = parsed
  } catch {
    refs = []
  }
  const byTool = new Map()
  for (const r of refs) {
    const name = sanitize(String(r?.tool ?? '')).trim()
    if (!name) continue
    const g = byTool.get(name) ?? { count: 0, err: false, chars: 0 }
    g.count += 1
    if (r?.isError) g.err = true
    g.chars += Number(r?.resultChars) || 0
    byTool.set(name, g)
  }
  if (!byTool.size) return null
  const parts = [...byTool.entries()].map(([name, g]) => {
    const count = g.count > 1 ? ` ×${g.count}` : ''
    const chars = g.chars > 0 ? `，结果 ${g.chars} 字` : ''
    return g.err ? `${name}${count}（出错${chars}）` : `${name}${count}${chars}`
  })
  return `本轮工具：${parts.join('；')}`
}

/** 当前作用域库规模：committed 非空条目数 + 日期范围。
 * 空结果时回一行，让调用方分清「库里没有」还是「没搜对词」（D.5 memory blindness 最省的一招）。
 */
function scopeStats(db, args) {
  const scope = scopeClause(args)
  const hasSession = !!args?.session
  const hasSince = !!args?.since
  const hasUntil = !!args?.until
  // session / 日期属本次作用域收窄；目录墙（scope.clause）不计入此收窄。
  const scopedNarrow = hasSession || hasSince || hasUntil

  const bodySql = (where, withRange) => withRange
    ? `SELECT COUNT(*) c, MIN(e.date) mn, MAX(e.date) mx
         FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0 AND e.textNorm != '' AND ${where}`
    : `SELECT COUNT(*) c FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0 AND e.textNorm != '' AND ${where}`
  const shellSql = (where) => `SELECT COUNT(*) c FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0 AND e.textNorm = '' AND e.hasThinking = 1 AND ${where}`

  // 全库 committed 口径（正文附带日期范围，供无目录墙 / 无收窄时复用给本次作用域）。
  const allRow = db.prepare(bodySql(committedOnly, true)).get()
  const allShellRow = db.prepare(shellSql(committedOnly)).get()

  // 当前 cwd 墙口径；无目录墙时复用全库。正文带日期范围，供本次作用域复用。
  let cwdRow, cwdShellRow
  if (scope.clause) {
    const cwdWhere = `${committedOnly} AND ${scope.clause}`
    cwdRow = db.prepare(bodySql(cwdWhere, true)).get(...scope.params)
    cwdShellRow = db.prepare(shellSql(cwdWhere)).get(...scope.params)
  } else {
    cwdRow = allRow
    cwdShellRow = allShellRow
  }

  // 本次作用域：无 session / 日期收窄时口径同 cwd，直接复用；否则独立按作用域查。
  // 同目录被 session / 日期收窄掉的条目不算隔壁——没跨墙，只是本次没选中。
  let row, shellRow
  if (!scopedNarrow) {
    row = cwdRow
    shellRow = cwdShellRow
  } else {
    const whereParts = [committedOnly]
    const params = []
    if (hasSession) { whereParts.push('e.sessionId = ?'); params.push(args.session) }
    if (scope.clause) { whereParts.push(scope.clause); params.push(...scope.params) }
    if (hasSince) { whereParts.push('e.date >= ?'); params.push(args.since) }
    if (hasUntil) { whereParts.push('e.date <= ?'); params.push(args.until) }
    const where = whereParts.join(' AND ')
    row = db.prepare(bodySql(where, true)).get(...params)
    shellRow = db.prepare(shellSql(where)).get(...params)
  }

  const count = Number(row?.c ?? 0)
  const shell = Number(shellRow?.c ?? 0)
  const totalAll = Number(allRow?.c ?? 0)
  const inCwd = Number(cwdRow?.c ?? 0)
  const outsideBody = Math.max(0, totalAll - inCwd)
  const outsideShell = Math.max(0, Number(allShellRow?.c ?? 0) - Number(cwdShellRow?.c ?? 0))
  const outsideTotal = outsideBody + outsideShell
  const range = count > 0 ? `${row.mn} ~ ${row.mx}` : ''
  return { count, shell, range, totalAll, inCwd, outside: outsideBody, outsideShell, outsideTotal }
}

/** 规模提示行；count=0 时若全库另有归档，仍要标出隔壁条数，避免把隔离当成「没有」。 */
function scopeLine(stats, { verbose = false } = {}) {
  const outsideBody = stats.outside ?? 0
  const outsideShell = stats.outsideShell ?? 0
  const outsideTotal = stats.outsideTotal ?? outsideBody
  let outside = ''
  if (outsideTotal > 0) {
    const split = outsideShell > 0 ? `（正文 ${outsideBody} / 壳 ${outsideShell}）` : ''
    outside = `；隔壁 ${outsideTotal} 条${split}，不参与检索`
  }
  if (stats.count > 0) {
    const shell = stats.shell > 0 ? `，壳 ${stats.shell}` : ''
    // 有命中：只留短规模；隔壁解释仅在 verbose（state 总览）时附，日常 list/find 不铺。
    const outsidePart = verbose ? outside : ''
    const rangePart = stats.range ? ` · ${stats.range}` : ''
    return `（${stats.count} 条${shell}${outsidePart}${rangePart}）`
  }
  if (stats.totalAll > 0) {
    return `（本目录无归档${outside}）`
  }
  return '（库内无归档）'
}

/** 滞后人性化：刚刚 / N 分钟前 / N 小时前 / N 天前；时间戳缺失回中性提示。 */
function lagLabel(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '时间戳缺失'
  const min = Math.floor(ms / 60000)
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} 小时前`
  return `${Math.floor(h / 24)} 天前`
}

/**
 * 采集批次台账（T-30）：最近一批状态 / 滞后，pending / failed 计数。
 * 查不到批次表回 null，不挂同步行；查询失败静默降级，不阻断 state。
 */
function syncLedger(db) {
  try {
    const latest = db.prepare(
      `SELECT status, reason, updatedAt FROM ingest_batches ORDER BY updatedAt DESC LIMIT 1`,
    ).get()
    if (!latest) return null
    const pending = Number(db.prepare(`SELECT COUNT(*) c FROM ingest_batches WHERE status='pending'`).get()?.c ?? 0)
    const failed = Number(db.prepare(`SELECT COUNT(*) c FROM ingest_batches WHERE status='failed'`).get()?.c ?? 0)
    return { latest, pending, failed }
  } catch {
    return null
  }
}

/** 同步台账行：最近一批 + 未完成计数；空库时分清「还没同步到」与「库里确实没有」。 */
function syncLine(stats, ledger) {
  if (!ledger?.latest) return ''
  const lag = lagLabel(Date.now() - Number(ledger.latest.updatedAt))
  const reason = sanitize(String(ledger.latest.reason ?? '')).slice(0, 40)
  const statusText = ledger.latest.status === 'failed'
    ? `失败${reason ? `（${reason}）` : ''}`
    : String(ledger.latest.status ?? '?')
  const tail = []
  if (ledger.pending > 0) tail.push(`待同步 ${ledger.pending}`)
  if (ledger.failed > 0) tail.push(`失败 ${ledger.failed}`)
  let line = `同步：最近一批 ${lag} · ${statusText}`
  if (tail.length) line += `；${tail.join('、')}`
  if (stats.count === 0) {
    line += (ledger.pending > 0 || ledger.failed > 0)
      ? '；还没同步到，不等于库里没有。'
      : '；本目录已 committed，库里确实没有。'
  }
  return line
}

/** list：按日期分组的目录块。 */
function list(db, args, budget, cfg = {}) {
  const block = gateBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const audience = audienceOfArgs(args)
  const f = cfg.features ?? ALL_FEATURES_ON
  const where = ['e.tombstone = 0', "e.textNorm != ''", committedOnly]
  const params = []
  if (args.session) {
    where.push('e.sessionId = ?')
    params.push(args.session)
  }
  // 外人侧 scene 墙：只看标成群聊的帧，防私聊旧稿混进群。
  if (audience?.side === SIDE.GUEST) where.push("f.scene = 'group'")
  const findScope = scopeClause(args)
  if (findScope.clause) {
    where.push(findScope.clause)
    params.push(...findScope.params)
  }
  if (args.since) {
    where.push('e.date >= ?')
    params.push(args.since)
  }
  if (args.until) {
    where.push('e.date <= ?')
    params.push(args.until)
  }

  const rows = db
    .prepare(
      `SELECT e.entryId, e.sessionId, e.frameId, e.date, e.identity, e.sourceKind,
              e.userId, e.mentionedUserIds,
              e.textNorm, e.hasThinking, e.clusterId, f.title, f.scene, f.cwd
         FROM entries e
         JOIN frames f ON f.frameId = e.frameId
         WHERE ${where.join(' AND ')}
         ORDER BY e.date DESC, e.ts DESC`,
    )
    .all(...params)

  // 受众门：外人侧仅当前群 heard；未归类（cwd 空）日常检索隐藏，仅主人侧 admin 动作列出。
  const visible = rows.filter((r) => r.cwd && entryVisible(r, audience))

  // 同簇折叠：同一件事的完全重复条目只显最新一条（clusterSize 记结果集内同簇条数，行内不再拼「同簇×N」）。clusterEnabled 关则不折叠。
  const reps = f.clusterEnabled ? collapseClusters(visible) : visible
  const ctxMap = contextFlags(db, reps)
  const offset = Math.max(0, Number(args.offset) || 0)
  const b = cfg?.budget ?? {}
  const limitMax = b.resultLimitMax ?? DEFAULTS.budget.resultLimitMax
  const limitDefault = b.resultLimit ?? DEFAULTS.budget.resultLimit
  const listClip = b.listClip ?? DEFAULTS.budget.listClip
  const limit = Math.min(limitMax, Number(args.limit) || limitDefault)
  const remaining = budget.remaining('list')

  const lines = []
  let spent = 0
  let shown = 0
  let seen = 0
  let truncated = false
  for (const r of reps) {
    if (seen++ < offset) continue
    if (shown >= limit) break
    const head = sanitize(r.textNorm)
    const topic = sanitize(r.title || r.textNorm).slice(0, 24)
    const tag = r.scene === 'group' ? '群' : r.scene === 'private' ? '私' : ''
    const tagMark = tag ? `[${tag}]` : ''
    const mark = f.markersEnabled ? lineMark(r, ctxMap.get(r.frameId)) : ''
    const line = `${r.date} ${tagMark}[${r.identity ?? '?'}]${mark ? ` ${mark}` : ''} ${clip(head, listClip)}${topic ? ` · ${topic}` : ''} (${r.entryId})`
    if (spent + line.length > remaining) { truncated = true; break }
    lines.push(line)
    spent += line.length
    budget.charge('list', line)
    shown++
  }

  const stats = scopeStats(db, args)
  // 空态分两种：范围内真没归档；有条目但当前身份 / 目录不可见（被门拦住）。
  // 被拦时不泄露存在性，也不附报总数的规模行。
  const blocked = rows.length > 0 && visible.length === 0
  const guestBlocked = blocked && audience?.side === SIDE.GUEST
  const head = lines.length
    ? lines.join('\n')
    : guestBlocked
      ? '这一圈没有对你可见的记忆。'
      : '心海目录为空：还没有归档进来的旧记忆。'
  const scopePart = guestBlocked ? '' : scopeLine(stats)
  const text = `${head}${scopePart ? `\n${scopePart}` : ''}${truncated ? `\n${TRUNCATED_HINT}` : ''}`
  return { ok: true, text, hits: reps.length, total: reps.length }
}

/** find：检索命中分布 + 短摘录。 */
function find(db, args, budget, cfg) {
  const queryText = String(args.query ?? '').trim()
  if (!queryText) return { ok: false, note: 'find 需要 query。', text: '' }
  const block = gateBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const audience = audienceOfArgs(args)
  const f = cfg?.features ?? ALL_FEATURES_ON
  const started = Date.now()

  const offset = Math.max(0, Number(args.offset) || 0)
  const b = cfg?.budget ?? {}
  const limitMax = b.resultLimitMax ?? DEFAULTS.budget.resultLimitMax
  const limitDefault = b.resultLimit ?? DEFAULTS.budget.resultLimit
  const findClip = b.findClip ?? DEFAULTS.budget.findClip
  const limit = Math.min(limitMax, Number(args.limit) || limitDefault)
  const rel = cfg?.relevance ?? {}
  // 受众可见性下推到召回 SQL：外人侧仅 heard 且只限当前群会话，先过滤再分页；
  // 否则身份不可见条目占住当前页配额，total 与当前页口径错位、offset 续跑跳条。
  const visibleGuest = audience?.side === SIDE.GUEST
  // 白名单熟人跨群：本人发言 / 被他 @ 的条目放开会话墙，由后滤 entryVisible 判豁免；其余外人仍限当前群。
  const wlCross = visibleGuest && audience.tier === TIERS.WHITELIST
  const searchOpts = {
    limit,
    offset,
    session: args.session,
    scene: visibleGuest ? 'group' : undefined,
    cwd: wlCross ? undefined : scopeCwd(args),
    cwdPrefixes: wlCross ? [] : scopeArgs(args).prefixes,
    identities: visibleGuest ? ['heard'] : undefined,
    visibleSession: visibleGuest && !wlCross ? audience.sessionId || '' : undefined,
    requireCwd: true,
    since: args.since,
    until: args.until,
    recall: cfg?.recall,
    minScore: rel.minScore,
    satK: rel.satK,
    bm25: rel.bm25,
    fusion: rel.fusion,
    identity: rel.identity,
    demoteLambda: rel.coverageDemoteLambda,
    phraseIdfFloor: rel.phraseIdfFloor,
    relaxFactor: rel.relaxFactor,
    custom: cfg?.custom,
    features: cfg?.features,
  }
  const result = search(db, queryText, searchOpts)
  const tAfterSearch = Date.now()

  // 受众门双保险：身份 / 会话矩阵在动作面再过一道；下推后这里通常不再滤掉条目。
  const tPost0 = Date.now()
  result.hits = result.hits.filter((h) => h.cwd && entryVisible(h, audience))
  const tPost = Date.now() - tPost0

  const remaining = budget.remaining('find')
  const detail = args.detail === true || args.detail === 'true'
  const minScore = rel.minScore ?? DEFAULTS.relevance.minScore
  const weakBand = rel.weakBand ?? DEFAULTS.relevance.weakBand
  const marginGap = rel.marginGap ?? DEFAULTS.relevance.marginGap
  const floor = rel.coverageTagFloor ?? DEFAULTS.relevance.coverageTagFloor
  const tMark0 = Date.now()
  const ctxMap = contextFlags(db, result.hits)
  const tMark = Date.now() - tMark0
  // 命中窗口锚点：本次实词 + 各类扩展词；摘录以它们为中心取前后片段（T-18）。
  const anchorTerms = [
    ...(result.query?.terms ?? []),
    ...(result.query?.expansions ?? []).map((e) => e.term),
  ]
  const lines = []
  let spent = 0
  let truncated = false
  const showRank = result.total > 1
  const tLoop0 = Date.now()
  let tEcho = 0
  for (let idx = 0; idx < result.hits.length; idx++) {
    const h = result.hits[idx]
    if (f.recallBoostEnabled) {
      const e0 = Date.now()
      recordRecall(db, 'entry', h.entryId)
      tEcho += Date.now() - e0
    }
    const head = sanitize(h.textNorm)
    const mark = f.markersEnabled ? lineMark(h, ctxMap.get(h.frameId)) : ''
    const weak = f.evidenceTagEnabled ? weakTag(h, minScore, weakBand) : ''
    const origin = f.evidenceTagEnabled ? originTag(h, floor) : ''
    const scorePrefix = detail ? `[${h.relevance.toFixed(2)}|bm ${h.bm25.toFixed(2)}] ` : ''
    const rankIn = showRank ? ` · #${offset + idx + 1}` : ''
    const line = `${scorePrefix}${h.date} [${h.identity ?? '?'}]${mark ? ` ${mark}` : ''} ${clipAround(head, findClip, anchorTerms)} (${h.entryId}${rankIn})${weak ? ` ${weak}` : ''}${origin ? ` ${origin}` : ''}`
    if (spent + line.length > remaining) { truncated = true; break }
    lines.push(line)
    spent += line.length
    budget.charge('find', line)
  }
  const tLoop = Date.now() - tLoop0

  const tStats0 = Date.now()
  const stats = scopeStats(db, args)
  const tStats = Date.now() - tStats0
  const shown = lines.length
  const tPack0 = Date.now()
  const rest = result.total - shown
  const cand = result.totalCandidates ?? result.total
  // 三数按需省略：齐平不显「显出」（数行即知）；零命中不显 0/0，只留候选。
  const pool = lines.length === 0
    ? `候选 ${cand}`
    : shown === result.total
      ? `命中 ${result.total}；候选 ${cand}`
      : `显出 ${shown} / 命中 ${result.total}；候选 ${cand}`
  const verdict = hitVerdict(result, marginGap, floor)
  const tail = `${pool}${rest > 0 ? `，余 ${rest}（offset ${offset + shown}）` : ''}${result.relaxed ? '，已放宽' : ''}`
  // 整批判弱：整批最高覆盖率也跌破线，说明全是弱命中，不摆结果清单，只回一句等于没有。
  const weakBatch = floor > 0 && result.total > 0 && (result.maxCover ?? 1) < floor
  const topPct = Math.round((result.maxCover ?? 0) * 100)
  const head = weakBatch
    ? `这批候选最高只对上 ${topPct}%，低于 ${Math.round(floor * 100)}% 的线，等于没有。（${pool}）`
    : lines.length
      ? `${verdict}\n${lines.join('\n')}\n（${tail}）`
      : `无相关记忆，换说法或换词。（${pool}）`
  // 无结果 / 全弱时给近邻回声（仅主人侧）：最接近的实体叫法与条数，分清「没有」还是「没搜对词」。
  const noResult = weakBatch || lines.length === 0
  const nearLine = noResult && audience?.side !== SIDE.GUEST
    ? neighborLine(db, queryText, { custom: cfg?.custom, limit: 2 })
    : ''
  const qLine = lines.length > 0 && !weakBatch ? queryLine(result) : ''
  const text = `${head}${qLine ? `\n${qLine}` : ''}${nearLine ? `\n${nearLine}。` : ''}\n${scopeLine(stats)}${truncated ? `\n${TRUNCATED_HINT}` : ''}`
  const tPack = Date.now() - tPack0
  // attach：search 六段之外的动作面开销——后滤 / 上下文标记 / 规模统计 / 近邻回声 / 文本拼装；观测记账不计入。
  const tAttach = Date.now() - tAfterSearch
  if (f.usageLogEnabled) {
    recordFindSample(db, {
      query: queryText,
      hits: result.hits,
      total: result.total,
      totalCandidates: result.totalCandidates,
      latencyMs: Date.now() - started,
      exportTerms: f.usageExportEnabled,
    })
  }
  return {
    ok: true, text, hits: result.hits, total: result.total, relaxed: result.relaxed,
    totalCandidates: result.totalCandidates, topScore: result.topScore, tailScore: result.tailScore,
    timings: {
      ...result.timings, attach: tAttach,
      attachPost: tPost, attachMark: tMark, attachEcho: tEcho, attachLoop: tLoop,
      attachStats: tStats, attachPack: tPack, attachShown: shown,
    },
  }
}

/**
 * read：取指定条目原文。
 * - around=0（默认）只出本条；around=1 带上一轮；around=-1 带下一轮；around=2 前后两轮都带。
 * - 每轮先给 readPerTurn 条，超出标「还有 N 条」，可用 entry 二次展开。
 * - entry 用返回里的整串 id；只给数字 seq 时可配 session 回退。
 */
function read(db, args, budget, cfg = {}) {
  const f = cfg?.features ?? ALL_FEATURES_ON
  const entryArg = String(args.entry ?? '').trim()
  if (!entryArg) return { ok: false, note: 'read 需要 entry。', text: '' }
  const block = gateBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const audience = audienceOfArgs(args)

  // 工作区墙：与 list/find 同口径，当前目录 + 白名单前缀；跨区（allWorkspaces）才放开。
  const readScope = scopeClause(args)
  const cwdWhere = readScope.clause ? ` AND ${readScope.clause}` : ''
  const cwdParam = [...readScope.params]
  // 外人侧 scene 墙：目标帧只看群聊，私聊旧稿对群不可见（等同不存在）。
  const sceneWhere = audience?.side === SIDE.GUEST ? " AND f.scene = 'group'" : ''
  const selectTarget = `SELECT e.*, f.title, f.scene, f.cwd, f.seq AS turnSeq, f.toolRefs AS frameToolRefs
         FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0${cwdWhere}${sceneWhere}`
  // 回退查询（显式 session + 数字 seq）：主人侧定向到该会话，放开工作区等值墙，未归类条目也能回读；外人侧仍受 cwd / scene 墙约束。
  const relaxCwd = audience?.side !== SIDE.GUEST
  const fbSelect = relaxCwd ? selectTarget.replace(cwdWhere, '') : selectTarget
  const fbParam = relaxCwd ? [] : cwdParam
  let target = db.prepare(`${selectTarget} AND e.entryId = ?`).get(...cwdParam, entryArg)
  if (!target && /^\d+$/.test(entryArg) && args.session) {
    target = db.prepare(`${fbSelect} AND e.sessionId = ? AND e.seq = ?`).get(...fbParam, args.session, Number(entryArg))
  }
  // 受众门：不可见条目等同于不存在，不泄露存在性；未归类（cwd 空）只拦外人侧，主人侧显式会话可回读。
  if (!target || !entryVisible(target, audience) || (audience?.side === SIDE.GUEST && !target.cwd)) {
    return { ok: false, note: '这条不在心海里（或已撤回）。', text: '' }
  }
  if (f.usageLogEnabled) attachReadRank(db, target.entryId)

  // 同会话帧按 turn 排序，取物理相邻帧（turn 缺号也能找上一 / 下一真实轮次）
  const frames = db
    .prepare(`SELECT frameId, seq, toolRefs FROM frames WHERE sessionId = ? ORDER BY seq ASC`)
    .all(target.sessionId)
  const fidx = frames.findIndex((f) => f.frameId === target.frameId)
  const prevFrame = fidx > 0 ? frames[fidx - 1] : null
  const nextFrame = fidx >= 0 && fidx < frames.length - 1 ? frames[fidx + 1] : null

  // 相邻轮条目一次取回：上一轮 / 本轮 / 下一轮三帧合并一条 IN 查询，避免逐帧各查一次。
  const relatedFrameIds = [
    ...new Set([prevFrame?.frameId, target.frameId, nextFrame?.frameId].filter(Boolean)),
  ]
  const entriesByFrame = new Map()
  if (relatedFrameIds.length > 0) {
    const rows = db
      .prepare(
        `SELECT entryId, seq, role, identity, text, date, ts, frameId, sessionId, userId, mentionedUserIds
           FROM entries
          WHERE frameId IN (${relatedFrameIds.map(() => '?').join(',')})
            AND tombstone = 0 AND textNorm != ''
          ORDER BY seq ASC`,
      )
      .all(...relatedFrameIds)
    for (const r of rows) {
      const list = entriesByFrame.get(r.frameId) ?? []
      list.push(r)
      entriesByFrame.set(r.frameId, list)
    }
  }
  const entriesOf = (frameId) => entriesByFrame.get(frameId) ?? []

  const b = cfg?.budget ?? {}
  const aroundMin = b.aroundMin ?? DEFAULTS.budget.aroundMin
  const aroundMax = b.aroundMax ?? DEFAULTS.budget.aroundMax
  const around = Math.max(aroundMin, Math.min(aroundMax, Math.trunc(Number(args.around) || 0)))
  const readClip = Number(cfg?.budget?.readClip) || 160
  const perTurn = Math.max(1, Math.trunc(Number(cfg?.budget?.readPerTurn) || 2))

  const blockOf = (label, frameId, targetId, toolRefs) => {
    const entries = entriesOf(frameId).filter((p) => entryVisible(p, audience))
    const shown = entries.slice(0, perTurn)
    return { label, entries: shown, rest: entries.length - shown.length, targetId, toolRefs }
  }

  const blocks = []
  if (around === 1) {
    if (prevFrame) blocks.push(blockOf('【上一轮】', prevFrame.frameId, null, prevFrame.toolRefs))
    blocks.push(blockOf('【本轮】', target.frameId, target.entryId, target.frameToolRefs))
  } else if (around === -1) {
    blocks.push(blockOf('【本轮】', target.frameId, target.entryId, target.frameToolRefs))
    if (nextFrame) blocks.push(blockOf('【下一轮】', nextFrame.frameId, null, nextFrame.toolRefs))
  } else if (around === 2) {
    if (prevFrame) blocks.push(blockOf('【上一轮】', prevFrame.frameId, null, prevFrame.toolRefs))
    blocks.push(blockOf('【本轮】', target.frameId, target.entryId, target.frameToolRefs))
    if (nextFrame) blocks.push(blockOf('【下一轮】', nextFrame.frameId, null, nextFrame.toolRefs))
  } else {
    blocks.push({ label: '', entries: [target], rest: 0, targetId: target.entryId, toolRefs: target.frameToolRefs })
  }

  const remaining = budget.remaining('read')
  const lines = []
  let spent = 0
  let hits = 0
  let truncated = false
  const pushLine = (p, mark, stampGuard) => {
    const id = p.identity ?? p.role ?? '?'
    // model 旧回复挂时效注：只提示「当时 / 不代表仍成立 / 以当前为准」，不判已改口；走 markersEnabled，混 read 正文池。
    // 同一段（block）内只挂第一条 model，后续 model 行不重复拼注，避免同屏多条同句注占正文池。
    const wantStamp = f.markersEnabled && id === 'model'
    const stamp = wantStamp && !stampGuard?.stamped ? MODEL_STAMP : ''
    const line = `${mark} ${p.date} [${id}] ${clip(p.text, readClip)}${stamp} (${p.entryId})`
    if (spent + line.length > remaining) return false
    if (wantStamp && stamp) stampGuard.stamped = true
    lines.push(line)
    spent += line.length
    budget.charge('read', line)
    hits++
    return true
  }

  for (const block of blocks) {
    if (block.label) {
      if (spent + block.label.length > remaining) { truncated = true; break }
      lines.push(block.label)
      spent += block.label.length
      budget.charge('read', block.label)
    }
    const stampGuard = { stamped: false }
    for (const p of block.entries) {
      const mark = p.entryId === block.targetId ? '▶' : ' '
      if (!pushLine(p, mark, stampGuard)) { truncated = true; break }
    }
    if (block.rest > 0) {
      const restLine = `（本轮还有 ${block.rest} 条）`
      if (spent + restLine.length <= remaining) {
        lines.push(restLine)
        spent += restLine.length
        budget.charge('read', restLine)
      }
    }
    if (f.toolTraceLineEnabled) {
      const tline = toolTraceLine(block.toolRefs)
      if (tline && spent + tline.length <= remaining) {
        lines.push(tline)
        spent += tline.length
        budget.charge('read', tline)
      }
    }
  }

  // N15 思考原文按需展开：独立开关 thinkingReadEnabled；只在 read 带 thinking:true 时回捞本条，
  // 走 thinking 独立额度，不混正文池；冷存缺失 / 找不到回退中性提示，不抛栈。state 不摊开原文。
  const thinkingOn = Boolean(f.thinkingReadEnabled)
  const wantThinking = thinkingOn && truthy(args.thinking)
  const thinkingLines = []
  let thinkingTruncated = false
  if (thinkingOn && target.hasThinking) {
    if (wantThinking) {
      const thought = readThinkingCold(cfg?.paths?.cold, target.thinkingRef, {
        entryId: target.entryId,
        sessionId: target.sessionId,
        seq: target.seq,
      })
      if (thought && thought.text) {
        const left = budget.remainingThinking()
        if (left > 0) {
          // 隔离标注与原文同走 thinking 独立额度：先扣标注行，剩余给正文；不混正文池。
          const bodyBudget = Math.max(0, left - THINK_NOTE.length)
          const body = clip(thought.text, bodyBudget)
          budget.chargeThinking(THINK_NOTE.length + body.length)
          thinkingLines.push('【思考原文】', THINK_NOTE, body)
          if (body.length < sanitize(thought.text).length) thinkingTruncated = true
        } else {
          thinkingTruncated = true
        }
      } else {
        thinkingLines.push('思考副本不可用：无冷存副本或本条缺失。')
      }
    } else {
      thinkingLines.push(`思考块：${target.thinkingChars} 字；带 thinking:true 回捞原文。`)
    }
  }

  // 回指引：默认只出本条时，若库里还有相邻轮，提示方向化展开参数
  const hint = around === 0 && (prevFrame || nextFrame)
    ? '如需上下文，再调 read 带 around。'
    : ''

  const head = `${target.date} · ${sanitize(target.title ?? target.scene ?? '')}`
  const body = [...lines, ...thinkingLines].join('\n')
  const tail = [
    hint,
    thinkingTruncated ? '（思考原文已按独立额度截断。）' : '',
    truncated ? TRUNCATED_HINT : '',
  ].filter(Boolean).join('\n')
  const text = tail ? `${head}\n${body}\n${tail}` : `${head}\n${body}`
  return { ok: true, text, hits, total: hits }
}

/** state：侧车判断状态 + 基础元信息；不传 entry 时回当前作用域总览规模（条数 + 日期范围）。 */
function state(db, args, budget, cfg = {}) {
  const f = cfg?.features ?? ALL_FEATURES_ON
  const block = gateBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const audience = audienceOfArgs(args)
  const entryArg = String(args.entry ?? '').trim()
  if (!entryArg) {
    const stats = scopeStats(db, args)
    const ledger = syncLedger(db)
    const parts = [scopeLine(stats, { verbose: true }), syncLine(stats, ledger)].filter(Boolean)
    return { ok: true, text: parts.join('\n'), hits: 0, total: 0 }
  }

  // 工作区墙：与 read 同口径，当前目录 + 白名单前缀。
  const stateScope = scopeClause(args)
  const cwdWhere = stateScope.clause ? ` AND ${stateScope.clause}` : ''
  const cwdParam = [...stateScope.params]
  const selectEntry = `SELECT e.entryId, e.sessionId, e.identity, e.sourceKind, e.role, e.tombstone, e.hasThinking,
              e.userId, e.mentionedUserIds,
              e.thinkingChars, e.date, e.topic, e.clusterId, f.cwd,
              s.type, s.verdict, s.refs, s.topic AS sideTopic
         FROM entries e
         JOIN frames f ON f.frameId = e.frameId
         LEFT JOIN sidecar s ON s.entryId = e.entryId
        WHERE 1=1${cwdWhere}`
  // 回退查询：主人侧显式会话放开工作区等值墙，未归类条目可查状态；外人侧仍受 cwd 墙约束。
  const relaxCwdState = audience?.side !== SIDE.GUEST
  const fbSelectState = relaxCwdState ? selectEntry.replace(cwdWhere, '') : selectEntry
  const fbParamState = relaxCwdState ? [] : cwdParam
  let entry = db.prepare(`${selectEntry} AND e.entryId = ?`).get(...cwdParam, entryArg)
  if (!entry && /^\d+$/.test(entryArg) && args.session) {
    entry = db.prepare(`${fbSelectState} AND e.sessionId = ? AND e.seq = ?`).get(...fbParamState, args.session, Number(entryArg))
  }
  if (!entry || !entryVisible(entry, audience) || (audience?.side === SIDE.GUEST && !entry.cwd)) {
    return { ok: false, note: '这条不在心海里（或已撤回）。', text: '' }
  }

  const rows = [
    `条目: ${entry.entryId}`,
    `身份: ${entry.identity ?? '?'}`,
    `来源: ${entry.sourceKind ?? '?'} / ${entry.role ?? '?'}`,
    entry.tombstone ? '状态: 已撤回（墓碑）' : '状态: 在库',
    entry.hasThinking
      ? `思考: ${entry.thinkingChars} 字${f.thinkingReadEnabled ? '；带 thinking:true 回捞原文' : ''}`
      : '思考: 无',
    entry.topic ? `话题: ${sanitize(entry.topic)}` : '',
    entry.clusterId ? `簇: ${entry.clusterId}` : '',
    entry.type ? `侧车: ${entry.type} / ${entry.verdict ?? '-'}` : '侧车: 未写判断',
    entry.refs ? `引用: ${clip(entry.refs, cfg?.budget?.refClip ?? DEFAULTS.budget.refClip)}` : '',
  ].filter(Boolean)

  const remaining = budget.remaining('state')
  const lines = []
  let spent = 0
  let truncated = false
  for (const l of rows) {
    if (spent + l.length > remaining) { truncated = true; break }
    lines.push(l)
    spent += l.length
    budget.charge('state', l)
  }
  const text = `${lines.join('\n')}${truncated ? `\n${TRUNCATED_HINT}` : ''}`
  return { ok: true, text, hits: 1, total: 1 }
}

/**
 * admin 动作前置门（fail-closed）：
 * - 本体工具面（tool 通道）：管理动作整体不开放，本体调不动；取不到受众 / 群外人一并拦，宁错不放过。
 * - 面板 / CLI / 直调（panel / cli / direct）：主人显式通道，不挂受众兜底。
 */
function adminBlock(args) {
  const channel = channelOfArgs(args)
  if (channel === CHANNELS.TOOL) return '管理动作请走本机面板或命令行，本体工具面不开放。'
  return null
}

/** admin（主人专用）：列未归类（cwd 空）会话，供补归属；外人侧已被管理门拦住。 */
function orphans(db, args, budget) {
  const block = adminBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const rows = db
    .prepare(
      `SELECT f.sessionId, COUNT(e.entryId) AS n, MIN(f.title) AS title, MIN(f.date) AS date
         FROM frames f
         LEFT JOIN entries e ON e.frameId = f.frameId AND e.tombstone = 0 AND e.textNorm != ''
        WHERE (f.cwd IS NULL OR f.cwd = '')
          AND f.batchId IN (SELECT batchId FROM ingest_batches WHERE status='committed')
        GROUP BY f.sessionId ORDER BY MIN(f.date) DESC`,
    )
    .all()
  const lines = rows.map(
    (r) => `${r.date ?? '·'} [${r.sessionId}] ${r.n} 条${r.title ? ` · ${sanitize(r.title).slice(0, 24)}` : ''}`,
  )
  const text = lines.length ? lines.join('\n') : '没有未归类会话。'
  return { ok: true, text, hits: rows.length, total: rows.length }
}

/** admin（主人专用）：把指定会话所有 committed 帧归入目标工作区目录。 */
function reassign(db, args) {
  const block = adminBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const sessionId = String(args.session ?? '').trim()
  const cwd = normalizeCwd(args.cwd)
  if (!sessionId || !cwd) return { ok: false, note: 'reassign 需要 session 和 cwd。', text: '' }
  const info = db
    .prepare(
      `UPDATE frames SET cwd = ?
        WHERE sessionId = ?
          AND batchId IN (SELECT batchId FROM ingest_batches WHERE status='committed')`,
    )
    .run(cwd, sessionId)
  const changes = Number(info?.changes ?? 0)
  if (changes === 0) return { ok: false, note: `会话 ${sessionId} 没有可归类条目。`, text: '' }
  return { ok: true, text: `已把会话 ${sessionId} 归入 ${cwd}（${changes} 帧）。`, hits: changes, total: changes }
}

/** admin（主人专用）：单条打墓碑删除，清派生索引；cold 副本保留，重采不回灌。 */
function deleteEntry(db, args) {
  const block = adminBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const entryId = String(args.entry ?? args.entryId ?? '').trim()
  if (!entryId) return { ok: false, note: 'delete-entry 需要 entry 条目 id。', text: '' }
  // 默认 dry-run：先给不可恢复提醒；真删必须显式 confirm:true。
  if (!truthy(args.confirm)) {
    return {
      ok: true,
      text: `预览：条目 ${entryId} 将被打墓碑并清派生索引（词项 / 三元组 / 实体 / 侧车 / 引用）；cold 副本保留，重采不会回灌。此操作不可恢复，确认后再带 confirm:true 执行。`,
      hits: 0,
      total: 1,
    }
  }
  const res = tombstoneEntry(db, entryId)
  if (res.missing) return { ok: false, note: `条目 ${entryId} 不存在。`, text: '' }
  if (res.already) return { ok: true, text: `条目 ${entryId} 已是墓碑状态，无需重复处理。`, hits: 0, total: 1 }
  const d = res.derived
  const text = `已删除条目 ${entryId}（打墓碑，检索不可见）；清派生：词项 ${d.terms}、三元组 ${d.trigrams}、实体 ${d.entities}、侧车 ${d.sidecar}、引用 ${d.recalls}。cold 副本保留；重采不会回灌。`
  return { ok: true, text, hits: 1, total: 1, deleted: res }
}

/** 解析条目 tags JSON；坏件 / 空值回空对象，不阻断待审清单。 */
function parseTags(raw) {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(String(raw))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** 高风险类型中文标注（T-12）。 */
const RISK_LABELS = {
  source: '外部/转述来源',
  attribution: '归属歧义（缺号缺昵称）',
}

/** admin（主人专用）：列高风险待复核条目。不拦入库；主人确认后再走 reassign / delete-entry 修正归属 / 身份 / 去留。 */
function reviewQueue(db, args) {
  const block = adminBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const rows = db
    .prepare(
      `SELECT e.entryId, e.sessionId, e.date, e.identity, e.tags, e.textNorm, f.title
         FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0 AND e.tags LIKE '%"risk"%'
        ORDER BY e.date DESC LIMIT 50`,
    )
    .all()
  const pending = []
  for (const r of rows) {
    const tags = parseTags(r.tags)
    if (tags.reviewed === true) continue
    const risks = Array.isArray(tags.risk) ? tags.risk : []
    if (risks.length) pending.push({ r, risks })
  }
  if (pending.length === 0) return { ok: true, text: '没有待复核的高风险条目。', hits: 0, total: 0 }
  const lines = pending.map(({ r, risks }) => {
    const label = risks.map((k) => RISK_LABELS[k] ?? k).join('、')
    return `${r.date} [${r.identity ?? '?'}] 风险:${label} (${r.entryId}) ${clipAround(r.textNorm, 60, [])}`
  })
  return { ok: true, text: lines.join('\n'), hits: pending.length, total: pending.length }
}

/** admin（主人专用）：把条目标记为已复核；归属 / 身份 / 去留的修正仍走 reassign / delete-entry。 */
function reviewDone(db, args) {
  const block = adminBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const entryId = String(args.entry ?? args.entryId ?? '').trim()
  if (!entryId) return { ok: false, note: 'review-done 需要 entry 条目 id。', text: '' }
  const row = db.prepare('SELECT tags FROM entries WHERE entryId = ?').get(entryId)
  if (!row) return { ok: false, note: `条目 ${entryId} 不存在。`, text: '' }
  const tags = parseTags(row.tags)
  tags.reviewed = true
  tags.reviewedAt = Date.now()
  db.prepare('UPDATE entries SET tags = ? WHERE entryId = ?').run(JSON.stringify(tags), entryId)
  return { ok: true, text: `条目 ${entryId} 已标记复核完成；归属 / 身份 / 去留修正走 reassign / delete-entry。`, hits: 1, total: 1 }
}

/** 字节数人性化：B / KB / MB。 */
function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

/** 布尔入参归一：只认 true / 'true'，其余回退 false。 */
function truthy(value) {
  return value === true || value === 'true'
}

/**
 * gc（主人专用）：冷存清理。默认 dry-run 只出预览；真删需 confirm:true。
 * 连带删库内旧条目必须显式 withEntries:true，且不可恢复；自动档不走本动作。
 */
function gc(db, args, _budget, cfg = {}) {
  const block = adminBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const coldDir = cfg?.paths?.cold
  if (!coldDir) return { ok: false, note: '未配置冷存目录。', text: '' }

  const session = String(args.session ?? '').trim()
  const olderThanDays = Math.max(0, Math.trunc(Number(args.olderThan) || 0))
  const maxBytesMb = Math.max(0, Number(args.maxBytesMb) || 0)
  const withEntries = truthy(args.withEntries)
  const confirm = truthy(args.confirm)
  const doVacuum = truthy(args.vacuum)

  const rows = scanCold(coldDir)
  const plan = planGc(rows, db, { olderThanDays, maxBytesMb, session })
  const candidates = plan.candidates

  if (candidates.length === 0) {
    return { ok: true, text: '没有符合条件的冷存可清理。', hits: 0, total: 0 }
  }

  const lines = candidates.map((c) => {
    const entry = c.entryCount > 0 ? `（库内 ${c.entryCount} 条）` : '（库内无条目）'
    return `会话 ${c.sessionId} 冷存 ${formatBytes(c.size)}${entry}`
  })

  // dry-run：不删任何文件 / 行，只列候选与释放预估。
  if (!confirm) {
    const preview = `预览清理：${lines.join('；')}；合计释放 ${formatBytes(plan.releasedBytes)}。`
    const reminder = withEntries
      ? '本次为预览，尚未删除；确认后才真删。'
      : '冷存删除后旧条目仍在库内、可被检索；要一并删条目，再次调用 gc 带 withEntries:true。'
    return { ok: true, text: `${preview}\n${reminder}`, hits: candidates.length, total: candidates.length }
  }

  const ids = candidates.map((c) => c.sessionId)
  const pruned = pruneCold(coldDir, ids)
  let deleted = null
  let vacuumed = false
  if (withEntries) {
    deleted = deleteEntries(db, ids)
    if (doVacuum) vacuumed = vacuum(db)
  }
  const missing = pruned.missing.length ? `；跳过缺失 ${pruned.missing.join(', ')}` : ''
  const rejectedNote = pruned.rejected.length ? `；拒绝越界路径 ${pruned.rejected.join(', ')}` : ''

  if (withEntries) {
    const entryTotal = deleted?.entries ?? 0
    const text = `已清冷存 ${pruned.removed.length} 份，释放 ${formatBytes(plan.releasedBytes)}；连带删库条目 ${entryTotal} 条（不可恢复）${missing}${rejectedNote}。`
    return {
      ok: true,
      text: vacuumed ? `${text}\n已 VACUUM 收缩。` : text,
      hits: pruned.removed.length,
      total: ids.length,
      deleted,
      missing: pruned.missing,
      rejected: pruned.rejected,
    }
  }

  const text = `已清冷存 ${pruned.removed.length} 份，释放 ${formatBytes(plan.releasedBytes)}${missing}${rejectedNote}。\n冷存删除后旧条目仍在库内、可被检索；要一并删条目，再次调用 gc 带 withEntries:true。`
  return { ok: true, text, hits: pruned.removed.length, total: ids.length, missing: pruned.missing, rejected: pruned.rejected }
}

/** diag（主人专用，只读）：路径 / 库规模 / 开关 / 降级原因；不暴露 userId 等隐私字段。 */
function diag(db, args, _budget, cfg = {}) {
  const block = adminBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const info = diagInfo(db, cfg?.paths ?? {}, {
    features: cfg?.features,
    storeReason: cfg?.storeReason,
    nodeVersion: cfg?.nodeVersion,
  })
  const pathLine = Object.entries(info.paths)
    .map(([k, exists]) => `${k} ${exists ? '存在' : '缺失'}`)
    .join('；')
  const dbLine = `库：frames.db ${info.db.fileMb} MB；frames ${info.db.frames}；entries ${info.db.entries}；cold ${info.db.coldSessions} 份 / ${info.db.coldMb} MB`
  const featLines = Object.entries(info.features).map(([k, v]) => `  ${k}: ${v ? 'true' : 'false'}`)
  const reasonLine = info.reasons.length ? `降级原因：${info.reasons.join('；')}` : '降级原因：无'
  const text = [`路径：${pathLine}`, dbLine, '开关：', ...featLines, reasonLine].join('\n')
  return { ok: true, text, hits: 1, total: 1 }
}

/** admin（主人专用）：导出脱敏标定报文。只读聚合，不联网、不写文件；不含原句 / 正文 / 身份。 */
function usageReport(db, args, cfg) {
  const block = adminBlock(args)
  if (block) return { ok: false, note: block, text: '' }
  const f = cfg?.features ?? ALL_FEATURES_ON
  const report = buildReport(db, { exportTerms: f.usageExportEnabled })
  return {
    ok: true,
    text: JSON.stringify(report, null, 2),
    hits: report.traces.length,
    total: report.traces.length,
  }
}

/** 动作面分发。cfg 为可选阈值覆盖（budget / recall / relevance / features / paths），缺省走内核默认。 */
export function runAction(db, action, args, budget, cfg = {}) {
  // 通道门兜底：管理动作在本体工具面通道一律拒，即使各函数漏挂 adminBlock 也放不出去。
  if (MANAGEMENT_ACTIONS.has(action) && channelOfArgs(args) === CHANNELS.TOOL) {
    return { ok: false, note: '管理动作请走本机面板或命令行，本体工具面不开放。', text: '' }
  }
  switch (action) {
    case 'list':
      return list(db, args, budget, cfg)
    case 'find':
      return find(db, args, budget, cfg)
    case 'read':
      return read(db, args, budget, cfg)
    case 'state':
      return state(db, args, budget, cfg)
    case 'orphans':
      return orphans(db, args, budget)
    case 'reassign':
      return reassign(db, args)
    case 'delete-entry':
      return deleteEntry(db, args)
    case 'review-queue':
      return reviewQueue(db, args)
    case 'review-done':
      return reviewDone(db, args)
    case 'gc':
      return gc(db, args, budget, cfg)
    case 'diag':
      return diag(db, args, budget, cfg)
    case 'usage-report':
      return usageReport(db, args, cfg)
    default:
      return { ok: false, note: `未知动作：${action}。`, text: '' }
  }
}
