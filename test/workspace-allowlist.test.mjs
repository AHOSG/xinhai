/**
 * workspace-allowlist.test.mjs —— T-39 检索可见目录白名单回归。
 *
 * 口径：检索白名单与采集 collect.scope 分开；前缀匹配（树下都算）；空数组只看当前目录；
 * 外人侧不享受名单；旧 allWorkspaces 布尔兼容。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../lib/core/db.js'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { ingestSession } from '../lib/core/store/writer.js'
import { runAction } from '../lib/core/recall/actions.js'
import { BudgetTracker } from '../lib/core/recall/budget.js'
import { DEFAULTS, resolveConfig } from '../lib/core/config.js'
import { buildCwdClause, normalizeCwdPrefixes } from '../lib/core/ingest/normalize.js'

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-ws-allow-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

function buildSession(id, userText, cwd) {
  const text = [
    line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message', seq: 2, time: TS + 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] },
    }),
    line({
      type: 'assistant/message', seq: 4, time: TS + 2000,
      data: { turn: 1, message: { content: [{ type: 'text', text: '记下了。' }] } },
    }),
  ].join('\n')
  return parseSession(text, { id })
}

function seed(db) {
  ingestSession(db, buildSession('s-room', '环带结构怎么分层', 'C:/fish/home/room'))
  ingestSession(db, buildSession('s-sub', '陨石坑的形成年代', 'C:/fish/home/sub'))
  ingestSession(db, buildSession('s-sib', '深海鲸鱼洄游路线', 'C:/fish-other/x'))
}

function findSessions(db, args) {
  const budget = new BudgetTracker(DEFAULTS.budget)
  const res = runAction(db, 'find', args, budget)
  return (res.hits ?? []).map((h) => h.sessionId)
}

test('配置解析：白名单逐项规整、去空去重，与采集 scope 分开', () => {
  const cfg = resolveConfig({ xinhai: { workspace: { allowlist: ['C:/fish/home/', ' C:/fish/home ', ''] } } })
  assert.deepEqual(cfg.workspace.allowlist, ['c:/fish/home'])
  assert.deepEqual(cfg.collect.scope, [])
})

test('buildCwdClause：当前目录等值 + 前缀树下 LIKE，平级目录不误纳', () => {
  const { clause, params } = buildCwdClause('C:/fish/home/room', ['C:/fish/home'])
  assert.ok(clause.includes('f.cwd = ?'))
  assert.ok(clause.includes('f.cwd LIKE ?'))
  assert.ok(params.includes('c:/fish/home/room'))
  assert.ok(params.includes('c:/fish/home/%'))
  // 空作用域返回空 clause（离线 / 降级不限目录）
  assert.deepEqual(buildCwdClause('', []), { clause: '', params: [] })
  assert.deepEqual(normalizeCwdPrefixes(['', '  ']), [])
})

test('检索贯通：前缀树下可见，平级 fish-other 排除，当前目录始终可见', () => {
  const { db, close } = openDb(join(tmp, 'a1.db'))
  try {
    seed(db)
    const allow = ['C:/fish/home']
    // 当前目录条目可见
    assert.ok(findSessions(db, { query: '环带', cwd: 'C:/fish/home/room', __workspaceAllowlist: allow }).includes('s-room'))
    // 前缀树下子目录可见
    assert.ok(findSessions(db, { query: '陨石坑', cwd: 'C:/fish/home/room', __workspaceAllowlist: allow }).includes('s-sub'))
    // 平级 fish-other 不在前缀内，排除
    assert.deepEqual(findSessions(db, { query: '鲸鱼', cwd: 'C:/fish/home/room', __workspaceAllowlist: allow }), [])
  } finally {
    close()
  }
})

test('空白名单：只看当前目录，子目录也不放宽', () => {
  const { db, close } = openDb(join(tmp, 'a2.db'))
  try {
    seed(db)
    assert.ok(findSessions(db, { query: '环带', cwd: 'C:/fish/home/room' }).includes('s-room'))
    assert.deepEqual(findSessions(db, { query: '陨石坑', cwd: 'C:/fish/home/room' }), [])
  } finally {
    close()
  }
})

test('旧布尔 allWorkspaces=true：放开全库，不受名单收窄', () => {
  const { db, close } = openDb(join(tmp, 'a3.db'))
  try {
    seed(db)
    const hits = findSessions(db, { query: '鲸鱼', allWorkspaces: true })
    assert.ok(hits.includes('s-sib'))
  } finally {
    close()
  }
})
