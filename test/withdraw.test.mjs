/**
 * withdraw.test.mjs —— X6-1 撤回墓碑识别位：识别口命中写碑，读时 list/find/read 滤掉；无标记行为不变。
 * 当前 v4 流水不带撤回信号，分支默认空转；夹具显式构造标记只钉识别与过滤口径。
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
before(() => { tmp = mkdtempSync(join(tmpdir(), 'xinhai-withdraw-')) })
after(() => { rmSync(tmp, { recursive: true, force: true }) })

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

function buildSession(marker) {
  const text = [
    line({ type: 'session', id: 'session-wd', createdAt: TS, cwd: 'C:/x', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message', seq: 2, time: TS + 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '星图环带分内外两层结构' }] },
    }),
    line({
      type: 'user/message', seq: 3, time: TS + 2000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '这一段后来被撤回应当藏起来' }], ...marker },
    }),
  ].join('\n')
  return parseSession(text, { id: 'session-wd' })
}

test('撤回标记命中：条目写 tombstone=1，不进倒排，检索滤掉', () => {
  const { db, close } = openDb(join(tmp, 'flag.db'))
  try {
    const parsed = buildSession({ recalled: true })
    const withdrawn = parsed.frames.flatMap((f) => f.entries).find((e) => e.seq === 3)
    assert.equal(withdrawn.tombstone, true, '解析层应识别撤回标记')

    ingestSession(db, parsed)

    const row = db.prepare('SELECT tombstone, textNorm FROM entries WHERE seq = ?').get(3)
    assert.equal(row.tombstone, 1, 'writer 应把墓碑真正落库')
    const terms = db.prepare('SELECT COUNT(*) c FROM terms WHERE entryId = ?').get('session-wd:3')
    assert.equal(terms.c, 0, '墓碑条目不进倒排词项')

    const hit = search(db, '撤回应当藏起来', { features: ALL_FEATURES_ON })
    assert.equal(hit.hits.length, 0, '墓碑条目不应被 find 召回')

    const visible = search(db, '环带', { features: ALL_FEATURES_ON })
    assert.ok(visible.hits.length >= 1, '无标记条目照常召回')
  } finally {
    close()
  }
})

test('其余候选字段（deleted/withdrawn/removed/revoked）同样识别', () => {
  for (const field of ['deleted', 'withdrawn', 'removed', 'revoked']) {
    const { db, close } = openDb(join(tmp, `${field}.db`))
    try {
      ingestSession(db, buildSession({ [field]: true }))
      const row = db.prepare('SELECT tombstone FROM entries WHERE seq = ?').get(3)
      assert.equal(row.tombstone, 1, `${field} 应打碑`)
    } finally {
      close()
    }
  }
})

test('无标记：行为不变，全部 tombstone=0，正常入库', () => {
  const { db, close } = openDb(join(tmp, 'plain.db'))
  try {
    ingestSession(db, buildSession({}))
    const rows = db.prepare('SELECT tombstone FROM entries ORDER BY seq').all()
    assert.ok(rows.length >= 2)
    for (const r of rows) assert.equal(r.tombstone, 0)
    const res = search(db, '撤回应当藏起来', { features: ALL_FEATURES_ON })
    assert.ok(res.hits.length >= 1, '无标记时旧稿照常可检索')
  } finally {
    close()
  }
})
