/**
 * writer.js —— 归一后落库（T4：B2 字段化 / B6 指针 / B7 归一 / C3 日期 / O-2 派生量 / O-16 写隔离）。
 *
 * 写隔离（O-16）：先开 pending 批次，事务内写帧 / 条目 / 倒排词；完整性校验通过才标 committed，
 * 半成品 / 失败批次不进检索候选。幂等由 entries UNIQUE(sessionId, seq, textHash) 兜底，重复入跳过。
 */

import { createHash } from 'node:crypto'
import {
  normalizeText,
  firstSentence,
  lengthBucket,
  isTrivial,
  normalizeCwd,
  trigrams,
} from '../ingest/normalize.js'
import { termFrequencies } from '../ingest/terms.js'
import { extractEntities } from '../ingest/entities.js'
import { refreshLibraryMeta } from '../meta.js'
import { ALL_FEATURES_ON } from '../config.js'

const sha1 = (s) => createHash('sha1').update(String(s)).digest('hex').slice(0, 16)

export function createBatchId(sessionId, now = Date.now()) {
  return `b_${sessionId}_${now}`
}

/**
 * 归簇键（O-7 口径①：只归完全重复）：同会话正文 textHash 相同 → 同一簇。
 * 无 textHash / 空正文壳返回 null，不参与归簇折叠。近重复（不同措辞复述）留待样本够后再上。
 */
export function clusterKey(sessionId, textHash) {
  if (!textHash) return null
  return `c_${sessionId}:${textHash}`
}

/**
 * 存量回填：把 clusterId 仍为 null 的正文条目按 (sessionId, textHash) 补归簇键。
 * 幂等；空正文思考壳不参与。仅补 NULL 行，已落键的不重写。
 */
export function recluster(db) {
  db.prepare(
    `UPDATE entries
       SET clusterId = 'c_' || sessionId || ':' || textHash
     WHERE clusterId IS NULL AND tombstone = 0
       AND textNorm != '' AND textHash IS NOT NULL AND textHash != ''`,
  ).run()
}

/**
 * 三元组存量回填：给入库时还没预存 trigrams 的正文条目按 textNorm 补算入库。
 * 幂等；只补 trigrams 表无记录的条目，已落三元组的不重写。空正文壳不参与。
 */
export function backfillTrigrams(db) {
  const rows = db.prepare(
    `SELECT entryId, textNorm FROM entries
      WHERE tombstone = 0 AND textNorm != ''
        AND NOT EXISTS (SELECT 1 FROM trigrams WHERE entryId = entries.entryId)`,
  ).all()
  if (rows.length === 0) return { backfilled: 0, terms: 0 }
  const insert = db.prepare('INSERT OR IGNORE INTO trigrams (term, entryId) VALUES (?,?)')
  let terms = 0
  for (const row of rows) {
    for (const tri of trigrams(row.textNorm)) {
      terms += insert.run(tri, row.entryId).changes
    }
  }
  return { backfilled: rows.length, terms }
}

const FRAME_COLS = [
  'frameId', 'sessionId', 'seq', 'ts', 'date', 'time', 'cwd', 'scene', 'title',
  'firstSentence', 'topic', 'messageCount', 'clusterId', 'lengthBucket', 'partial',
  'hash', 'toolRefs', 'injections', 'batchId', 'createdAt',
]

const ENTRY_COLS = [
  'entryId', 'frameId', 'sessionId', 'seq', 'role', 'speaker', 'userId', 'identity', 'sourceKind',
  'text', 'textNorm', 'tags', 'topic', 'date', 'ts', 'chars', 'clusterId',
  'hasThinking', 'thinkingChars', 'thinkingTs', 'thinkingRef', 'toolRefs', 'injections',
  'mentionedUserIds', 'quotedUserIds', 'tombstone',
  'textHash', 'createdAt',
]

const placeholders = (n) => Array(n).fill('?').join(',')

/**
 * 把解析结果落进帧库。中立条目模型：parsed = { session, frames, stats }，
 * frame.entries 为中立条目（role / speaker / identity / text / thinking / toolRefs …），
 * 由各宿主翻译器产出。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{session:object, frames:object[], stats:object}} parsed
 * @param {{batchId?:string, compactionId?:string, seqRange?:string}} [meta]
 * @param {{unwrapBridge?:(text:string)=>{speaker:string, body:string}, nicknameIdResolver?:(ctx:{speaker:string, scene:string, identity:string})=>string|null}} [options]
 *   宿主可注入桥接信封剥壳；默认原样保留正文与 speaker。
 *   nicknameIdResolver：剥出昵称后给缺号 inbound 条目补号；返回空 / null 则留空，已有号不覆盖。
 */
export function ingestSession(db, parsed, meta = {}, options = {}) {
  const { session, frames, stats } = parsed
  const batchId = meta.batchId || createBatchId(session.id)
  const thinkingRef = meta.thinkingRef ?? null
  const now = Date.now()
  // 功能开关缺省全开（内核直调兼容）；运行时由适配层传入默认全关的 features。
  const f = options.features ?? ALL_FEATURES_ON
  const extraStop = new Set(options.custom?.stopSingle ?? [])
  const unwrap = f.bridgeUnwrapEnabled && typeof options.unwrapBridge === 'function'
    ? options.unwrapBridge
    : (t) => ({ speaker: '', body: t })

  const stmts = {
    batchInsert: db.prepare(
      `INSERT OR REPLACE INTO ingest_batches
        (batchId, sessionId, compactionId, seqRange, status, reason, size, lineCount, createdAt, updatedAt)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ),
    batchStatus: db.prepare(`UPDATE ingest_batches SET status=?, reason=?, updatedAt=? WHERE batchId=?`),
    frameInsert: db.prepare(
      `INSERT INTO frames (${FRAME_COLS.join(',')}) VALUES (${placeholders(FRAME_COLS.length)})
       ON CONFLICT(frameId) DO UPDATE SET
         toolRefs=excluded.toolRefs, injections=excluded.injections,
         messageCount=excluded.messageCount, firstSentence=excluded.firstSentence,
         lengthBucket=excluded.lengthBucket, partial=excluded.partial,
         ts=excluded.ts, date=excluded.date, time=excluded.time,
         scene=excluded.scene, title=excluded.title, cwd=excluded.cwd,
         batchId=excluded.batchId`,
    ),
    entryInsert: db.prepare(
      `INSERT INTO entries (${ENTRY_COLS.join(',')}) VALUES (${placeholders(ENTRY_COLS.length)})
       ON CONFLICT(entryId) DO UPDATE SET
         speaker=excluded.speaker, userId=excluded.userId, identity=excluded.identity, sourceKind=excluded.sourceKind,
         chars=excluded.chars, hasThinking=excluded.hasThinking,
         thinkingChars=excluded.thinkingChars, thinkingTs=excluded.thinkingTs, thinkingRef=excluded.thinkingRef,
         clusterId=excluded.clusterId, text=excluded.text, textNorm=excluded.textNorm,
         date=excluded.date, ts=excluded.ts, textHash=excluded.textHash,
         toolRefs=excluded.toolRefs, injections=excluded.injections,
         mentionedUserIds=excluded.mentionedUserIds, quotedUserIds=excluded.quotedUserIds`,
    ),
    termPurge: db.prepare('DELETE FROM terms WHERE entryId = ?'),
    entityPurge: db.prepare('DELETE FROM entities WHERE entryId = ?'),
    sidecarPurge: db.prepare('DELETE FROM sidecar WHERE entryId = ?'),
    trigramPurge: db.prepare('DELETE FROM trigrams WHERE entryId = ?'),
    termInsert: db.prepare(`INSERT OR IGNORE INTO terms (term, entryId, tf) VALUES (?,?,?)`),
    trigramInsert: db.prepare('INSERT OR IGNORE INTO trigrams (term, entryId) VALUES (?,?)'),
    entityInsert: db.prepare(
      `INSERT OR IGNORE INTO entities (name, normalized, kind, entryId, frameId) VALUES (?,?,?,?,?)`,
    ),
    sidecarInsert: db.prepare(
      `INSERT OR REPLACE INTO sidecar (entryId, frameId, type, verdict, refs, topic, updatedAt) VALUES (?,?,?,?,?,?,?)`,
    ),
    seqLookup: db.prepare('SELECT entryId FROM entries WHERE sessionId = ? AND seq = ?'),
    entryRow: db.prepare('SELECT tombstone FROM entries WHERE entryId = ?'),
    oldRowDelete: db.prepare('DELETE FROM entries WHERE entryId = ?'),
    tombstoneSet: db.prepare('UPDATE entries SET tombstone = 1 WHERE entryId = ?'),
  }

  /** 清条目旧派生：terms / entities / trigrams / sidecar（旧词项残留的根因点）。 */
  const purgeDerived = (entryId) => {
    stmts.termPurge.run(entryId)
    stmts.entityPurge.run(entryId)
    stmts.trigramPurge.run(entryId)
    stmts.sidecarPurge.run(entryId)
  }

  stmts.batchInsert.run(
    batchId, session.id, meta.compactionId ?? null, meta.seqRange ?? null,
    'pending', null, meta.size ?? 0, stats.lines, now, now,
  )

  let frameCount = 0
  let sourceFrames = 0
  let entryCount = 0
  let entryUpdated = 0
  let termCount = 0
  let entityCount = 0
  let skipped = 0
  let skippedEmpty = 0
  let skippedTrivial = 0
  let thinkingShell = 0

  try {
    // node:sqlite 无高阶 transaction() 封装，显式 BEGIN/COMMIT/ROLLBACK。
    db.exec('BEGIN')
    const replacements = []
    for (const frame of frames) {
        const rowEntries = []
        const normTexts = []

        for (const e of frame.entries) {
          let body = e.text
          let speaker = e.speaker
          if (e.role === 'inbound') {
            const bridged = unwrap(e.text)
            body = bridged.body
            speaker = bridged.speaker || speaker
            // 昵称反查表补号：仅缺号条目；歧义 / 查不到由 resolver 返回 null 留空；已有号不覆盖。
            if (!String(e.userId ?? '').trim() && speaker && typeof options.nicknameIdResolver === 'function') {
              const resolved = options.nicknameIdResolver({ speaker, scene: frame.scene, identity: e.identity })
              if (resolved) e.userId = resolved
            }
          }
          const textNorm = normalizeText(body)
          const hasThinking = Boolean(e.thinking?.has)
          if (!textNorm) {
            if (!hasThinking) {
              skippedEmpty++
              skipped++
              continue
            }
            // 只有思考没有正文：保留空正文壳，仅记思考元信息；不进倒排 / 实体，检索不召回，state 可查。
            thinkingShell++
          } else if (f.trivialFilterEnabled && isTrivial(textNorm)) {
            skippedTrivial++
            skipped++
            continue
          }
          // speaker 只取桥接信封切出的昵称；普通消息不按行首冒号硬切，避免把句子前缀误当人名。
          // text 列存剥壳后的原话 body（read 出口直取此列）；原始信封由 cold zstd 副本留存，库内不另存 rawText。
          rowEntries.push({ e, body, textNorm, speaker, chars: textNorm.length })
          normTexts.push(textNorm)
        }

        if (rowEntries.length === 0) {
          // 整帧条目已在上方逐条计入 skippedEmpty / skippedTrivial / skipped；此处不再按帧重复累加。
          continue
        }
        sourceFrames++

        const frameText = normTexts.join('\n')
        // 工具痕迹受 toolTraceEnabled 闸；关闭时帧级 toolRefs 落空数组，出口工具行自然无数据。
        const frameToolRefs = f.toolTraceEnabled ? JSON.stringify(frame.toolRefs ?? []) : '[]'
        const frameRes = stmts.frameInsert.run(
          frame.frameId, session.id, frame.seq, frame.ts, frame.date, frame.time,
          normalizeCwd(frame.cwd), frame.scene, frame.title, firstSentence(normTexts[0]), null,
          rowEntries.length, null, lengthBucket(frameText.length), frame.partial ? 1 : 0,
          sha1(frameText),
          frameToolRefs, JSON.stringify(frame.injections ?? []),
          batchId, now,
        )
        frameCount += frameRes.changes

        for (const { e, body, textNorm, speaker, chars } of rowEntries) {
          const withdrawn = e.tombstone === true
          // seq 级归并：同 (sessionId, seq) 旧行（含 hash 变了残留的旧行）先清旧派生；entryId 不同则删旧行。
          const oldRows = stmts.seqLookup.all(session.id, e.seq)
          for (const old of oldRows) {
            purgeDerived(old.entryId)
            if (old.entryId !== e.entryId) stmts.oldRowDelete.run(old.entryId)
          }
          const clusterId = f.clusterEnabled && textNorm ? clusterKey(session.id, e.textHash) : null
          const mentioned = JSON.stringify([...new Set((e.mentionedUserIds ?? []).map((x) => String(x ?? '').trim()).filter(Boolean))])
          const quoted = JSON.stringify([...new Set((e.quotedUserIds ?? []).map((x) => String(x ?? '').trim()).filter(Boolean))])
          // T-12 高风险复核标：不拦入库，先正常落库；风险类型进 tags.risk，出口列待审清单给主人。
          // source=外部 / 转述来源；attribution=归属歧义（入站非主人，缺号又缺昵称，定不到人）。
          const risk = []
          if (e.identity === 'external') risk.push('source')
          if (e.role === 'inbound' && e.identity !== 'owner' && !String(e.userId ?? '').trim() && !String(speaker ?? '').trim()) {
            risk.push('attribution')
          }
          const tagsJson = risk.length ? JSON.stringify({ risk }) : null
          // 区分真新增与冲突更新：ON CONFLICT DO UPDATE 的 changes 对更新也返回 1，不能直接当新增计数。
          const oldRow = stmts.entryRow.get(e.entryId)
          const existed = Boolean(oldRow)
          // 已打墓碑的条目：重采 / 离线导入直接跳过，不刷新正文、不重插派生与侧车，防被宿主流水回灌。
          if (existed && Number(oldRow.tombstone) === 1) continue
          stmts.entryInsert.run(
            e.entryId, frame.frameId, session.id, e.seq, e.role, speaker, e.userId ?? '', e.identity, e.sourceKind,
            body, textNorm, tagsJson, null, e.date, e.ts, chars, clusterId,
            e.thinking.has ? 1 : 0, e.thinking.chars, e.thinking.ts || null, thinkingRef,
            '[]', '[]', mentioned, quoted,
            withdrawn ? 1 : 0, e.textHash, now,
          )
          existed ? entryUpdated++ : entryCount++
          if (!withdrawn) {
            // 条目正文被编辑重入时，先清旧词项 / 实体 / 侧车再按当前 textNorm 重插，避免新旧两套词残留。
            purgeDerived(e.entryId)
            for (const { term, tf } of termFrequencies(textNorm, extraStop)) {
              const termRes = stmts.termInsert.run(term, e.entryId, tf)
              termCount += termRes.changes
            }
            // 三元组入库预存：与查询现算同一份 textNorm，查时读现成集合，不再每条候选翻正文。
            for (const tri of trigrams(textNorm)) {
              stmts.trigramInsert.run(tri, e.entryId)
            }
            if (f.entitiesEnabled) {
              for (const ent of extractEntities(textNorm, speaker)) {
                const entRes = stmts.entityInsert.run(
                  ent.name, ent.normalized, ent.kind, e.entryId, frame.frameId,
                )
                entityCount += entRes.changes
              }
            }
          }
          // B3 侧车：判断状态独立成行；首版 verdict=active 占位。refs 留给判断引用链（改口 / 矛盾指向），
          // 未接本体判断前保持 null；工具凭据已在 frames.toolRefs，不在侧车重复存。
          stmts.sidecarInsert.run(
            e.entryId, frame.frameId, 'entry', 'active',
            null, null, now,
          )
          if (Array.isArray(e.replacedSeqs) && e.replacedSeqs.length) {
            replacements.push({ selfSeq: e.seq, entryId: e.entryId, seqs: e.replacedSeqs })
          }
        }
      }

    // X6-3 replace 区间：新稿覆盖的旧 seq，在本库命中的旧条目清旧派生并打墓碑；
    // 区间内本批 / 更早批次找不到旧条目的 seq 直接跳过，不误删其他会话或无关行。
    for (const rep of replacements) {
      const seqs = [...new Set(
        rep.seqs.filter((s) => Number.isInteger(s) && s !== rep.selfSeq),
      )]
      for (let i = 0; i < seqs.length; i += 200) {
        const chunk = seqs.slice(i, i + 200)
        const rows = db
          .prepare(`SELECT entryId FROM entries WHERE sessionId = ? AND seq IN (${placeholders(chunk.length)})`)
          .all(session.id, ...chunk)
        for (const row of rows) {
          if (row.entryId === rep.entryId) continue
          purgeDerived(row.entryId)
          stmts.tombstoneSet.run(row.entryId)
        }
      }
    }

    if (sourceFrames === 0) throw new Error('批次无有效条目，判半成品作废')
    db.exec('COMMIT')
    stmts.batchStatus.run('committed', null, now, batchId)
    // X4：committed 后回写库统计 meta；回写失败不阻断 committed 结果，检索侧 meta 失效会回退聚合。
    try {
      refreshLibraryMeta(db)
    } catch {
      /* meta 回写失败不阻断检索 */
    }
    return {
      batchId, sessionId: session.id, frames: frameCount, entries: entryCount,
      updated: entryUpdated,
      // size 为源会话文件字节（增量指纹口径），不是库内写入字节；缺省回 0。
      size: meta.size ?? 0,
      terms: termCount, entities: entityCount, skipped, skippedEmpty, skippedTrivial,
      thinkingShell,
    }
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* 回滚失败不掩盖原始错误 */
    }
    try {
      stmts.batchStatus.run('failed', String(error?.message ?? error).slice(0, 200), now, batchId)
    } catch {
      /* 状态落不上不掩盖原始错误 */
    }
    throw error
  }
}
