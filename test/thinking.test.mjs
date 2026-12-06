/**
 * thinking 冷存单测：reasoning 原文落 reasoning.jsonl、条目对齐、无思考返回 null。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { writeThinkingCold, collectThinkingEntries } from '../lib/fish/ingest/thinking.js'

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-thinking-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

function buildParsed() {
  const text = [
    line({ type: 'session', id: 'session-c1', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '问题' }] } }),
    line({
      type: 'assistant/message', seq: 3, time: TS + 2000,
      data: { message: { content: [
        { type: 'reasoning', text: '第一段' },
        { type: 'reasoning', text: '第二段' },
        { type: 'text', text: '正文回答' },
      ] } },
    }),
    line({
      type: 'assistant/message', seq: 4, time: TS + 3000,
      data: { message: { content: [{ type: 'reasoning', text: '只剩思考' }] } },
    }),
    line({
      type: 'assistant/message', seq: 5, time: TS + 4000,
      data: { message: { content: [{ type: 'text', text: '无思考正文' }] } },
    }),
  ].join('\n')
  return parseSession(text, { id: 'session-c1' })
}

test('collectThinkingEntries：只抽带原文的思考条目，正文 / 无思考不落', () => {
  const entries = collectThinkingEntries(buildParsed())
  assert.equal(entries.length, 2)
  assert.deepEqual(entries.map((e) => e.seq), [3, 4])
  assert.equal(entries[0].text, '第一段\n第二段')
  assert.equal(entries[1].text, '只剩思考')
  assert.equal(entries[0].sessionId, 'session-c1')
})

test('writeThinkingCold：写 jsonl 回读逐条对齐，返回相对指针', async () => {
  const parsed = buildParsed()
  const ref = await writeThinkingCold(tmp, 'session-c1', parsed)
  assert.equal(ref, 'session-c1/reasoning.jsonl')

  const file = join(tmp, ref)
  assert.ok(existsSync(file))
  const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(lines.length, 2)
  assert.equal(lines[0].entryId, 'session-c1:3')
  assert.equal(lines[0].text, '第一段\n第二段')
  assert.equal(lines[1].entryId, 'session-c1:4')
  assert.equal(lines[1].chars, 4)
})

test('无任何思考条目：返回 null，不写文件', async () => {
  const text = [
    line({ type: 'session', id: 'session-c2', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '就一句' }] } }),
  ].join('\n')
  const parsed = parseSession(text, { id: 'session-c2' })
  const ref = await writeThinkingCold(tmp, 'session-c2', parsed)
  assert.equal(ref, null)
  assert.ok(!existsSync(join(tmp, 'session-c2', 'reasoning.jsonl')))
})

test('重写同一会话：覆盖整份 jsonl，不残留旧条目', async () => {
  const first = buildParsed()
  await writeThinkingCold(tmp, 'session-c3', first)
  const lean = parseSession(
    [
      line({ type: 'session', id: 'session-c3', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'assistant/message', seq: 2, time: TS + 1000, data: { message: { content: [{ type: 'reasoning', text: '新思考' }] } } }),
    ].join('\n'),
    { id: 'session-c3' },
  )
  await writeThinkingCold(tmp, 'session-c3', lean)
  const lines = readFileSync(join(tmp, 'session-c3', 'reasoning.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(lines.length, 1)
  assert.equal(lines[0].text, '新思考')
})
