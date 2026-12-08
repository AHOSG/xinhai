/**
 * ingest 单测：行→帧映射、工具配对、注入 / 唤醒分流、zstd 往返。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zstdCompressSync } from 'node:zlib'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { decompressZstdFrames } from '../lib/fish/ingest/zstd.js'
import { contentText, splitDateTime, hashText, toEpochMs, normalizeTimeZone } from '../lib/core/ingest/text.js'
import { splitTerms, termFrequencies } from '../lib/core/ingest/terms.js'
import { identityOf } from '../lib/fish/ingest/text.js'

const TS = 1733452800000

function line(obj) {
  return JSON.stringify(obj)
}

function buildSessionText() {
  return [
    line({ type: 'session', id: 'session-abc', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message',
      seq: 2,
      time: TS,
      data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '上下文壳子' }] },
    }),
    line({
      type: 'user/message',
      seq: 3,
      time: TS + 1000,
      data: { source: { kind: 'user', channel: '私聊' }, content: [{ type: 'text', text: '帮我看下星图' }] },
    }),
    line({
      type: 'assistant/message',
      seq: 4,
      time: TS + 2000,
      data: {
        turn: 1,
        message: {
          content: [
            { type: 'reasoning', text: '思考了一下' },
            { type: 'text', text: '好的，星图在这' },
          ],
        },
      },
    }),
    line({ type: 'tool/call', seq: 5, time: TS + 3000, data: { callId: 'c1', name: 'read_file', turn: 1 } }),
    line({
      type: 'tool/result',
      seq: 6,
      time: TS + 4000,
      data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '文件内容…' }] } },
    }),
    line({
      type: 'user/message',
      seq: 7,
      time: TS + 5000,
      data: { source: { kind: 'fish-wake' }, content: [{ type: 'text', text: 'wake' }] },
    }),
    '{坏 JSON',
  ].join('\n')
}

test('行→帧：真用户 / 助手 / 注入 / 唤醒 / 工具配对分流正确', () => {
  const { session, frames, stats } = parseSession(buildSessionText(), { id: 'session-abc' })

  assert.equal(session.id, 'session-abc')
  assert.equal(frames.length, 1)
  const frame = frames[0]

  const inbound = frame.entries.filter((e) => e.role === 'inbound')
  const outbound = frame.entries.filter((e) => e.role === 'outbound')
  assert.equal(inbound.length, 1)
  assert.equal(outbound.length, 1)

  assert.equal(inbound[0].text, '帮我看下星图')
  assert.equal(inbound[0].identity, 'owner')
  assert.equal(outbound[0].text, '好的，星图在这')
  assert.equal(outbound[0].thinking.has, true)
  assert.equal(outbound[0].thinking.chars, 5)
  assert.equal(outbound[0].thinking.text, '思考了一下')

  assert.equal(frame.injections.length, 1)
  assert.equal(frame.injections[0].kind, 'runtime-context')
  assert.equal(frame.wake.length, 1)
  assert.equal(frame.toolRefs.length, 1)
  assert.equal(frame.toolRefs[0].tool, 'read_file')
  assert.equal(frame.toolRefs[0].callId, 'c1')
  assert.equal(frame.toolRefs[0].isError, false)

  assert.equal(stats.userMsgs, 1)
  assert.equal(stats.injections, 1)
  assert.equal(stats.assistantMsgs, 1)
  assert.equal(stats.toolCalls, 1)
  assert.equal(stats.toolResults, 1)
  assert.equal(stats.badLines, 1)
})

test('身份 / 场景：群聊归 heard，私聊归 owner', () => {
  assert.equal(identityOf({ kind: 'qq', scene: 'group' }), 'heard')
  assert.equal(identityOf({ kind: 'wechat' }), 'heard')
  assert.equal(identityOf({ kind: 'user' }, 'private'), 'owner')
  assert.equal(identityOf({ kind: 'user' }, 'group'), 'heard')
  assert.equal(identityOf({ kind: 'external' }), 'external')
  assert.equal(identityOf({ kind: 'summary' }), 'external')
})

test('日期拆分：epoch ms → date / time（时区无关断言格式）', () => {
  const { date, time } = splitDateTime(TS)
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/)
  assert.match(time, /^\d{2}:\d{2}$/)
})

test('toEpochMs：ms 直传、秒级自动放大、ISO 字符串解析；非法回 0', () => {
  assert.equal(toEpochMs(TS), TS)
  assert.equal(toEpochMs(Math.trunc(TS / 1000)), TS)
  assert.equal(toEpochMs('1733452800000'), TS)
  assert.equal(toEpochMs('2026-12-08T10:00:00+08:00'), Date.parse('2026-12-08T10:00:00+08:00'))
  assert.equal(toEpochMs('not-a-date'), 0)
  assert.equal(toEpochMs(''), 0)
  assert.equal(toEpochMs(null), 0)
})

test('normalizeTimeZone：合法名原样，非法 / 空回退上海时区', () => {
  assert.equal(normalizeTimeZone('Asia/Shanghai'), 'Asia/Shanghai')
  assert.equal(normalizeTimeZone('Mars/Olympus'), 'Asia/Shanghai')
  assert.equal(normalizeTimeZone(''), 'Asia/Shanghai')
})

test('parseSession：ISO / 秒级时间落库归一，非法时间不污染 date/time', () => {
  const iso = '2026-12-08T10:00:00+08:00'
  const parsed = parseSession(
    [
      line({ type: 'session', id: 'session-iso', createdAt: iso, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'user/message', seq: 1, time: Math.trunc(TS / 1000), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '秒级时间' }] } }),
      line({ type: 'user/message', seq: 2, time: 'not-a-date', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '坏时间' }] } }),
    ].join('\n'),
    { id: 'session-iso' },
  )
  assert.equal(parsed.session.createdAt, Date.parse(iso))
  const sec = parsed.frames[0].entries.find((e) => e.text === '秒级时间')
  assert.equal(sec.ts, TS)
  const bad = parsed.frames[0].entries.find((e) => e.text === '坏时间')
  assert.equal(bad.ts, 0)
  assert.equal(bad.date, '')
  assert.equal(bad.time, '')
})

test('contentText：text 拼接 + 图片占位，reasoning 不混入', () => {
  const body = contentText([
    { type: 'text', text: '甲' },
    { type: 'image' },
    { type: 'text', text: '乙' },
  ])
  assert.equal(body, '甲\n[图片]\n乙')
})

test('hashText：归一空白与大小写，幂等稳定', () => {
  assert.equal(hashText('  Hello   World '), hashText('hello world'))
  assert.notEqual(hashText('甲'), hashText('乙'))
})

test('zstd 多帧往返：压缩后解压还原原文', () => {
  const text = buildSessionText()
  const compressed = zstdCompressSync(Buffer.from(text, 'utf8'))
  const restored = decompressZstdFrames(compressed)
  assert.equal(restored, text)
})

test('回执壳：「刚才那间房…你回过了」整段判注入，不进正文', () => {
  const text = [
    line({ type: 'session', id: 'session-r', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message', seq: 2, time: TS + 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '（刚才那间房（跟阿林说话·群聊（qq-group:1））里有人跟你说话，你回过了。这里不是{T}私下找你。）' }] },
    }),
    line({
      type: 'user/message', seq: 3, time: TS + 2000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '今天天气怎么样' }] },
    }),
  ].join('\n')
  const { frames, stats } = parseSession(text, { id: 'session-r' })
  const frame = frames[0]
  const inbound = frame.entries.filter((e) => e.role === 'inbound')
  assert.equal(inbound.length, 1)
  assert.equal(inbound[0].text, '今天天气怎么样')
  assert.equal(frame.injections.length, 1)
  assert.equal(frame.injections[0].shell, 'receipt')
  assert.equal(stats.injections, 1)
  assert.equal(stats.userMsgs, 1)
})

test('userId：桥消息带发言者 id 时取入条目，不带则留空（列预留，不绑人合并）', () => {
  const text = [
    line({ type: 'session', id: 'session-u', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message', seq: 2, time: TS + 1000,
      data: { source: { kind: 'user', userId: 'qq-10086' }, content: [{ type: 'text', text: '第一条带 id' }] },
    }),
    line({
      type: 'user/message', seq: 3, time: TS + 2000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第二条不带 id' }] },
    }),
  ].join('\n')
  const { frames } = parseSession(text, { id: 'session-u' })
  const inbound = frames[0].entries.filter((e) => e.role === 'inbound')
  assert.equal(inbound.length, 2)
  assert.equal(inbound[0].userId, 'qq-10086')
  assert.equal(inbound[1].userId, '')
  assert.equal(inbound[1].speaker, '')
})

test('reasoning 原文：多段拼接保留，空壳带 text，无思考条目 text 为空', () => {
  const text = [
    line({ type: 'session', id: 'session-t', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '问题' }] } }),
    line({
      type: 'assistant/message', seq: 3, time: TS + 2000,
      data: { message: { content: [
        { type: 'reasoning', text: '第一段思考' },
        { type: 'reasoning', text: '第二段思考' },
        { type: 'text', text: '回答正文' },
      ] } },
    }),
    line({
      type: 'assistant/message', seq: 4, time: TS + 3000,
      data: { message: { content: [{ type: 'reasoning', text: '只有思考' }] } },
    }),
    line({
      type: 'assistant/message', seq: 5, time: TS + 4000,
      data: { message: { content: [{ type: 'text', text: '没思考的正文' }] } },
    }),
  ].join('\n')
  const { frames } = parseSession(text, { id: 'session-t' })
  const out = frames[0].entries.filter((e) => e.role === 'outbound')
  const withBody = out.find((e) => e.seq === 3)
  const shell = out.find((e) => e.seq === 4)
  const noThink = out.find((e) => e.seq === 5)

  assert.equal(withBody.thinking.text, '第一段思考\n第二段思考')
  assert.equal(shell.thinking.text, '只有思考')
  assert.equal(shell.text, '')
  assert.equal(noThink.thinking.text, '')
  assert.equal(noThink.thinking.has, false)
})

test('entryId：缺 seq 时派生稳定后缀，不落 session:undefined，多条 entryId 唯一', () => {
  const text = [
    line({ type: 'session', id: 'session-noseq', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '重复同一句' }] } }),
    line({ type: 'user/message', time: TS + 2000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '重复同一句' }] } }),
    line({ type: 'assistant/message', time: TS + 3000, data: { message: { content: [{ type: 'text', text: '回复一句' }] } } }),
  ].join('\n')
  const { frames } = parseSession(text, { id: 'session-noseq' })
  const entries = frames[0].entries
  assert.equal(entries.length, 3)
  for (const e of entries) {
    assert.ok(!String(e.entryId).includes('undefined'), `entryId 不应含 undefined: ${e.entryId}`)
    assert.notEqual(e.seq, undefined)
    assert.notEqual(e.seq, null)
  }
  const ids = entries.map((e) => e.entryId)
  assert.equal(new Set(ids).size, ids.length, 'entryId 互不相同')
  // 有正常 seq 的条目仍沿用原序号键。
  const withSeq = parseSession([
    line({ type: 'session', id: 'session-wseq', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'user/message', seq: 2, time: TS, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '有序号' }] } }),
  ].join('\n'), { id: 'session-wseq' })
  assert.equal(withSeq.frames[0].entries[0].entryId, 'session-wseq:2')
})

test('切词：停用功能字不进 token，实词单字与双字保留', () => {
  const toks = splitTerms('那盏灯的光很亮')
  assert.ok(!toks.includes('那'))
  assert.ok(!toks.includes('的'))
  assert.ok(!toks.includes('很'))
  assert.ok(toks.includes('灯'))
  assert.ok(toks.includes('光'))
  assert.ok(toks.includes('盏灯'))
  const freq = termFrequencies('那盏灯的光很亮').map((x) => x.term)
  assert.ok(!freq.includes('的'))
  assert.ok(freq.includes('灯'))
})
