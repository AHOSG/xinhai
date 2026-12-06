/**
 * audience-gate.test.mjs —— 受众门检索层回归（清单 C1/C2/C3 + 0.4 未归类）。
 *
 * 直调 runAction 时经 args.__audience 传入受众上下文；无该上下文按主人侧兼容（内核直调）。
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

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-gate-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

/** 私聊会话：user=owner，assistant=model，指定工作区目录。 */
function buildPrivate(id, userText, assistantText, cwd = 'C:/x') {
  const lines = [
    line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } }),
    line({ type: 'assistant/message', seq: 3, time: TS + 2000, data: { turn: 1, message: { content: [{ type: 'text', text: assistantText }] } } }),
  ]
  return parseSession(lines.join('\n'), { id })
}

/** 群会话：id 前缀 qqb-g- 判 group，user=heard，assistant=model。 */
function buildGroup(id, cwd, userText, assistantText) {
  const lines = [
    line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } }),
    line({ type: 'assistant/message', seq: 3, time: TS + 2000, data: { turn: 1, message: { content: [{ type: 'text', text: assistantText }] } } }),
  ]
  return parseSession(lines.join('\n'), { id })
}

/** 未归类会话：session 不带 cwd，帧 cwd 留空。 */
function buildOrphan(id, userText) {
  const lines = [
    line({ type: 'session', id, createdAt: TS, agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } }),
  ]
  return parseSession(lines.join('\n'), { id })
}

function seedMixed(db) {
  ingestSession(db, buildPrivate('session-private', '主人私下问的环带参数', '模型私下回的环带答复'))
  ingestSession(db, buildGroup('qqb-g-100', 'C:/g', '本群朋友问的星图问题', '本群模型回的星图答复'))
  ingestSession(db, buildGroup('qqb-g-200', 'C:/h', '别群朋友问的天气问题', '别群模型回的天气答复'))
}

const guest = (sessionId, cwd) => buildAudience({ side: 'guest', sessionId, cwd })
const owner = (cwd) => buildAudience({ side: 'owner', cwd })

test('外人侧 list：只露当前群 heard；owner / model / 跨群 heard 全隐藏', () => {
  const { db, close } = openDb(join(tmp, 'g1.db'))
  try {
    seedMixed(db)
    const res = runAction(db, 'list', { cwd: 'C:/g', __audience: guest('qqb-g-100', 'C:/g') }, new BudgetTracker(DEFAULTS.budget))
    assert.ok(res.ok)
    assert.match(res.text, /本群朋友问的星图问题/)
    assert.doesNotMatch(res.text, /本群模型回的星图答复/) // model 隐藏
    assert.doesNotMatch(res.text, /主人私下问的环带参数/) // owner 隐藏
    assert.doesNotMatch(res.text, /模型私下回的环带答复/)
    assert.doesNotMatch(res.text, /别群朋友问的天气问题/) // 跨群 heard 隐藏
  } finally {
    close()
  }
})

test('外人侧 allWorkspaces 拒；缺目录拒；主人侧缺目录也拒（不退化全库）', () => {
  const { db, close } = openDb(join(tmp, 'g2.db'))
  try {
    seedMixed(db)
    const all = runAction(db, 'list', { allWorkspaces: true, __audience: guest('qqb-g-100', '') }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(all.ok, false)
    assert.match(all.note, /全部工作区/)

    const noDir = runAction(db, 'list', { __audience: guest('qqb-g-100', '') }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(noDir.ok, false)
    assert.match(noDir.note, /拦截防串区/)

    const ownerNoDir = runAction(db, 'list', { __audience: owner('') }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(ownerNoDir.ok, false)
    assert.match(ownerNoDir.note, /工作区目录/)
  } finally {
    close()
  }
})

test('主人侧带目录：六档全可见，私聊 owner/model 都在', () => {
  const { db, close } = openDb(join(tmp, 'g3.db'))
  try {
    seedMixed(db)
    const res = runAction(db, 'list', { cwd: 'C:/x', __audience: owner('C:/x') }, new BudgetTracker(DEFAULTS.budget))
    assert.ok(res.ok)
    assert.match(res.text, /主人私下问的环带参数/)
    assert.match(res.text, /模型私下回的环带答复/)
  } finally {
    close()
  }
})

test('read 外人侧：读到 model / owner 条目等同于不存在', () => {
  const { db, close } = openDb(join(tmp, 'g4.db'))
  try {
    seedMixed(db)
    const modelEntry = db.prepare("SELECT entryId FROM entries WHERE sessionId='qqb-g-100' AND role='outbound'").get().entryId
    const res = runAction(db, 'read', { entry: modelEntry, cwd: 'C:/g', __audience: guest('qqb-g-100', 'C:/g') }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(res.ok, false)
    assert.match(res.note, /不在心海里/)
  } finally {
    close()
  }
})

test('未归类条目：日常 list 隐藏；orphans 列出；reassign 归类后进入目录', () => {
  const { db, close } = openDb(join(tmp, 'g5.db'))
  try {
    ingestSession(db, buildOrphan('session-orphan', '还没归目录的残片问句'))
    const budget = new BudgetTracker(DEFAULTS.budget)

    const hidden = runAction(db, 'list', { __audience: owner('') }, budget)
    // 主人侧缺目录被 0.5 门拦；这里用显式跨区验证未归类不混进日常目录结果。
    const all = runAction(db, 'list', { allWorkspaces: true, __audience: owner('') }, budget)
    assert.doesNotMatch(all.text, /还没归目录的残片问句/)

    const orphans = runAction(db, 'orphans', { __audience: owner('') }, budget)
    assert.ok(orphans.ok)
    assert.match(orphans.text, /session-orphan/)

    const back = runAction(db, 'reassign', { session: 'session-orphan', cwd: 'C:/x', __audience: owner('') }, budget)
    assert.ok(back.ok)
    assert.match(back.text, /归入 c:\/x/)

    const after = runAction(db, 'list', { cwd: 'C:/x', __audience: owner('C:/x') }, budget)
    assert.match(after.text, /还没归目录的残片问句/)
  } finally {
    close()
  }
})

test('管理动作 orphans/reassign：外人侧拒', () => {
  const { db, close } = openDb(join(tmp, 'g6.db'))
  try {
    ingestSession(db, buildOrphan('session-orphan2', '外人看不到的残片'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'orphans', { __audience: guest('qqb-g-100', 'C:/g') }, budget)
    assert.equal(res.ok, false)
    assert.match(res.note, /管理动作/)
  } finally {
    close()
  }
})

test('管理动作 gc/diag：外人侧拒；主人侧放行', () => {
  const { db, close } = openDb(join(tmp, 'g7.db'))
  try {
    ingestSession(db, buildOrphan('session-orphan3', '外人看不到的残片'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    for (const action of ['gc', 'diag']) {
      const denied = runAction(db, action, { __audience: guest('qqb-g-100', 'C:/g') }, budget)
      assert.equal(denied.ok, false, `${action} 外人侧应拒`)
      assert.match(denied.note, /管理动作/)
    }
    const ownerDiag = runAction(db, 'diag', { __audience: owner('') }, budget)
    assert.ok(ownerDiag.ok, '主人侧 diag 应放行')
  } finally {
    close()
  }
})
