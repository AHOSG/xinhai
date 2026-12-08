/**
 * audience.test.mjs —— 受众门判定底座：场景二分类、身份六档可见矩阵、前置门拒由。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SIDE,
  classifySide,
  buildAudience,
  identityVisible,
  entryVisible,
  gateAudience,
} from '../lib/core/recall/audience.js'

test('场景二分类：group＝外人侧；私聊 / 频道 / 判不出 / 缺字段兜底主人侧；大小写空格先归一', () => {
  assert.equal(classifySide('group'), SIDE.GUEST)
  assert.equal(classifySide('Group '), SIDE.GUEST)
  assert.equal(classifySide('GROUP'), SIDE.GUEST)
  assert.equal(classifySide(' group '), SIDE.GUEST)
  assert.equal(classifySide('private'), SIDE.OWNER)
  assert.equal(classifySide('channel'), SIDE.OWNER)
  assert.equal(classifySide(''), SIDE.OWNER)
  assert.equal(classifySide(undefined), SIDE.OWNER)
})

test('身份矩阵：主人侧七档全可见；外人侧仅 heard，其余隐藏', () => {
  for (const id of ['owner', 'heard', 'model', 'auto', 'plugin', 'external', 'unknown']) {
    assert.equal(identityVisible(id, SIDE.OWNER), true, `主人侧 ${id} 应可见`)
  }
  assert.equal(identityVisible('heard', SIDE.GUEST), true)
  for (const id of ['owner', 'model', 'auto', 'plugin', 'external', 'unknown']) {
    assert.equal(identityVisible(id, SIDE.GUEST), false, `外人侧 ${id} 应隐藏`)
  }
  // 未知身份按 unknown 兜底：外人侧隐藏。
  assert.equal(identityVisible('whatever', SIDE.GUEST), false)
})

test('entryVisible：主人侧不过滤；外人侧仅当前群 heard', () => {
  const owner = buildAudience({ side: SIDE.OWNER })
  const guest = buildAudience({ side: SIDE.GUEST, sessionId: 'qqb-g-100' })

  for (const identity of ['owner', 'model', 'auto', 'plugin', 'external', 'unknown']) {
    assert.equal(entryVisible({ identity, sessionId: 'x' }, owner), true)
    assert.equal(entryVisible({ identity, sessionId: 'x' }, guest), false, `外人侧 ${identity} 应隐藏`)
  }
  // heard 同群可见，跨群隐藏。
  assert.equal(entryVisible({ identity: 'heard', sessionId: 'qqb-g-100' }, guest), true)
  assert.equal(entryVisible({ identity: 'heard', sessionId: 'qqb-g-200' }, guest), false)
  // 外人侧取不到当前群 id：heard 也保守隐藏。
  const guestNoId = buildAudience({ side: SIDE.GUEST })
  assert.equal(entryVisible({ identity: 'heard', sessionId: 'qqb-g-100' }, guestNoId), false)

  // 无 audience（内核直调兼容）：不过滤。
  assert.equal(entryVisible({ identity: 'owner', sessionId: 'x' }, null), true)
})

test('黑名单：本人号或被 @ 的号命中黑名单，外人侧一律隐藏', () => {
  const aud = buildAudience({ side: SIDE.GUEST, sessionId: 'g1', cwd: 'C:/g', userId: 'X', blacklist: ['B'] })
  // 本人是黑名单：隐藏。
  assert.equal(entryVisible({ identity: 'heard', sessionId: 'g1', userId: 'B', mentionedUserIds: [] }, aud), false)
  // 黑名单成员被别人 @：外人侧也隐藏，名字不随 @ 泄出。
  assert.equal(entryVisible({ identity: 'heard', sessionId: 'g1', userId: 'Y', mentionedUserIds: ['B'] }, aud), false)
  // 普通同群 heard 仍可见。
  assert.equal(entryVisible({ identity: 'heard', sessionId: 'g1', userId: 'Y', mentionedUserIds: [] }, aud), true)
})

test('gateAudience：跨区 / 缺目录按侧别拒绝，放行返回 null', () => {
  // 无受众上下文：直调兼容放行。
  assert.equal(gateAudience(null, { allWorkspaces: false, cwd: 'C:/x' }), null)

  const guest = buildAudience({ side: SIDE.GUEST, sessionId: 'g1', cwd: 'C:/g' })
  assert.match(gateAudience(guest, { allWorkspaces: true }), /全部工作区/)
  assert.match(gateAudience(guest, { cwd: '' }), /拦截防串区/)
  assert.equal(gateAudience(guest, { cwd: 'C:/g' }), null)

  const owner = buildAudience({ side: SIDE.OWNER, cwd: 'C:/x' })
  // 主人侧缺目录：拒绝，不退化全库。
  assert.match(gateAudience(owner, { cwd: '' }), /工作区目录/)
  assert.equal(gateAudience(owner, { cwd: 'C:/x' }), null)
  // 主人侧显式跨区放行。
  assert.equal(gateAudience(owner, { allWorkspaces: true, cwd: '' }), null)
})
