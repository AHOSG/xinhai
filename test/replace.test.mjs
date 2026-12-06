/**
 * replace.test.mjs —— X6-3 replace 旧稿残留清理：
 * 同 seq 改稿按 seq 归并、旧词项 / 实体 / 侧车清掉；区间内旧条目打墓碑清派生；
 * append 行为不变；区间内找不到旧条目的 seq 跳过，不误删其他行。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../lib/core/db.js'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { ingestSession } from '../lib/core/store/writer.js'
import { search } from '../lib/core/recall/search.js'
import { ALL_FEATURES_ON } from '../lib/core/config.js'

let tmp
before(() => { tmp = mkdtempSync(join(tmpdir(), 'xinhai-replace-')) })
after(() => { rmSync(tmp, { recursive: true, force: true }) })

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

const userMsg = (seq, text, extra = {}) => line({
  type: 'user/message', seq, time: TS + seq * 1000,
  data: { source: { kind: 'user' }, content: [{ type: 'text', text }], ...extra },
})
const assistantMsg = (seq, text) => line({
  type: 'assistant/message', seq, time: TS + seq * 1000,
  data: { turn: 1, message: { content: [{ type: 'text', text }] } },
})

function oldBatch() {
  const text = [
    line({ type: 'session', id: 'session-rp', createdAt: TS, cwd: 'C:/x', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    userMsg(9, '旧稿环带结构记下来'),
    assistantMsg(14, '旧稿灯塔坐标已经记下'),
    userMsg(20, '区间外隔壁一条独立正文'),
    userMsg(500, '大区间外另一条独立正文'),
  ].join('\n')
  return parseSession(text, { id: 'session-rp' })
}

function checkpointBatch(startSeq, endSeq, checkpointText) {
  const text = [
    line({ type: 'session', id: 'session-rp', createdAt: TS, cwd: 'C:/x', data: {} }),
    line({ type: 'turn/start', seq: 537, time: TS + 537000, data: { turn: 2 } }),
    line({
      type: 'user/message', seq: 538, time: TS + 538000,
      surfaceOp: { op: 'replace', startSeq, endSeq },
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: checkpointText }] },
    }),
  ].join('\n')
  return parseSession(text, { id: 'session-rp' })
}

test('跨 seq 区间替换：旧条目打墓碑清派生，区间外不动', () => {
  const { db, close } = openDb(join(tmp, 'range.db'))
  try {
    ingestSession(db, oldBatch())
    const parsed = checkpointBatch(9, 14, '检查点摘要合并旧稿一段对话')

    const checkpoint = parsed.frames.flatMap((f) => f.entries).find((e) => e.seq === 538)
    assert.deepEqual(checkpoint.replacedSeqs, [9, 10, 11, 12, 13, 14], '区间按闭端点展开被替换 seq 集合')

    ingestSession(db, parsed)

    const old9 = db.prepare('SELECT tombstone FROM entries WHERE seq = ?').get(9)
    const old14 = db.prepare('SELECT tombstone FROM entries WHERE seq = ?').get(14)
    const outside = db.prepare('SELECT tombstone FROM entries WHERE seq = ?').get(20)
    const fresh = db.prepare('SELECT tombstone FROM entries WHERE seq = ?').get(538)
    assert.equal(old9.tombstone, 1)
    assert.equal(old14.tombstone, 1)
    assert.equal(outside.tombstone, 0, '区间外条目不被波及')
    assert.equal(fresh.tombstone, 0)

    const terms9 = db.prepare('SELECT COUNT(*) c FROM terms WHERE entryId = ?').get('session-rp:9')
    const terms14 = db.prepare('SELECT COUNT(*) c FROM terms WHERE entryId = ?').get('session-rp:14')
    assert.equal(terms9.c, 0, '旧条目词项已清')
    assert.equal(terms14.c, 0)

    const stale = search(db, '灯塔坐标', { features: ALL_FEATURES_ON })
    assert.equal(stale.hits.length, 0, '旧稿正文不再被召回')
    const kept = search(db, '隔壁', { features: ALL_FEATURES_ON })
    assert.ok(kept.hits.length >= 1, '区间外独立条目照常召回')
  } finally {
    close()
  }
})

test('同 seq 改稿：按 seq 归并到一行，旧正文与旧词项不残留', () => {
  const { db, close } = openDb(join(tmp, 'rewrite.db'))
  try {
    const first = [
      line({ type: 'session', id: 'session-rw', createdAt: TS, cwd: 'C:/x', data: {} }),
      line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
      userMsg(2, '旧版环带文字原文措辞'),
    ].join('\n')
    ingestSession(db, parseSession(first, { id: 'session-rw' }))

    const second = [
      line({ type: 'session', id: 'session-rw', createdAt: TS, cwd: 'C:/x', data: {} }),
      line({ type: 'turn/start', seq: 2, time: TS + 2000, data: { turn: 2 } }),
      userMsg(2, '新版环带改稿另一段文字'),
    ].join('\n')
    ingestSession(db, parseSession(second, { id: 'session-rw' }))

    const rows = db.prepare('SELECT textNorm FROM entries WHERE seq = ?').all(2)
    assert.equal(rows.length, 1, '同 seq 只保留一行，不另插新行')
    assert.equal(rows[0].textNorm, '新版环带改稿另一段文字')

    const old = search(db, '旧版措辞', { features: ALL_FEATURES_ON })
    assert.equal(old.hits.length, 0, '旧版正文残留词项不应召回')
    const fresh = search(db, '改稿', { features: ALL_FEATURES_ON })
    assert.ok(fresh.hits.length >= 1, '新版正文正常召回')
  } finally {
    close()
  }
})

test('区间内 seq 本库找不到：跳过不误删，append 正常入库', () => {
  const { db, close } = openDb(join(tmp, 'missing.db'))
  try {
    ingestSession(db, oldBatch())
    // 区间 9..405：只有 9 在库，14、405 等在更早批次 / 不在本批；按幂等口径跳过。
    ingestSession(db, checkpointBatch(9, 405, '大区间检查点摘要'))

    const rows = db.prepare('SELECT seq, tombstone FROM entries ORDER BY seq').all()
    const bySeq = Object.fromEntries(rows.map((r) => [r.seq, r.tombstone]))
    assert.equal(bySeq[9], 1, '在库旧条目打碑')
    assert.equal(bySeq[20], 1, '区间内条目一并打碑')
    assert.equal(bySeq[500], 0, '区间外无关行不动')
    assert.equal(bySeq[538], 0)
    // 未产生幽灵条目：找不到的 seq 不补行。
    assert.equal(db.prepare('SELECT COUNT(*) c FROM entries WHERE seq IN (100, 405)').get().c, 0)
  } finally {
    close()
  }
})
