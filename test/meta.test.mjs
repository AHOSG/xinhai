/**
 * meta.test.mjs —— X4 库统计缓存：meta 命中不跑全表聚合，失效回退聚合，committed 后回写口径正确。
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
import { readLibraryMeta, aggregateLibraryStats } from '../lib/core/meta.js'
import { ALL_FEATURES_ON } from '../lib/core/config.js'

let tmp
before(() => { tmp = mkdtempSync(join(tmpdir(), 'xinhai-meta-')) })
after(() => { rmSync(tmp, { recursive: true, force: true }) })

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

function buildSession(id, userText, assistantText) {
  const text = [
    line({ type: 'session', id, createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } }),
    line({ type: 'assistant/message', seq: 4, time: TS + 2000, data: { turn: 1, message: { content: [{ type: 'text', text: assistantText }] } } }),
  ].join('\n')
  return parseSession(text, { id })
}

/** 包一层 prepare，统计全表聚合语句（COUNT(*) / AVG(chars)）被调了几次。 */
function probeAggregation(db) {
  const calls = { count: 0 }
  const orig = db.prepare.bind(db)
  db.prepare = (sql) => {
    if (/COUNT\(\*\) c FROM entries|AVG\(chars\)/.test(sql)) calls.count++
    return orig(sql)
  }
  return calls
}

test('committed 后 meta 回写：N / avgLen 与全表聚合口径一致', () => {
  const { db, close } = openDb(join(tmp, 'write.db'))
  try {
    ingestSession(db, buildSession('meta-a', '星图环带分内外两层结构', '内环冷色外环暖色分层。'))
    ingestSession(db, buildSession('meta-b', '午饭吃了米饭和青菜', '米饭配清淡青菜。'))

    const meta = readLibraryMeta(db)
    assert.ok(meta, 'committed 后 meta 应已回写')
    const agg = aggregateLibraryStats(db)
    assert.equal(meta.N, agg.N)
    assert.equal(meta.avgLen, agg.avgLen)

    const directN = Number(db.prepare("SELECT COUNT(*) c FROM entries WHERE textNorm != ''").get().c)
    assert.equal(meta.N, Math.max(1, directN))
  } finally {
    close()
  }
})

test('meta 命中：检索不再跑全表 COUNT / AVG 聚合', () => {
  const { db, close } = openDb(join(tmp, 'hit.db'))
  try {
    ingestSession(db, buildSession('hit-a', '星图环带结构怎么分', '环带分内外两层。'))
    ingestSession(db, buildSession('hit-b', '今天午饭吃什么', '米饭配青菜。'))

    const calls = probeAggregation(db)
    const res = search(db, '环带', { features: ALL_FEATURES_ON })
    assert.ok(res.hits.length >= 1)
    assert.equal(calls.count, 0, 'meta 命中时不应再跑全表聚合')
  } finally {
    close()
  }
})

test('meta 失效（数值非数）：回退全表聚合，检索不抛错', () => {
  const { db, close } = openDb(join(tmp, 'bad.db'))
  try {
    ingestSession(db, buildSession('bad-a', '量子灯塔坐标记一下', '记下灯塔坐标。'))
    db.prepare("UPDATE meta SET value='abc' WHERE key='entry_count'").run()

    assert.equal(readLibraryMeta(db), null, '非有限正数应判 meta 失效')
    const calls = probeAggregation(db)
    const res = search(db, '灯塔', { features: ALL_FEATURES_ON })
    assert.ok(res.ok ?? true)
    assert.equal(calls.count, 2, '失效后应回退跑 COUNT 与 AVG 聚合')

    const agg = aggregateLibraryStats(db)
    assert.ok(agg.N >= 1)
  } finally {
    close()
  }
})

test('meta 表缺失：回退聚合，检索照常', () => {
  const { db, close } = openDb(join(tmp, 'drop.db'))
  try {
    ingestSession(db, buildSession('drop-a', '剑来这本小说重读', '记下剑来的事。'))
    db.exec('DROP TABLE meta')
    assert.equal(readLibraryMeta(db), null)
    const calls = probeAggregation(db)
    const res = search(db, '剑来', { features: ALL_FEATURES_ON })
    assert.ok(res.hits.length >= 1)
    assert.ok(calls.count >= 1)
  } finally {
    close()
  }
})
