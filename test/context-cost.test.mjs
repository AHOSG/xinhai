/**
 * context-cost.test.mjs —— 上下文成本度量（Y10）。
 *
 * 守住工具面与单次返回的体积：工具 schema（名 + 说明 + 参数表）字符数、
 * list / find / read / state 样例返回字符数，各设起步上限，超了失败。
 * 上限按当前实测值留余量标定；以后加功能撑大时这里会先红，逼着回头瘦身。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/fish/index.js'
import { openDb } from '../lib/core/db.js'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { ingestSession } from '../lib/core/store/writer.js'
import { runAction } from '../lib/core/recall/actions.js'
import { BudgetTracker } from '../lib/core/recall/budget.js'
import { DEFAULTS, ALL_FEATURES_ON } from '../lib/core/config.js'

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-cost-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

function buildSession(id, userText, assistantText, cwd = 'C:/x') {
  const lines = [
    line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } }),
    line({ type: 'assistant/message', seq: 4, time: TS + 2000, data: { turn: 1, message: { content: [{ type: 'text', text: assistantText }] } } }),
  ]
  return parseSession(lines.join('\n'), { id })
}

function mockCtx() {
  const registered = []
  return {
    ctx: { logger: { warn() {}, info() {}, error() {} }, tools: { register(def) { registered.push(def) } } },
    registered,
  }
}

function seed(db) {
  ingestSession(db, buildSession('session-a', '星图环带分内外两层怎么区分', '内环偏冷色，外环偏暖色，中间有尘埃带。'))
  ingestSession(db, buildSession('session-b', '午饭吃了米饭和青菜', '米饭配青菜，清淡为主。'))
  ingestSession(db, buildSession('session-c', '鲸鱼深潜能到多少米', '抹香鲸可下潜到千米级，靠憋气和肌红蛋白储氧。'))
}

// 起步上限（字符）；按当前实测留余量标定，见测试内日志。
const LIMITS = {
  schema: 1800,
  list: 800,
  find: 600,
  read: 1200,
  state: 600,
  gc: 1200,
  diag: 1500,
}

test('工具 schema 字符数在上限内', () => {
  const { ctx, registered } = mockCtx()
  const app = apply(ctx, { dataDir: join(tmp, 'cost-schema'), features: ALL_FEATURES_ON })
  try {
    const def = registered.find((d) => d.name === 'her_xinhai')
    assert.ok(def, '应注册 her_xinhai')
    const schemaLen = JSON.stringify({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
    }).length
    console.log(`[cost] schema=${schemaLen} 上限=${LIMITS.schema}`)
    assert.ok(schemaLen <= LIMITS.schema, `工具 schema ${schemaLen} 超上限 ${LIMITS.schema}`)
  } finally {
    app.close()
  }
})

test('动作样例返回字符数在上限内', () => {
  const dbPath = join(tmp, 'cost.db')
  const cold = join(tmp, 'cost-cold')
  const { db, close } = openDb(dbPath)
  try {
    seed(db)
    mkdirSync(join(cold, 'session-a'), { recursive: true })
    writeFileSync(join(cold, 'session-a', 'session.v4.jsonl.zstd'), Buffer.alloc(8 * 1024, 'x'))
    mkdirSync(join(cold, 'session-b'), { recursive: true })
    writeFileSync(join(cold, 'session-b', 'session.v4.jsonl.zstd'), Buffer.alloc(8 * 1024, 'x'))
    const budget = () => new BudgetTracker(DEFAULTS.budget)
    const paths = { fishRoot: tmp, dshHome: tmp, root: tmp, db: dbPath, cold, logs: join(tmp, 'logs') }
    const samples = {}

    samples.list = runAction(db, 'list', { cwd: 'C:/x' }, budget()).text
    samples.find = runAction(db, 'find', { query: '环带', cwd: 'C:/x' }, budget()).text
    const hit = runAction(db, 'find', { query: '鲸鱼', cwd: 'C:/x' }, budget())
    const entry = hit.hits?.[0]?.entryId ?? ''
    samples.read = runAction(db, 'read', { entry, cwd: 'C:/x', around: 1 }, budget()).text
    samples.state = runAction(db, 'state', { cwd: 'C:/x' }, budget()).text
    samples.gc = runAction(db, 'gc', {}, budget(), { paths, features: ALL_FEATURES_ON }).text
    samples.diag = runAction(db, 'diag', {}, budget(), { paths, features: ALL_FEATURES_ON }).text

    for (const action of ['list', 'find', 'read', 'state', 'gc', 'diag']) {
      const len = (samples[action] || '').length
      console.log(`[cost] ${action}=${len} 上限=${LIMITS[action]}`)
      assert.ok(len <= LIMITS[action], `${action} 返回 ${len} 字超上限 ${LIMITS[action]}`)
    }
  } finally {
    close()
  }
})
