/**
 * journal 单测：复现回声计数 / 窗口内 boost、查询日志落库（B1 / O-10）。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../lib/core/db.js'
import { recordRecall, recallCount, recallBoost } from '../lib/core/recall/recall.js'
import { logQuery } from '../lib/core/recall/log.js'

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-journal-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const recallOpts = { tauDays: 14, windowTau: 3 }

test('复现回声：窗口内多次记录累加计数，boost 封顶 1', () => {
  const { db, close } = openDb(join(tmp, 'j1.db'))
  try {
    const now = Date.now()
    recordRecall(db, 'entry', 'e1', now)
    recordRecall(db, 'entry', 'e1', now) // 同毫秒幂等去重
    recordRecall(db, 'entry', 'e1', now - 1000)
    recordRecall(db, 'entry', 'e2', now)

    assert.equal(recallCount(db, 'entry', 'e1', now - 42 * 86400000), 2)
    assert.equal(recallCount(db, 'entry', 'e2', now - 42 * 86400000), 1)

    const b1 = recallBoost(db, 'entry', 'e1', recallOpts, now)
    assert.equal(b1, Math.min(1, 2 / 3))

    // 补到封顶次数
    for (let i = 0; i < 4; i++) recordRecall(db, 'entry', 'e1', now - 2000 - i * 1000)
    assert.equal(recallBoost(db, 'entry', 'e1', recallOpts, now), 1)
  } finally {
    close()
  }
})

test('窗口外复现不计入：早于 3τ 的记录被裁剪', () => {
  const { db, close } = openDb(join(tmp, 'j2.db'))
  try {
    const now = Date.now()
    recordRecall(db, 'entry', 'e1', now - 43 * 86400000)
    assert.equal(recallCount(db, 'entry', 'e1', now - 42 * 86400000), 0)
    assert.equal(recallBoost(db, 'entry', 'e1', recallOpts, now), 0)
  } finally {
    close()
  }
})

test('查询日志：动作 / 查询 / 命中数 / 延迟落 query_log', () => {
  const { db, close } = openDb(join(tmp, 'j3.db'))
  try {
    logQuery(db, { query: '星图环带', action: 'find', hitCount: 3, latencyMs: 12 })
    logQuery(db, { query: '', action: 'list', hitCount: 0, latencyMs: 4, note: '空目录' })

    const rows = db.prepare('SELECT action, query, hitCount, latencyMs, note FROM query_log ORDER BY id').all()
    assert.equal(rows.length, 2)
    assert.equal(rows[0].action, 'find')
    assert.equal(rows[0].hitCount, 3)
    assert.equal(rows[0].latencyMs, 12)
    assert.equal(rows[1].note, '空目录')
  } finally {
    close()
  }
})
