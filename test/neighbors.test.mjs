/**
 * neighbors 单测：近邻回声——别名同组互通、实体名双向包含；无相近时回空。
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../lib/core/db.js'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { ingestSession } from '../lib/core/store/writer.js'
import { findNeighbors, neighborLine } from '../lib/core/recall/neighbors.js'

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-neighbors-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

function seedOne(id, userText) {
  const text = [
    line({ type: 'session', id, createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } }),
  ].join('\n')
  return parseSession(text, { id })
}

test('别名同组：查询简称近邻到标准名并带回条目数', () => {
  const { db, close } = openDb(join(tmp, 'n1.db'))
  try {
    ingestSession(db, seedOne('near-1', '@沐点 画了一张星图'))
    const near = findNeighbors(db, '点点', { custom: { aliases: [['沐点', '点点', '沐点点']] } })
    assert.ok(near.some((n) => n.name === '沐点' && n.count === 1), '别名组把「点点」近邻到「沐点」，1 条')
  } finally {
    close()
  }
})

test('无别名且互不包含：回空，不硬凑近邻', () => {
  const { db, close } = openDb(join(tmp, 'n2.db'))
  try {
    ingestSession(db, seedOne('near-2', '@沐点 画了一张星图'))
    const near = findNeighbors(db, '点点', {})
    assert.equal(near.length, 0, '「沐点」与「点点」互不包含，也无别名，不作近邻')
  } finally {
    close()
  }
})

test('实体名包含查询词：双向包含命中近邻', () => {
  const { db, close } = openDb(join(tmp, 'n3.db'))
  try {
    ingestSession(db, seedOne('near-3', '@深海沐点 今天过来了'))
    const near = findNeighbors(db, '沐点', {})
    assert.ok(near.some((n) => n.name.includes('沐点')), '长昵称包含查询词时近邻命中')
  } finally {
    close()
  }
})

test('neighborLine 拼出口文案：最接近「沐点」1 条', () => {
  const { db, close } = openDb(join(tmp, 'n4.db'))
  try {
    ingestSession(db, seedOne('near-4', '@沐点 画了一张星图'))
    const text = neighborLine(db, '点点', { custom: { aliases: [['沐点', '点点']] } })
    assert.match(text, /最接近「沐点」1 条/)
  } finally {
    close()
  }
})
