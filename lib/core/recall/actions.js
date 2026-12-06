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
import { clip, sanitize } from './excerpt.js'
import { recordRecall } from './recall.js'
import { normalizeCwd } from '../ingest/normalize.js'
import { ALL_FEATURES_ON } from '../config.js'

const committedOnly = `f.batchId IN (SELECT batchId FROM ingest_batches WHERE status='committed')`

/** 工作区隔离：显式 allWorkspaces 才跨区；否则按 cwd 过滤（空 cwd 退化为不过滤，供离线/降级）。 */
function scopeCwd(args) {
  const all = args?.allWorkspaces === true || args?.allWorkspaces === 'true'
  return all ? '' : normalizeCwd(args?.cwd)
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

/** 行内小标记：思=这条带思考块；↑=有上一轮；↓=有下一轮；轮×N=同一轮里还有 N-1 条；同簇×N=同一件事的其余重复条目。都没有则空串。 */
function lineMark(row, ctx, frameCount) {
  const marks = []
  if (row.hasThinking) marks.push('思')
  if (ctx?.prev) marks.push('↑')
  if (ctx?.next) marks.push('↓')
  const n = frameCount?.get(row.frameId) ?? 1
  if (n > 1) marks.push(`轮×${n}`)
  if (row.clusterSize && row.clusterSize > 1) marks.push(`同簇×${row.clusterSize}`)
  return marks.length ? `[${marks.join('')}]` : ''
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
    const stat = g.err ? '出错' : '成功'
    const chars = g.chars > 0 ? `，结果 ${g.chars} 字` : ''
    return `${name}${g.count > 1 ? ` ×${g.count}` : ''}（${stat}${chars}）`
  })
  return `本轮工具：${parts.join('；')}`
}

/** 统计结果集里同帧（同一轮）条目条数，供「轮×N」标记。 */
function frameCounts(items) {
  const counts = new Map()
  for (const i of items) counts.set(i.frameId, (counts.get(i.frameId) ?? 0) + 1)
  return counts
}

/**
 * 同簇折叠：clusterId 相同的条目只保留首条（调用方保证已按优劣 / 时间排序），
 * 代表挂 clusterSize（结果集内同簇条数）；无簇条目各自成组。返回代表数组，顺序沿用输入。
 */
function collapseClusters(items) {
  const groups = new Map()
  for (const it of items) {
    const key = it.clusterId ?? `__${it.entryId}`
    const g = groups.get(key)
    if (g) g.push(it)
    else groups.set(key, [it])
  }
  const reps = []
  for (const g of groups.values()) {
    if (g.length > 1) g[0].clusterSize = g.length
    reps.push(g[0])
  }
  return reps
}

/**
 * 当前作用域库规模：committed 非空条目数 + 日期范围。
 * 空结果时回一行，让调用方分清「库里没有」还是「没搜对词」（D.5 memory blindness 最省的一招）。
 */
function scopeStats(db, args) {
  const baseWhere = [committedOnly]
  const params = []
  if (args?.session) { baseWhere.push('e.sessionId = ?'); params.push(args.session) }
  const cwd = scopeCwd(args)
  if (cwd) { baseWhere.push('f.cwd = ?'); params.push(cwd) }
  if (args?.since) { baseWhere.push('e.date >= ?'); params.push(args.since) }
  if (args?.until) { baseWhere.push('e.date <= ?'); params.push(args.until) }

  const row = db
    .prepare(
      `SELECT COUNT(*) c, MIN(e.date) mn, MAX(e.date) mx
         FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0 AND e.textNorm != '' AND ${baseWhere.join(' AND ')}`,
    )
    .get(...params)
  const shellRow = db
    .prepare(
      `SELECT COUNT(*) c FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0 AND e.textNorm = '' AND e.hasThinking = 1 AND ${baseWhere.join(' AND ')}`,
    )
    .get(...params)
  // 全库 committed 非空正文总数；隔壁只按工作区墙（cwd）计：全库 − 当前 cwd 工作区总数。
  // 同目录被 session / 日期范围收窄掉的条目不算隔壁——它们没跨墙，只是本次没选中。
  // 目的：让隔离边界看得见，检索不到不等于库里没有（D.5 memory blindness）。
  const allRow = db
    .prepare(
      `SELECT COUNT(*) c FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0 AND e.textNorm != '' AND ${committedOnly}`,
    )
    .get()
  const cwdParams = []
  let cwdWhere = committedOnly
  if (cwd) { cwdWhere += ' AND f.cwd = ?'; cwdParams.push(cwd) }
  const cwdRow = db
    .prepare(
      `SELECT COUNT(*) c FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0 AND e.textNorm != '' AND ${cwdWhere}`,
    )
    .get(...cwdParams)
  // 隔壁壳同口径按 cwd 墙拆：全库思考壳 − 当前 cwd 思考壳；壳不进倒排，单列不混进正文。
  const allShellRow = db
    .prepare(
      `SELECT COUNT(*) c FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0 AND e.textNorm = '' AND e.hasThinking = 1 AND ${committedOnly}`,
    )
    .get()
  const cwdShellRow = db
    .prepare(
      `SELECT COUNT(*) c FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0 AND e.textNorm = '' AND e.hasThinking = 1 AND ${cwdWhere}`,
    )
    .get(...cwdParams)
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
function scopeLine(stats) {
  const outsideBody = stats.outside ?? 0
  const outsideShell = stats.outsideShell ?? 0
  const outsideTotal = stats.outsideTotal ?? outsideBody
  let outside = ''
  if (outsideTotal > 0) {
    const split = outsideShell > 0 ? `（正文 ${outsideBody}，思考空壳 ${outsideShell}）` : ''
    outside = `；另隔壁/路过归档 ${outsideTotal} 条${split}，不参与检索`
  }
  if (stats.count > 0) {
    const shell = stats.shell > 0 ? `，思考空壳 ${stats.shell}` : ''
    return `（当前作用域库内 ${stats.count} 条${shell}${outside}，覆盖 ${stats.range}）`
  }
  if (stats.totalAll > 0) {
    return `（当前作用域库内没有归档条目${outside}）`
  }
  return '（库内还没有归档条目）'
}

/** list：按日期分组的目录块。 */
function list(db, args, budget, cfg = {}) {
  const f = cfg.features ?? ALL_FEATURES_ON
  const where = ['e.tombstone = 0', "e.textNorm != ''", committedOnly]
  const params = []
  if (args.session) {
    where.push('e.sessionId = ?')
    params.push(args.session)
  }
  const cwd = scopeCwd(args)
  if (cwd) {
    where.push('f.cwd = ?')
    params.push(cwd)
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
              e.textNorm, e.hasThinking, e.clusterId, f.title, f.scene
         FROM entries e
         JOIN frames f ON f.frameId = e.frameId
         WHERE ${where.join(' AND ')}
         ORDER BY e.date DESC, e.ts DESC`,
    )
    .all(...params)

  // 同簇折叠：同一件事的完全重复条目只显最新一条，其余挂「同簇×N」。clusterEnabled 关则不折叠。
  const reps = f.clusterEnabled ? collapseClusters(rows) : rows
  const ctxMap = contextFlags(db, reps)
  const frameCount = frameCounts(reps)
  const offset = Math.max(0, Number(args.offset) || 0)
  const limit = Math.min(50, Number(args.limit) || 20)
  const remaining = budget.remaining('list')

  const lines = []
  let spent = 0
  let shown = 0
  let seen = 0
  for (const r of reps) {
    if (seen++ < offset) continue
    if (shown >= limit) break
    const head = sanitize(r.textNorm)
    const topic = sanitize(r.title || r.textNorm).slice(0, 24)
    const tag = r.scene === 'group' ? '群' : r.scene === 'private' ? '私' : '·'
    const mark = f.markersEnabled ? lineMark(r, ctxMap.get(r.frameId), frameCount) : ''
    const line = `${r.date} [${tag}][${r.identity ?? '?'}]${mark ? ` ${mark}` : ''} ${clip(head, 60)}${topic ? ` · ${topic}` : ''} (${r.entryId})`
    if (spent + line.length > remaining) break
    lines.push(line)
    spent += line.length
    budget.charge('list', line)
    shown++
  }

  const stats = scopeStats(db, args)
  const head = lines.length
    ? lines.join('\n')
    : '心海目录为空：还没有归档进来的旧记忆。'
  const text = `${head}\n${scopeLine(stats)}`
  return { ok: true, text, hits: reps.length, total: reps.length }
}

/** find：检索命中分布 + 短摘录。 */
function find(db, args, budget, cfg) {
  const queryText = String(args.query ?? '').trim()
  if (!queryText) return { ok: false, note: 'find 需要 query。', text: '' }
  const f = cfg?.features ?? ALL_FEATURES_ON

  const offset = Math.max(0, Number(args.offset) || 0)
  const limit = Math.min(50, Number(args.limit) || 20)
  const result = search(db, queryText, {
    limit,
    offset,
    session: args.session,
    cwd: scopeCwd(args),
    since: args.since,
    until: args.until,
    recall: cfg?.recall,
    minScore: cfg?.relevance?.minScore,
    satK: cfg?.relevance?.satK,
    features: cfg?.features,
  })

  const remaining = budget.remaining('find')
  const ctxMap = contextFlags(db, result.hits)
  const frameCount = frameCounts(result.hits)
  const lines = []
  let spent = 0
  for (const h of result.hits) {
    if (f.recallBoostEnabled) recordRecall(db, 'entry', h.entryId)
    const head = sanitize(h.textNorm)
    const mark = f.markersEnabled ? lineMark(h, ctxMap.get(h.frameId), frameCount) : ''
    const line = `[${h.relevance.toFixed(2)}|bm ${h.bm25.toFixed(2)}] ${h.date} [${h.identity ?? '?'}]${mark ? ` ${mark}` : ''} ${clip(head, 120)} (${h.entryId})`
    if (spent + line.length > remaining) break
    lines.push(line)
    spent += line.length
    budget.charge('find', line)
  }

  const stats = scopeStats(db, args)
  const head = lines.length
    ? `${lines.join('\n')}\n（候选 ${result.totalCandidates}，命中 ${result.total}${result.relaxed ? '，已放宽门槛' : ''}）`
    : '心海没检索到相关记忆。'
  const text = `${head}\n${scopeLine(stats)}`
  return { ok: true, text, hits: result.hits, total: result.total, relaxed: result.relaxed }
}

/**
 * read：取指定条目原文。
 * - around=0（默认）只出本条；around=1 附前后各一轮（同会话相邻帧），每轮带整轮正文。
 * - entry 用返回里的整串 id；只给数字 seq 时可配 session 回退。
 */
function read(db, args, budget, cfg = {}) {
  const f = cfg?.features ?? ALL_FEATURES_ON
  const entryArg = String(args.entry ?? '').trim()
  if (!entryArg) return { ok: false, note: 'read 需要 entry。', text: '' }

  const selectTarget = `SELECT e.*, f.title, f.scene, f.seq AS turnSeq, f.toolRefs AS frameToolRefs
         FROM entries e JOIN frames f ON f.frameId = e.frameId
        WHERE e.tombstone = 0`
  let target = db.prepare(`${selectTarget} AND e.entryId = ?`).get(entryArg)
  if (!target && /^\d+$/.test(entryArg) && args.session) {
    target = db.prepare(`${selectTarget} AND e.sessionId = ? AND e.seq = ?`).get(args.session, Number(entryArg))
  }
  if (!target) return { ok: false, note: '这条不在心海里或已撤回。', text: '' }

  // 同会话帧按 turn 排序，取物理相邻帧（turn 缺号也能找上一 / 下一真实轮次）
  const frames = db
    .prepare(`SELECT frameId, seq, toolRefs FROM frames WHERE sessionId = ? ORDER BY seq ASC`)
    .all(target.sessionId)
  const fidx = frames.findIndex((f) => f.frameId === target.frameId)
  const prevFrame = fidx > 0 ? frames[fidx - 1] : null
  const nextFrame = fidx >= 0 && fidx < frames.length - 1 ? frames[fidx + 1] : null

  const entriesOf = (frameId) =>
    db
      .prepare(
        `SELECT entryId, seq, role, identity, text, date, ts
           FROM entries
          WHERE frameId = ? AND tombstone = 0 AND textNorm != ''
          ORDER BY seq ASC`,
      )
      .all(frameId)

  const around = Math.max(0, Math.min(1, Number(args.around) || 0))
  const blocks = []
  if (around === 1) {
    if (prevFrame) blocks.push({ label: '── 上一轮 ──', entries: entriesOf(prevFrame.frameId), targetId: null, toolRefs: prevFrame.toolRefs })
    blocks.push({ label: '── 本轮 ──', entries: entriesOf(target.frameId), targetId: target.entryId, toolRefs: target.frameToolRefs })
    if (nextFrame) blocks.push({ label: '── 下一轮 ──', entries: entriesOf(nextFrame.frameId), targetId: null, toolRefs: nextFrame.toolRefs })
  } else {
    blocks.push({ label: '', entries: [target], targetId: target.entryId, toolRefs: target.frameToolRefs })
  }

  const remaining = budget.remaining('read')
  const lines = []
  let spent = 0
  let hits = 0
  const pushLine = (p, mark) => {
    const line = `${mark} ${p.date} [${p.identity ?? p.role ?? '?'}] ${clip(p.text, 260)} (${p.entryId})`
    if (spent + line.length > remaining) return false
    lines.push(line)
    spent += line.length
    budget.charge('read', line)
    hits++
    return true
  }

  for (const block of blocks) {
    if (block.label) {
      if (spent + block.label.length > remaining) break
      lines.push(block.label)
      spent += block.label.length
      budget.charge('read', block.label)
    }
    for (const p of block.entries) {
      const mark = p.entryId === block.targetId ? '▶' : ' '
      if (!pushLine(p, mark)) break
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

  // 回指引：默认只出本条时，若库里还有相邻轮，提示可再传 around:1 展开
  const hint = around === 0 && (prevFrame || nextFrame)
    ? '如需前 / 后一轮上下文，再调 read 传 around:1（entry 用本条 id）。'
    : ''

  const head = `${target.date} · ${target.title ?? target.scene ?? ''}`
  const text = hint ? `${head}\n${lines.join('\n')}\n${hint}` : `${head}\n${lines.join('\n')}`
  return { ok: true, text, hits, total: hits }
}

/** state：侧车判断状态 + 基础元信息；不传 entry 时回当前作用域总览规模（条数 + 日期范围）。 */
function state(db, args, budget) {
  const entryArg = String(args.entry ?? '').trim()
  if (!entryArg) {
    const stats = scopeStats(db, args)
    return { ok: true, text: scopeLine(stats), hits: 0, total: 0 }
  }

  const selectEntry = `SELECT e.entryId, e.identity, e.sourceKind, e.role, e.tombstone, e.hasThinking,
              e.thinkingChars, e.date, e.topic, e.clusterId,
              s.type, s.verdict, s.refs, s.topic AS sideTopic
         FROM entries e
         LEFT JOIN sidecar s ON s.entryId = e.entryId`
  let entry = db.prepare(`${selectEntry} WHERE e.entryId = ?`).get(entryArg)
  if (!entry && /^\d+$/.test(entryArg) && args.session) {
    entry = db.prepare(`${selectEntry} WHERE e.sessionId = ? AND e.seq = ?`).get(args.session, Number(entryArg))
  }
  if (!entry) return { ok: false, note: '这条不在心海里。', text: '' }

  const rows = [
    `entry: ${entry.entryId}`,
    `身份: ${entry.identity ?? '?'}`,
    `来源: ${entry.sourceKind ?? '?'} / ${entry.role ?? '?'}`,
    entry.tombstone ? '状态: 已撤回（墓碑）' : '状态: 在库',
    `thinking: ${entry.hasThinking ? `${entry.thinkingChars} 字` : '无'}`,
    entry.topic ? `话题: ${sanitize(entry.topic)}` : '',
    entry.clusterId ? `簇: ${entry.clusterId}` : '',
    entry.type ? `侧车: ${entry.type} / ${entry.verdict ?? '-'}` : '侧车: 未写判断',
    entry.refs ? `引用: ${clip(entry.refs, 120)}` : '',
  ].filter(Boolean)

  const remaining = budget.remaining('state')
  const lines = []
  let spent = 0
  for (const l of rows) {
    if (spent + l.length > remaining) break
    lines.push(l)
    spent += l.length
    budget.charge('state', l)
  }
  const text = lines.join('\n')
  return { ok: true, text, hits: 1, total: 1 }
}

/** 动作面分发。cfg 为可选阈值覆盖（budget / recall / relevance），缺省走内核默认。 */
export function runAction(db, action, args, budget, cfg = {}) {
  switch (action) {
    case 'list':
      return list(db, args, budget, cfg)
    case 'find':
      return find(db, args, budget, cfg)
    case 'read':
      return read(db, args, budget, cfg)
    case 'state':
      return state(db, args, budget)
    default:
      return { ok: false, note: `未知动作 ${action}。`, text: '' }
  }
}
