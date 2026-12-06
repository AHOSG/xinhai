/**
 * regression.test.mjs —— 回归考卷（T8 占位基准）。
 *
 * 固定语料 + 固定查询集，断言检索基本性质不退化。阈值 / 权重待真机标定，
 * 这里只锁「该命中的命中、不该命中的不凑数、过滤维生效」这类硬性质。
 * 后续新增机制先跑本卷，再谈调参。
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

let tmp
let db
const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-regress-'))
  const opened = openDb(join(tmp, 'reg.db'))
  db = opened.db
  seed()
})
after(() => {
  db?.close?.()
  rmSync(tmp, { recursive: true, force: true })
})

function seedOne(id, userText, assistantText) {
  const text = [
    line({ type: 'session', id, createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message', seq: 2, time: TS + 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] },
    }),
    line({
      type: 'assistant/message', seq: 4, time: TS + 2000,
      data: { turn: 1, message: { content: [{ type: 'text', text: assistantText }] } },
    }),
  ].join('\n')
  ingestSession(db, parseSession(text, { id }))
}

function seed() {
  seedOne('s-ring', '帮我看下星图的环带结构', '好的，环带分内外两层。')
  seedOne('s-meal', '今天中午吃饭了吗', '吃了米饭和青菜。')
  seedOne('s-weather', '明天天气怎么样', '明天多云转晴。')
}

const idsOf = (res) => res.hits.map((h) => h.entryId)

test('考卷 1：实词查询命中目标条目', () => {
  const res = search(db, '环带')
  assert.ok(res.hits.length > 0)
  assert.ok(idsOf(res).some((id) => id.startsWith('s-ring')))
})

test('考卷 2：同义扩展命中改述条目', () => {
  const res = search(db, '午饭')
  assert.ok(res.hits.length > 0)
  assert.ok(idsOf(res).some((id) => id.startsWith('s-meal')))
})

test('考卷 3：纯代词查询不出候选', () => {
  const res = search(db, '你我他')
  assert.equal(res.hits.length, 0)
})

test('考卷 4：无关查询不硬凑候选', () => {
  const res = search(db, '量子拓扑叠层反应堆')
  assert.equal(res.hits.length, 0)
})

test('考卷 5：结果按分数降序', () => {
  const res = search(db, '星图 环带 天气')
  const scores = res.hits.map((h) => h.score)
  for (let i = 1; i < scores.length; i++) assert.ok(scores[i - 1] >= scores[i])
})

test('考卷 6：session 过滤维生效', () => {
  const res = search(db, '天气', { session: 's-weather' })
  assert.ok(res.hits.length > 0)
  assert.ok(idsOf(res).every((id) => id.startsWith('s-weather')))
})
