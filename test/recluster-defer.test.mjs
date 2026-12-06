/**
 * recluster-defer.test.mjs —— N3：存量归簇回填从开库同步改为延迟异步触发。
 * 开库不挡首查；定时器随 dispose 一起收，不留游离后台活动。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../lib/core/db.js'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { ingestSession } from '../lib/core/store/writer.js'
import { apply } from '../lib/fish/index.js'
import { DEFAULTS } from '../lib/core/config.js'

let tmp
before(() => { tmp = mkdtempSync(join(tmpdir(), 'xinhai-recluster-')) })
after(() => { rmSync(tmp, { recursive: true, force: true }) })

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function buildSession(id, userText, assistantText) {
  const text = [
    line({ type: 'session', id, createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } }),
    line({ type: 'assistant/message', seq: 4, time: TS + 2000, data: { turn: 1, message: { content: [{ type: 'text', text: assistantText }] } } }),
  ].join('\n')
  return parseSession(text, { id })
}

function mockCtx() {
  return {
    logger: { warn() {}, info() {}, error() {} },
    tools: { register() {} },
  }
}

/** 以 clusterEnabled 关闭入库，条目落 textHash 但簇键留 NULL，模拟待回填存量。 */
function seedNullCluster(db) {
  ingestSession(
    db,
    buildSession('defer-a', '星图环带结构怎么分层', '内环冷色外环暖色。'),
    {},
    { features: { ...DEFAULTS.features, clusterEnabled: false } },
  )
}

const nullCount = (db) => Number(
  db.prepare('SELECT COUNT(*) c FROM entries WHERE clusterId IS NULL AND textHash IS NOT NULL').get().c,
)

test('开库不同步回填：apply 返回时 NULL 行仍在；延迟定时器跑完才补键', async () => {
  const opened = openDb(join(tmp, 'defer-live.db'))
  seedNullCluster(opened.db)
  const store = { db: opened.db, close: opened.close }

  const app = apply(mockCtx(), {
    openStore: () => store,
    reclusterDelayMs: 30,
    features: { recallEnabled: true },
  })

  assert.ok(nullCount(opened.db) > 0, '开库不应同步跑 recluster 回填')
  await wait(120)
  assert.equal(nullCount(opened.db), 0, '定时器跑完应补完簇键')
  app.close()
})

test('停用后定时器被清：dispose 前不跑，之后 NULL 行保持、无游离回填', async () => {
  const opened = openDb(join(tmp, 'defer-dead.db'))
  seedNullCluster(opened.db)
  // 测试用 store.close 不落库句柄，便于停用后仍能查库验证回填未发生。
  const store = { db: opened.db, close() {} }

  const app = apply(mockCtx(), {
    openStore: () => store,
    reclusterDelayMs: 30,
    features: { recallEnabled: true },
  })
  app.close() // 立即停用，清掉待触发定时器

  await wait(120)
  assert.ok(nullCount(opened.db) > 0, '停用后不应再有游离回填活动')
  opened.close()
})
