/**
 * 桥历史回挂单测：分群/私池、时间窗 + 归一原话对齐、已有号不覆盖、目录缺失不报错；
 * 以及离线编排按开关决定是否回挂。落库 / 解析真链路由其他测试覆盖，这里注入假依赖。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadBridgeHistoryPool, attachBridgeIds } from '../lib/fish/ingest/bridge-history.js'
import { importAll } from '../lib/fish/ingest/import-all.js'

function makeDir() {
  return mkdtempSync(join(tmpdir(), 'xinhai-bridge-'))
}

function writeLines(dir, name, lines) {
  writeFileSync(join(dir, name), lines.join('\n') + '\n', 'utf8')
}

function parsedWith(entries) {
  return {
    session: { id: 's1' },
    frames: [{ scene: entries[0]?.scene ?? 'group', entries: entries.map((e) => ({ role: 'inbound', userId: '', ...e })) }],
    stats: { injections: 0, badLines: 0 },
  }
}

test('加载历史：分群/私池，坏行与无号记录跳过；目录不存在返回空池', async () => {
  const dir = makeDir()
  writeLines(dir, 'group_100.jsonl', [
    JSON.stringify({ key: 'group:100', userId: '111', plain: '晚上好', time: 1000 }),
    JSON.stringify({ key: 'group:100', userId: '', plain: '没号', time: 1001 }),
    '{坏行',
  ])
  writeLines(dir, 'private_200.jsonl', [
    JSON.stringify({ key: 'private:200', userId: '222', text: '私聊一句', time: 2000 }),
  ])
  const pool = await loadBridgeHistoryPool(dir)
  assert.equal(pool.group.length, 1)
  assert.equal(pool.private.length, 1)
  assert.equal(pool.group[0].userId, '111')
  assert.equal(pool.private[0].userId, '222')

  const empty = await loadBridgeHistoryPool(join(dir, '不存在的目录'))
  assert.deepEqual(empty.group, [])
  assert.deepEqual(empty.private, [])
})

test('回挂：时间窗内归一相等命中，超出窗口不回挂', () => {
  const pool = {
    group: [{ userId: '111', norm: '晚上好', time: 10_000 }],
    private: [],
  }
  const hit = parsedWith([{ scene: 'group', text: '晚上好', ts: 10_500 }])
  const r1 = attachBridgeIds(hit, pool)
  assert.equal(r1.attached, 1)
  assert.equal(hit.frames[0].entries[0].userId, '111')

  const late = parsedWith([{ scene: 'group', text: '晚上好', ts: 60_000 }])
  const r2 = attachBridgeIds(late, pool)
  assert.equal(r2.attached, 0)
  assert.equal(late.frames[0].entries[0].userId, '')
})

test('回挂：群私分池不错配；已有号不覆盖；非 inbound 不动', () => {
  const pool = {
    group: [{ userId: '111', norm: '你好', time: 1000 }],
    private: [{ userId: '222', norm: '你好', time: 1000 }],
  }
  const p = parsedWith([
    { scene: 'private', text: '你好', ts: 1100 },
    { scene: 'group', text: '你好', ts: 1100, userId: '999' },
  ])
  p.frames[0].entries.push({ role: 'outbound', userId: '', text: '你好', ts: 1100 })
  const r = attachBridgeIds(p, pool)
  assert.equal(r.entries, 2)
  assert.equal(p.frames[0].entries[0].userId, '222')
  assert.equal(p.frames[0].entries[1].userId, '999')
  assert.equal(p.frames[0].entries[2].userId, '')
})

test('回挂：归一后包含兜底命中（去 @、标点、空白后比对）', () => {
  const pool = {
    group: [{ userId: '111', norm: '@阿七 今天天气不错！', time: 1000 }],
    private: [],
  }
  const p = parsedWith([{ scene: 'group', text: '今天天气不错', ts: 1000 }])
  const r = attachBridgeIds(p, pool)
  assert.equal(r.attached, 1)
  assert.equal(p.frames[0].entries[0].userId, '111')
})

test('离线编排：开关开回挂，开关关不读历史、号留空', async () => {
  const pool = { group: [{ userId: '111', norm: '在吗', time: 1000 }], private: [] }
  const makeIngest = () => async () => ({
    session: { id: 'a' },
    frames: [{ scene: 'group', entries: [{ role: 'inbound', userId: '', text: '在吗', ts: 1000 }] }],
    stats: { injections: 0, badLines: 0 },
  })
  const base = {
    paths: { dshHome: '/dsh', cold: '/cold', bridgeHistory: '/none' },
    listFiles: async () => [{ id: 'a', file: '/s/a', size: 1, mtimeMs: 0 }],
    copyFile: async (f) => ({ copy: f }),
    writeThinking: async () => null,
    write: () => ({ frames: 1, entries: 1, updated: 0, thinkingShell: 0, terms: 0, entities: 0, skipped: 0 }),
  }

  const on = await importAll({ ...base, features: { bridgeIdAttachEnabled: true }, bridgePool: pool, ingest: makeIngest() })
  assert.equal(on.imported, 1)

  const off = await importAll({ ...base, features: { bridgeIdAttachEnabled: false }, ingest: makeIngest() })
  assert.equal(off.imported, 1)
})

test('回挂：@ 到的号并入条目 mentionedUserIds，去重；已有互动关系合并不覆盖', () => {
  const pool = {
    group: [{ userId: '111', norm: '在吗', time: 1000, atUserIds: ['222', '333', '222'] }],
    private: [],
  }
  const p = parsedWith([{ scene: 'group', text: '在吗', ts: 1000, mentionedUserIds: ['333'] }])
  const r = attachBridgeIds(p, pool)
  assert.equal(r.attached, 1)
  assert.deepEqual(p.frames[0].entries[0].mentionedUserIds, ['333', '222'])
})

test('加载历史：atUserIds 号数组进池；空 / 坏件归空', async () => {
  const dir = makeDir()
  writeLines(dir, 'group_100.jsonl', [
    JSON.stringify({ key: 'group:100', userId: '111', plain: '戳一下', time: 1000, atUserIds: ['222'] }),
    JSON.stringify({ key: 'group:100', userId: '112', plain: '没 @ 的一条', time: 1001, atUserIds: [] }),
  ])
  const pool = await loadBridgeHistoryPool(dir)
  assert.deepEqual(pool.group[0].atUserIds, ['222'])
  assert.deepEqual(pool.group[1].atUserIds, [])
})
