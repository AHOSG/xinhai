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
import { buildAudience, entryVisible } from '../lib/core/recall/audience.js'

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

test('管理动作 orphans/reassign：本体工具面通道拒（fail-closed，不看侧别）', () => {
  const { db, close } = openDb(join(tmp, 'g6.db'))
  try {
    ingestSession(db, buildOrphan('session-orphan2', '外人看不到的残片'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'orphans', { __channel: 'tool', __audience: guest('qqb-g-100', 'C:/g') }, budget)
    assert.equal(res.ok, false)
    assert.match(res.note, /面板|命令行|工具面/)
  } finally {
    close()
  }
})

test('管理动作 gc/diag：本体工具面拒；面板 / CLI / 直调主人通道放行', () => {
  const { db, close } = openDb(join(tmp, 'g7.db'))
  try {
    ingestSession(db, buildOrphan('session-orphan3', '外人看不到的残片'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    for (const action of ['gc', 'diag']) {
      const denied = runAction(db, action, { __channel: 'tool', __audience: guest('qqb-g-100', 'C:/g') }, budget)
      assert.equal(denied.ok, false, `${action} 工具面通道应拒`)
      assert.match(denied.note, /面板|命令行|工具面/)
    }
    // 主人显式通道（面板 / CLI / 直调）不挂受众兜底，diag 放行。
    for (const channel of ['panel', 'cli', 'direct']) {
      const passed = runAction(db, 'diag', { __channel: channel, __audience: owner('') }, budget)
      assert.ok(passed.ok, `diag 在 ${channel} 通道应放行`)
    }
  } finally {
    close()
  }
})

test('P0-4 scene 墙：同目录私聊帧对群外人不可见（SQL 下推 + 后滤双保险）', () => {
  const { db, close } = openDb(join(tmp, 'g8.db'))
  try {
    // 私聊与群聊落在同一工作区目录，验证群外人看不到私聊旧稿。
    ingestSession(db, buildPrivate('session-priv-shared', '私聊里谈的环带密钥', '私聊回的密钥答复', 'C:/shared'))
    ingestSession(db, buildGroup('qqb-g-100', 'C:/shared', '群里聊的星图轨道', '群里模型回的轨道答复'))

    const budget = new BudgetTracker(DEFAULTS.budget)
    const listRes = runAction(db, 'list', { cwd: 'C:/shared', __audience: guest('qqb-g-100', 'C:/shared') }, budget)
    assert.ok(listRes.ok)
    assert.match(listRes.text, /群里聊的星图轨道/)
    assert.doesNotMatch(listRes.text, /私聊里谈的环带密钥/)
    assert.doesNotMatch(listRes.text, /私聊回的密钥答复/)
    assert.doesNotMatch(listRes.text, /群里模型回的轨道答复/) // model 仍隐藏

    // find 同词：私聊命中的条目对群外人不出结果。
    const findRes = runAction(db, 'find', { query: '环带密钥', cwd: 'C:/shared', __audience: guest('qqb-g-100', 'C:/shared') }, budget)
    assert.ok(findRes.ok)
    assert.doesNotMatch(findRes.text, /私聊里谈的环带密钥/)
  } finally {
    close()
  }
})

/** 群会话多轮：每条 user 判 heard，assistant 判 model。 */
function buildGroupMulti(id, cwd, users) {
  const lines = [line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} })]
  users.forEach((u, i) => {
    lines.push(line({ type: 'turn/start', seq: 1 + i * 3, time: TS + i * 3000, data: { turn: i + 1 } }))
    lines.push(line({
      type: 'user/message', seq: 2 + i * 3, time: TS + i * 3000 + 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: u }] },
    }))
    lines.push(line({
      type: 'assistant/message', seq: 3 + i * 3, time: TS + i * 3000 + 2000,
      data: { turn: i + 1, message: { content: [{ type: 'text', text: `群模型回复 ${u}` }] } },
    }))
  })
  return parseSession(lines.join('\n'), { id })
}

test('P2-8 find：受众 / 目录过滤下推后分页，total 只数可见条目，offset 续跑不跳条', () => {
  const { db, close } = openDb(join(tmp, 'g-p28.db'))
  try {
    ingestSession(db, buildGroupMulti('qqb-g-100', 'C:/g', ['轨道倾角参数', '轨道倾角偏移']))
    ingestSession(db, buildGroup('qqb-g-200', 'C:/h', '轨道倾角别群消息', '别群模型回复'))
    ingestSession(db, buildPrivate('session-priv-p28', '轨道倾角私聊内容', '私聊模型答复', 'C:/x'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const g = guest('qqb-g-100', 'C:/g')

    const all = runAction(db, 'find', { query: '轨道倾角', cwd: 'C:/g', __audience: g }, budget)
    assert.ok(all.ok)
    assert.equal(all.total, 2, 'total 只计当前群可见 heard，不含 model / 别群 / 私聊')
    assert.match(all.text, /轨道倾角参数/)
    assert.match(all.text, /轨道倾角偏移/)
    assert.doesNotMatch(all.text, /群模型回复/)
    assert.doesNotMatch(all.text, /别群/)
    assert.doesNotMatch(all.text, /私聊/)

    // 分页：第一页一条，第二页续跑取到另一条，不跳条、不重复。
    const p1 = runAction(db, 'find', { query: '轨道倾角', cwd: 'C:/g', limit: 1, offset: 0, __audience: g }, budget)
    const p2 = runAction(db, 'find', { query: '轨道倾角', cwd: 'C:/g', limit: 1, offset: 1, __audience: g }, budget)
    assert.equal(p1.total, 2)
    assert.equal(p2.total, 2)
    assert.equal(p1.hits.length, 1)
    assert.equal(p2.hits.length, 1)
    assert.notEqual(p1.hits[0].entryId, p2.hits[0].entryId)
  } finally {
    close()
  }
})

test('P2-10 list：有条目但全被门拦住时，走被拦口径，不报总数、不泄露存在性', () => {
  const { db, close } = openDb(join(tmp, 'g-p210.db'))
  try {
    ingestSession(db, buildGroup('qqb-g-200', 'C:/h', '别群朋友问的天气问题', '别群模型回的天气答复'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    // 访客属于 100 群，却落在 200 群目录：库里有条目，但对当前身份全不可见。
    const res = runAction(db, 'list', { cwd: 'C:/h', __audience: guest('qqb-g-100', 'C:/h') }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /没有对你可见的记忆/)
    assert.doesNotMatch(res.text, /别群朋友问的天气问题/)
    assert.doesNotMatch(res.text, /别群模型回的天气答复/)
    assert.doesNotMatch(res.text, /（\d+ 条/)
    assert.equal(res.total, 0)
  } finally {
    close()
  }
})

test('P2-11 read/state：主人侧显式会话可回读未归类条目；外人侧仍拦', () => {
  const { db, close } = openDb(join(tmp, 'g-p211.db'))
  try {
    ingestSession(db, buildOrphan('session-orphan-read', '未归类残片内容一句'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const ownerArgs = { session: 'session-orphan-read', entry: '2', allWorkspaces: true, __audience: owner('') }

    const readOwner = runAction(db, 'read', ownerArgs, budget)
    assert.ok(readOwner.ok, '主人侧显式 session 应能回读未归类条目')
    assert.match(readOwner.text, /未归类残片内容一句/)

    const stateOwner = runAction(db, 'state', ownerArgs, budget)
    assert.ok(stateOwner.ok, '主人侧显式 session 应能查未归类条目状态')

    const readGuest = runAction(db, 'read', { session: 'session-orphan-read', entry: '2', __audience: guest('qqb-g-100', '') }, budget)
    assert.equal(readGuest.ok, false, '外人侧未归类条目仍拦')
  } finally {
    close()
  }
})

// ── #541 按人分档：黑白名单 + 白名单跨群可见 ──────────────────────────────

const wlAud = (userId, whitelist, blacklist, sessionId = 'g1', cwd = 'C:/g') =>
  buildAudience({ side: 'guest', sessionId, cwd, userId, whitelist, blacklist })

test('人档判定：黑名单 / 白名单 / 普通群友 / 无号兜底 / 主人侧', () => {
  assert.equal(wlAud('B', [], ['B']).tier, 'blacklist')
  assert.equal(wlAud('W', ['W'], []).tier, 'whitelist')
  assert.equal(wlAud('X', ['W'], ['B']).tier, 'guest')
  assert.equal(wlAud('', ['W'], []).tier, 'guest', '取不到号保守按普通群友')
  assert.equal(buildAudience({ side: 'owner', cwd: 'C:/x', userId: 'W', whitelist: ['W'] }).tier, 'owner')
})

test('黑名单成员条目：外人侧一律隐藏，即使同群', () => {
  const aud = wlAud('X', [], ['B'])
  const entry = { identity: 'heard', sessionId: 'g1', userId: 'B', mentionedUserIds: [] }
  assert.equal(entryVisible(entry, aud), false)
})

test('白名单跨群：本人别群发言可见；被 @ 可见；无关别群仍隐藏', () => {
  const aud = wlAud('W', ['W'], [])
  const selfOtherGroup = { identity: 'heard', sessionId: 'g2', userId: 'W', mentionedUserIds: [] }
  const atMeOtherGroup = { identity: 'heard', sessionId: 'g3', userId: 'X', mentionedUserIds: ['W'] }
  const strangerOtherGroup = { identity: 'heard', sessionId: 'g4', userId: 'Y', mentionedUserIds: [] }
  assert.equal(entryVisible(selfOtherGroup, aud), true)
  assert.equal(entryVisible(atMeOtherGroup, aud), true)
  assert.equal(entryVisible(strangerOtherGroup, aud), false)
})

test('白名单问话人看当前群 heard 仍可见；非 heard 身份照样隐藏', () => {
  const aud = wlAud('W', ['W'], [])
  assert.equal(entryVisible({ identity: 'heard', sessionId: 'g1', userId: 'Z', mentionedUserIds: [] }, aud), true)
  assert.equal(entryVisible({ identity: 'model', sessionId: 'g1', userId: 'W', mentionedUserIds: [] }, aud), false)
})

test('白名单配置但问话人无号：按普通群友，别群不放开', () => {
  const aud = wlAud('', ['W'], [])
  const selfOtherGroup = { identity: 'heard', sessionId: 'g2', userId: 'W', mentionedUserIds: [] }
  assert.equal(entryVisible(selfOtherGroup, aud), false)
})

test('普通群友：别群 heard 隐藏；黑名单条目隐藏', () => {
  const aud = wlAud('X', [], [])
  assert.equal(entryVisible({ identity: 'heard', sessionId: 'g2', userId: 'Y', mentionedUserIds: [] }, aud), false)
  assert.equal(entryVisible({ identity: 'heard', sessionId: 'g1', userId: 'B', mentionedUserIds: [] }, wlAud('X', [], ['B'])), false)
})

test('find 端到端：白名单跨群见本人发言与被 @ 条目；普通群友仍只当前群', () => {
  const { db, close } = openDb(join(tmp, 'g-p28wl.db'))
  try {
    ingestSession(db, buildGroup('qqb-g-100', 'C:/g', '星图轨道参数', '模型回一'))
    ingestSession(db, buildGroup('qqb-g-200', 'C:/h', '星图本人发言', '模型回二'))
    ingestSession(db, buildGroup('qqb-g-300', 'C:/j', '星图被提到', '模型回三'))
    ingestSession(db, buildGroup('qqb-g-400', 'C:/k', '星图陌生人', '模型回四'))
    db.prepare("UPDATE entries SET userId='W' WHERE sessionId='qqb-g-200'").run()
    db.prepare("UPDATE entries SET mentionedUserIds=? WHERE sessionId='qqb-g-300'").run(JSON.stringify(['W']))
    const budget = new BudgetTracker(DEFAULTS.budget)

    const wl = buildAudience({ side: 'guest', sessionId: 'qqb-g-100', cwd: 'C:/g', userId: 'W', whitelist: ['W'], blacklist: [] })
    const wlRes = runAction(db, 'find', { query: '星图', cwd: 'C:/g', __audience: wl }, budget)
    assert.ok(wlRes.ok)
    assert.match(wlRes.text, /星图轨道参数/) // 当前群
    assert.match(wlRes.text, /星图本人发言/) // 本人别群发言
    assert.match(wlRes.text, /星图被提到/) // 被 @
    assert.doesNotMatch(wlRes.text, /星图陌生人/) // 无关别群

    const plain = wlAud('X', [], [], 'qqb-g-100', 'C:/g')
    const plainRes = runAction(db, 'find', { query: '星图', cwd: 'C:/g', __audience: plain }, budget)
    assert.ok(plainRes.ok)
    assert.match(plainRes.text, /星图轨道参数/)
    assert.doesNotMatch(plainRes.text, /星图本人发言/)
    assert.doesNotMatch(plainRes.text, /星图被提到/)
    assert.doesNotMatch(plainRes.text, /星图陌生人/)
  } finally {
    close()
  }
})
