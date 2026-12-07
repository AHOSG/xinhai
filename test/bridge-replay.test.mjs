/**
 * bridge-replay.test.mjs —— P3-19 真机桥形态回放夹具。
 *
 * 现行桥产出：`session-<hex>` 随机后缀 id、agentPreset=`standard`、事件正文走桥接信封；
 * 旧测试的 `qqb-g-` 前缀 + `desktop` 形态抓不到这条链路。这里用匿名化事件骨架（不写真人名 /
 * 群号 / 本机路径）回放真机形态，落库后断言 scene / identity 定稿，并经真实受众门验可见性。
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
import { DEFAULTS } from '../lib/core/config.js'
import { buildAudience } from '../lib/core/recall/audience.js'

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

/**
 * 真机桥形态骨架：session-hex id、standard 预设、标题由 session/title 晚到。
 * @param {string} id 会话 id（随机 hex 后缀，无 qqb- 前缀）
 * @param {{title?:string, channelMap?:Map<string,string>, sourceScene?:string, envelope?:string}} [opts]
 */
function bridgeParsed(id, { title = '', channelMap, sourceScene, envelope } = {}) {
  const lines = [
    line({ type: 'session', id, createdAt: TS, cwd: 'C:/fish/home', agentPreset: 'standard', data: {} }),
    line({ type: 'session/title', seq: 1, time: TS, data: { title } }),
    line({ type: 'turn/start', seq: 2, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message', seq: 3, time: TS + 1000,
      data: { source: { kind: 'user', scene: sourceScene }, content: [{ type: 'text', text: envelope ?? '群里在聊星图轨道' }] },
    }),
    line({
      type: 'assistant/message', seq: 4, time: TS + 2000,
      data: { turn: 1, message: { content: [{ type: 'text', text: '模型回的轨道答复' }] } },
    }),
  ]
  return parseSession(lines.join('\n'), { id }, { channelMap })
}

const identityOf = (db, sessionId, role) => db
  .prepare('SELECT identity FROM entries WHERE sessionId = ? AND role = ?')
  .get(sessionId, role)?.identity

const sceneOfDb = (db, sessionId) => db
  .prepare('SELECT scene FROM frames WHERE sessionId = ?')
  .get(sessionId)?.scene

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-bridge-replay-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

test('映射判群：standard + session-hex 经 channels 映射定 group，inbound=heard、outbound=model', () => {
  const { db, close } = openDb(join(tmp, 'br-map.db'))
  try {
    const map = new Map([['session-af57c9', 'group']])
    ingestSession(db, bridgeParsed('session-af57c9', { channelMap: map }))

    assert.equal(sceneOfDb(db, 'session-af57c9'), 'group')
    assert.equal(identityOf(db, 'session-af57c9', 'inbound'), 'heard')
    assert.equal(identityOf(db, 'session-af57c9', 'outbound'), 'model')

    const budget = new BudgetTracker(DEFAULTS.budget)
    const guest = buildAudience({ side: 'guest', sessionId: 'session-af57c9', cwd: 'C:/fish/home' })
    const res = runAction(db, 'list', { cwd: 'C:/fish/home', __audience: guest }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /星图轨道/) // heard 原话对同群外人可见
    assert.doesNotMatch(res.text, /模型回的轨道答复/) // model 对外人隐藏
  } finally {
    close()
  }
})

test('标题兜底判群：无映射，standard + 标题含「群聊」定 group，heard 对同群外人可见', () => {
  const { db, close } = openDb(join(tmp, 'br-title.db'))
  try {
    ingestSession(db, bridgeParsed('session-b721aa', { title: '深夜群聊' }))

    assert.equal(sceneOfDb(db, 'session-b721aa'), 'group')
    assert.equal(identityOf(db, 'session-b721aa', 'inbound'), 'heard')

    const budget = new BudgetTracker(DEFAULTS.budget)
    const guest = buildAudience({ side: 'guest', sessionId: 'session-b721aa', cwd: 'C:/fish/home' })
    const res = runAction(db, 'list', { cwd: 'C:/fish/home', __audience: guest }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /星图轨道/)
  } finally {
    close()
  }
})

test('兜底私形态：无映射无标题，standard 判 private，inbound=owner；外人侧看不到该条', () => {
  const { db, close } = openDb(join(tmp, 'br-priv.db'))
  try {
    ingestSession(db, bridgeParsed('session-9f30d2', { title: '' }))

    assert.equal(sceneOfDb(db, 'session-9f30d2'), 'private')
    assert.equal(identityOf(db, 'session-9f30d2', 'inbound'), 'owner')

    const budget = new BudgetTracker(DEFAULTS.budget)
    const guest = buildAudience({ side: 'guest', sessionId: 'session-9f30d2', cwd: 'C:/fish/home' })
    const res = runAction(db, 'list', { cwd: 'C:/fish/home', __audience: guest }, budget)
    // owner 条目不在外人可见矩阵内；库里有条目也不该把原话漏给群外人。
    assert.doesNotMatch(res.text, /星图轨道/)
  } finally {
    close()
  }
})

test('正文壳里的「群聊」字样不参与场景判定：无映射无标题时私形态仍判 private', () => {
  const parsed = bridgeParsed('session-env-x', {
    title: '',
    envelope: '（这是外部群聊，不是私下跟你说话）阿林在群里说：能听到吗',
  })
  // 场景只看映射 / source.scene / 标题 / 前缀与 preset，不读正文信封。
  assert.equal(parsed.session.scene, 'private')
})
