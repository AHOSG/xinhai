/**
 * 昵称反查补号单测：对照表归集 / 三态解析 / owner 不反查 / 落库补号与不覆盖 / 编排按开关接线。
 * 落库用真库 + 真解析 + 真剥壳；编排层注入假 write 断言 resolver 透传。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../lib/core/db.js'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { writeSession } from '../lib/fish/store.js'
import { importAll } from '../lib/fish/ingest/import-all.js'
import { DEFAULTS } from '../lib/core/config.js'
import {
  loadNicknameIdMap, resolveNicknameId, buildNicknameResolver,
} from '../lib/fish/ingest/nickname-id.js'

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

function makeDir() {
  return mkdtempSync(join(tmpdir(), 'xinhai-nick-'))
}

function writeLines(dir, name, lines) {
  writeFileSync(join(dir, name), lines.join('\n') + '\n', 'utf8')
}

const envelope = (speaker) => [
  '## 这次', '## 群里有人跟你说话',
  '（这是外部群聊，不是他私下跟你说话。）',
  `${speaker}在群里说：`, '能听到吗',
  '回一句给群里。',
].join('\n')

function groupParsed(id, speaker, extraSource = {}) {
  const text = [
    line({ type: 'session', id, createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message', seq: 2, time: TS + 1000,
      data: { source: { kind: 'user', scene: 'group', ...extraSource }, content: [{ type: 'text', text: envelope(speaker) }] },
    }),
  ].join('\n')
  return parseSession(text, { id })
}

let tmp
before(() => { tmp = mkdtempSync(join(tmpdir(), 'xinhai-nick-db-')) })
after(() => { rmSync(tmp, { recursive: true, force: true }) })

test('对照表：唯一号归集，多号进同一集合；无号 / 无昵称 / 坏行跳过；目录缺失返回空表', async () => {
  const dir = makeDir()
  writeLines(dir, 'group_1.jsonl', [
    JSON.stringify({ key: 'group:1', sender: '阿林', userId: '111', plain: '晚上好' }),
    JSON.stringify({ key: 'group:1', sender: '阿林', userId: '111', plain: '又一句' }),
    JSON.stringify({ key: 'group:1', sender: '重名', userId: '222' }),
    JSON.stringify({ key: 'group:2', sender: '重名', userId: '333' }),
    JSON.stringify({ key: 'group:1', sender: '无号', userId: '' }),
    JSON.stringify({ key: 'group:1', sender: '', userId: '444' }),
    '{坏行',
  ])
  const map = await loadNicknameIdMap(dir)
  assert.deepEqual([...map.get('阿林')], ['111'])
  assert.deepEqual([...map.get('重名')].sort(), ['222', '333'])
  assert.equal(map.has('无号'), false)
  assert.equal(map.has(''), false)

  const empty = await loadNicknameIdMap(join(dir, '不存在'))
  assert.equal(empty.size, 0)
})

test('解析：唯一命中 unique；多号 ambiguous；无昵称 / 无记录 missing', () => {
  const map = new Map([
    ['阿林', new Set(['111'])],
    ['重名', new Set(['222', '333'])],
  ])
  assert.deepEqual(resolveNicknameId(map, '阿林'), { userId: '111', status: 'unique' })
  assert.deepEqual(resolveNicknameId(map, '重名'), { userId: null, status: 'ambiguous' })
  assert.deepEqual(resolveNicknameId(map, '查不到'), { userId: null, status: 'missing' })
  assert.deepEqual(resolveNicknameId(map, '  '), { userId: null, status: 'missing' })
  // 昵称去空白 / 小写归一后仍能对上
  assert.equal(resolveNicknameId(map, ' 阿 林 ').userId, '111')
})

test('resolver：owner 条目不反查；非 owner 走解析；歧义返 null', () => {
  const map = new Map([['阿林', new Set(['111'])], ['重名', new Set(['222', '333'])]])
  const resolve = buildNicknameResolver(map)
  assert.equal(resolve({ speaker: '阿林', identity: 'owner' }), null)
  assert.equal(resolve({ speaker: '阿林', identity: 'heard' }), '111')
  assert.equal(resolve({ speaker: '重名', identity: 'heard' }), null)
  assert.equal(resolve({ speaker: '查不到', identity: 'heard' }), null)
})

test('落库：桥信封缺号条目按昵称补号；歧义 / 无记录留空', () => {
  const cases = [
    { db: 'nick-hit.db', speaker: '阿林', map: new Map([['阿林', new Set(['111'])]]), expect: '111' },
    { db: 'nick-ambig.db', speaker: '重名', map: new Map([['重名', new Set(['222', '333'])]]), expect: '' },
    { db: 'nick-miss.db', speaker: '路人', map: new Map([['阿林', new Set(['111'])]]), expect: '' },
  ]
  for (const c of cases) {
    const { db, close } = openDb(join(tmp, c.db))
    try {
      const resolver = buildNicknameResolver(c.map)
      writeSession(db, groupParsed(`s-${c.db}`, c.speaker), { nicknameIdResolver: resolver })
      const row = db.prepare("SELECT userId, speaker FROM entries WHERE role='inbound'").get()
      assert.equal(row.speaker, c.speaker)
      assert.equal(row.userId, c.expect)
    } finally { close() }
  }
})

test('落库：已有号的条目不被昵称 resolver 覆盖', () => {
  const { db, close } = openDb(join(tmp, 'nick-keep.db'))
  try {
    const map = new Map([['阿林', new Set(['111'])]])
    const resolver = buildNicknameResolver(map)
    const parsed = groupParsed('s-keep', '阿林', { userId: '999' })
    writeSession(db, parsed, { nicknameIdResolver: resolver })
    const row = db.prepare("SELECT userId FROM entries WHERE role='inbound'").get()
    assert.equal(row.userId, '999')
  } finally { close() }
})

test('编排：开关开透传 resolver，开关关不传', async () => {
  const writes = []
  const deps = {
    paths: { dshHome: '/dsh', cold: '/cold', bridgeHistory: '/none' },
    listFiles: async () => [{ id: 'a', file: '/s/a', size: 1, mtimeMs: 0 }],
    copyFile: async (f) => ({ copy: f }),
    ingest: async () => ({ session: { id: 'a' }, frames: [], stats: { injections: 0, badLines: 0 } }),
    writeThinking: async () => null,
    write: (_db, _parsed, meta) => { writes.push(meta.nicknameIdResolver); return { frames: 0, entries: 0, updated: 0, thinkingShell: 0, terms: 0, entities: 0, skipped: 0 } },
  }
  const on = await importAll({ ...deps, features: { ...DEFAULTS.features, nicknameIdAttachEnabled: true } })
  assert.equal(on.imported, 1)
  assert.equal(typeof writes[0], 'function')

  const off = await importAll({ ...deps, features: DEFAULTS.features })
  assert.equal(off.imported, 1)
  assert.equal(writes[1], null)
})
