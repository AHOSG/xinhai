/**
 * recall 单测：倒排召回、BM25 打分、门槛过滤、同义扩展、人称消权、排序。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../lib/core/db.js'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { ingestSession } from '../lib/core/store/writer.js'
import { search } from '../lib/core/recall/search.js'
import { scoreCandidate } from '../lib/core/recall/score.js'
import { prepareQuery, trigrams } from '../lib/core/recall/query.js'
import { normalizeCwd } from '../lib/core/ingest/normalize.js'
import { DEFAULTS, ALL_FEATURES_ON } from '../lib/core/config.js'

let tmp
let db
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-recall-'))
  const opened = openDb(join(tmp, 'frames.db'))
  db = opened.db

  const TS = 1733452800000
  const line = (obj) => JSON.stringify(obj)

  const sessionA = [
    line({ type: 'session', id: 'session-A', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '帮我看下星图的环带结构' }] } }),
    line({ type: 'assistant/message', seq: 3, time: TS + 2000, data: { turn: 1, message: { content: [{ type: 'text', text: '好的，环带分内外两层。' }] } } }),
  ].join('\n')

  const sessionB = [
    line({ type: 'session', id: 'session-B', createdAt: TS + 5000, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS + 5000, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 6000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '今天中午吃饭了' }] } }),
    line({ type: 'assistant/message', seq: 3, time: TS + 7000, data: { turn: 1, message: { content: [{ type: 'text', text: '记下了。' }] } } }),
  ].join('\n')

  const sessionC = [
    line({ type: 'session', id: 'session-C', createdAt: TS + 10000, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS + 10000, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 11000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '我在重读《剑来》这本小说' }] } }),
    line({ type: 'assistant/message', seq: 3, time: TS + 12000, data: { turn: 1, message: { content: [{ type: 'text', text: '记下了，剑来的事。' }] } } }),
  ].join('\n')

  const sessionD = [
    line({ type: 'session', id: 'session-D', createdAt: TS + 20000, cwd: 'C:/y', agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS + 20000, data: { turn: 1 } }),
    line({ type: 'user/message', seq: 2, time: TS + 21000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '量子灯塔的坐标记一下' }] } }),
    line({ type: 'assistant/message', seq: 3, time: TS + 22000, data: { turn: 1, message: { content: [{ type: 'text', text: '记下了。' }] } } }),
  ].join('\n')

  ingestSession(db, parseSession(sessionA, { id: 'session-A' }))
  ingestSession(db, parseSession(sessionB, { id: 'session-B' }))
  ingestSession(db, parseSession(sessionC, { id: 'session-C' }))
  ingestSession(db, parseSession(sessionD, { id: 'session-D' }))
})

after(() => {
  db?.close()
  rmSync(tmp, { recursive: true, force: true })
})

test('实词命中：星图环带 命中会话 A 条目', () => {
  const result = search(db, '星图环带')
  assert.ok(result.hits.length > 0)
  const first = result.hits[0]
  assert.ok(first.textNorm.includes('星图'))
  assert.equal(first.sessionId, 'session-A')
  assert.ok(first.relevance > 0)
})

test('无关查询：返回空，不硬凑候选', () => {
  const result = search(db, '紫晶螺旋欧米伽矩阵')
  assert.equal(result.hits.length, 0)
})

test('语境相关扩展：午饭 经 B 档弱扩展对上「吃饭」会话 B', () => {
  const result = search(db, '午饭')
  assert.ok(result.hits.length > 0)
  assert.ok(result.hits.some((h) => h.sessionId === 'session-B'))
})

test('人称消权：纯代词查询不产生实词候选', () => {
  const result = search(db, '你')
  assert.equal(result.hits.length, 0)
})

test('结果按分数降序排列', () => {
  const result = search(db, '环带 吃饭')
  const scores = result.hits.map((h) => h.score)
  for (let i = 1; i < scores.length; i++) assert.ok(scores[i - 1] >= scores[i])
})

test('分量分列：返回 bm25 / trigram / tag / relevance 各列', () => {
  const result = search(db, '星图')
  const hit = result.hits[0]
  for (const key of ['bm25', 'trigram', 'tag', 'relevance', 'score']) {
    assert.ok(typeof hit[key] === 'number', `缺分量 ${key}`)
  }
})

test('实体命中：书名号作品名命中条目给出 entityBoost', () => {
  const result = search(db, '剑来')
  const owned = result.hits.find((h) => h.textNorm.includes('剑来'))
  assert.ok(owned, '应召回剑来相关条目')
  assert.ok(owned.entityBoost > 0, '实体命中条目 entityBoost 应大于 0')
})

test('实体分量：未挂实体的条目 entityBoost 为 0', () => {
  const result = search(db, '吃饭')
  for (const h of result.hits) assert.equal(h.entityBoost, 0)
})

test('工作区隔离：cwd 过滤只回当前目录条目', () => {
  const here = search(db, '量子灯塔', { cwd: normalizeCwd('C:/y') })
  assert.ok(here.hits.some((h) => h.sessionId === 'session-D'), '应命中 y 工作区条目')
  const other = search(db, '量子灯塔', { cwd: normalizeCwd('C:/x') })
  assert.equal(other.hits.length, 0, 'x 工作区不应召回 y 的记忆')
})

test('跨工作区：不传 cwd 不硬过滤', () => {
  const all = search(db, '量子灯塔')
  assert.ok(all.hits.some((h) => h.sessionId === 'session-D'))
})

test('实词单字：非停用单字可召回，停用虚字仍不召回（A4 收窄）', () => {
  const single = openDb(join(tmp, 'single.db'))
  try {
    const TS = 1733452800000
    const line = (o) => JSON.stringify(o)
    const sess = [
      line({ type: 'session', id: 'session-E', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '那盏灯的光很亮' }] } }),
      line({ type: 'assistant/message', seq: 3, time: TS + 2000, data: { turn: 1, message: { content: [{ type: 'text', text: '记下了。' }] } } }),
    ].join('\n')
    ingestSession(single.db, parseSession(sess, { id: 'session-E' }))

    const hit = search(single.db, '灯')
    assert.ok(hit.hits.length > 0, '实词单字「灯」应召回')

    const stop = search(single.db, '的')
    assert.equal(stop.hits.length, 0, '停用虚字「的」不召回')
  } finally {
    single.close()
  }
})

test('旧时间戳强匹配：半年前条目不被年龄硬过滤，词面命中仍排前排', () => {
  const aged = openDb(join(tmp, 'aged.db'))
  try {
    const NOW = 1733452800000
    const HALF_YEAR = 180 * 24 * 3600 * 1000
    const OLD = NOW - HALF_YEAR
    const line = (o) => JSON.stringify(o)

    const oldSess = [
      line({ type: 'session', id: 'session-OLD', createdAt: OLD, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'turn/start', seq: 1, time: OLD, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 2, time: OLD + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '反应堆冷却管路需要定期检查' }] } }),
      line({ type: 'assistant/message', seq: 3, time: OLD + 2000, data: { turn: 1, message: { content: [{ type: 'text', text: '记下了。' }] } } }),
    ].join('\n')

    const newSess = [
      line({ type: 'session', id: 'session-NEW', createdAt: NOW, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'turn/start', seq: 1, time: NOW, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 2, time: NOW + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '灯塔旁的管路也该看看' }] } }),
      line({ type: 'assistant/message', seq: 3, time: NOW + 2000, data: { turn: 1, message: { content: [{ type: 'text', text: '记下了。' }] } } }),
    ].join('\n')

    ingestSession(aged.db, parseSession(oldSess, { id: 'session-OLD' }))
    ingestSession(aged.db, parseSession(newSess, { id: 'session-NEW' }))

    const result = search(aged.db, '反应堆冷却管路')
    const oldHit = result.hits.find((h) => h.sessionId === 'session-OLD')
    assert.ok(oldHit, '半年前的强匹配条目不应被年龄硬过滤，应召回')
    assert.ok(oldHit.ts < NOW - HALF_YEAR / 2, '夹具确实落到了半年前的旧时间戳')
    assert.equal(result.hits[0].sessionId, 'session-OLD', '词面强匹配的旧条目排前排，不被年龄压死')
  } finally {
    aged.close()
  }
})

test('查询切词：停用单字不进 contentTerms，实词单字保留', () => {
  const q = prepareQuery('那盏灯的光很亮')
  assert.ok(!q.contentTerms.includes('那'))
  assert.ok(!q.contentTerms.includes('的'))
  assert.ok(!q.contentTerms.includes('很'))
  assert.ok(q.contentTerms.includes('灯'))
  assert.ok(q.contentTerms.includes('光'))
})

test('被双字覆盖单字去重：开关开剔被覆盖单字，独立单字保留；开关关旧行为不变', () => {
  // 连续双字段「黄昏」：黄、昏均被「黄昏」覆盖。
  const on = prepareQuery('黄昏', {}, { dropCoveredSingle: true })
  assert.deepEqual(on.contentTerms, ['黄昏'])
  const off = prepareQuery('黄昏', {}, { dropCoveredSingle: false })
  assert.ok(off.contentTerms.includes('黄昏'))
  assert.ok(off.contentTerms.includes('黄'))
  assert.ok(off.contentTerms.includes('昏'))

  // 双字段与独立单字被空格隔开：独立单字「灯」不在任何双字并集里，保留。
  const mixed = prepareQuery('环带 灯', {}, { dropCoveredSingle: true })
  assert.ok(mixed.contentTerms.includes('环带'))
  assert.ok(mixed.contentTerms.includes('灯'))
  assert.ok(!mixed.contentTerms.includes('环'))
  assert.ok(!mixed.contentTerms.includes('带'))

  // 纯单字查询：无长度 ≥2 词，covered 集为空，单字全保留。
  const bare = prepareQuery('灯', {}, { dropCoveredSingle: true })
  assert.deepEqual(bare.contentTerms, ['灯'])
})

test('查询抽段：≥3 字连续 CJK 段进 phrases，双字与拉丁整词不收', () => {
  const q = prepareQuery('文件资源管理器 node 环带')
  assert.ok(q.phrases.includes('文件资源管理器'))
  assert.ok(!q.phrases.includes('环带'))
  assert.ok(!q.phrases.some((p) => /[a-z0-9]/.test(p)))
})

test('trigram 集合查询级缓存：prepareQuery 备好 trigramSet，与逐字现算一致', () => {
  const q = prepareQuery('那盏灯的光很亮')
  assert.ok(q.trigramSet instanceof Set)
  assert.deepEqual([...q.trigramSet].sort(), [...trigrams(q.norm)].sort())
})

test('trigram 权重为 0：跳过该分量现算，hit.trigram 回 0', () => {
  const off = search(db, '星图', { fusion: { trigram: 0 } })
  for (const h of off.hits) assert.equal(h.trigram, 0)
})

test('trigram 预存缺失：回退按正文现算兜底，分量与读预存一致', () => {
  const before = search(db, '星图 环带')
  const beforeBy = new Map(before.hits.map((h) => [h.entryId, h.trigram]))
  db.prepare('DELETE FROM trigrams').run()
  const after = search(db, '星图 环带')
  const afterBy = new Map(after.hits.map((h) => [h.entryId, h.trigram]))
  for (const [id, v] of beforeBy) {
    assert.ok(afterBy.has(id))
    assert.equal(afterBy.get(id), v)
  }
})

test('打分分量全关：实体 / 回声分量置 0，身份权重平权为 1', () => {
  // 先给 session-C 条目记一次复现，模拟被反复调取。
  const entry = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-C'").get()
  db.prepare('INSERT OR IGNORE INTO recalls(refType, refId, at) VALUES(?,?,?)')
    .run('entry', entry.entryId, Date.now())

  const result = search(db, '剑来', { features: DEFAULTS.features })
  const owned = result.hits.find((h) => h.textNorm.includes('剑来'))
  assert.ok(owned, '应召回剑来相关条目')
  assert.equal(owned.entityBoost, 0, '实体分量关闭时 entityBoost 应为 0')
  assert.equal(owned.recallBoost, 0, '回声分量关闭时 recallBoost 应为 0')
  assert.equal(owned.identityBoost, 1, '身份权重关闭时应平权为 1')
})

test('归簇折叠关闭：相同正文条目不折叠，各自出现在命中集', () => {
  const dup = openDb(join(tmp, 'cluster-off.db'))
  try {
    const TS = 1733452800000
    const line = (o) => JSON.stringify(o)
    const sess = [
      line({ type: 'session', id: 'session-DUP', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '量子灯塔的坐标记一下' }] } }),
      line({ type: 'user/message', seq: 3, time: TS + 1500, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '量子灯塔的坐标记一下' }] } }),
    ].join('\n')
    ingestSession(dup.db, parseSession(sess, { id: 'session-DUP' }))

    const off = search(dup.db, '量子灯塔', { features: DEFAULTS.features })
    assert.equal(off.hits.length, 2, '折叠关闭时两条相同正文都应出现')

    const on = search(dup.db, '量子灯塔', { features: { ...DEFAULTS.features, clusterEnabled: true } })
    assert.equal(on.hits.length, 1, '折叠开启时同簇只留代表一条')
  } finally {
    dup.close()
  }
})

test('身份权重覆盖：options.identity 透传并改写对应身份 boost', () => {
  const result = search(db, '星图', { identity: { owner: 2.0, model: 1.0 } })
  const owned = result.hits.find((h) => h.identity === 'owner')
  assert.ok(owned, '应命中 owner 条目')
  assert.equal(owned.identityBoost, 2.0, '覆盖后的 owner 权重应生效')
})

test('融合权重覆盖：options.fusion 透传，检索不报错且分量正常返回', () => {
  const result = search(db, '星图', { fusion: { entity: 1.5 } })
  assert.ok(result.hits.length > 0)
  for (const h of result.hits) assert.ok(typeof h.score === 'number')
})

test('分量归一：融合分与归一分量落在 0–1 区间', () => {
  const result = search(db, '星图 吃饭 剑来')
  for (const h of result.hits) {
    assert.ok(h.score >= 0 && h.score <= 1, `融合分越界: ${h.score}`)
    assert.ok(h.relevance >= 0 && h.relevance <= 1, `relevance 越界`)
    assert.ok(h.tagN >= 0 && h.tagN <= 1, `tag 归一越界`)
    assert.ok(h.entityN >= 0 && h.entityN <= 1, `entity 归一越界`)
  }
})

test('覆盖率软降权：低覆盖条目开后排序下沉，高覆盖几乎不折；只压序不踢池', () => {
  const demote = openDb(join(tmp, 'demote.db'))
  try {
    const TS = 1733452800000
    const line = (o) => JSON.stringify(o)
    const strong = [
      line({ type: 'session', id: 'session-STRONG', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '星图环带结构都记下了' }] } }),
    ].join('\n')
    const weak = [
      line({ type: 'session', id: 'session-WEAK', createdAt: TS + 3000, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'turn/start', seq: 1, time: TS + 3000, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 2, time: TS + 4000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '屏幕亮度调到最高' }] } }),
    ].join('\n')
    ingestSession(demote.db, parseSession(strong, { id: 'session-STRONG' }))
    ingestSession(demote.db, parseSession(weak, { id: 'session-WEAK' }))

    const q = '星图环带结构亮度'
    const off = search(demote.db, q, { features: DEFAULTS.features, minScore: 0 })
    const on = search(demote.db, q, {
      features: { ...DEFAULTS.features, coverageDemoteEnabled: true },
      minScore: 0,
    })
    const pick = (r, frag) => r.hits.find((h) => h.textNorm.includes(frag))
    const weakOff = pick(off, '亮度')
    const weakOn = pick(on, '亮度')
    const strongOff = pick(off, '星图')
    const strongOn = pick(on, '星图')
    assert.ok(weakOff && weakOn && strongOff && strongOn, '两条都应在候选池（不过滤）')
    // 低覆盖条目开降权后分数被压低；候选仍在池里。
    assert.ok(weakOn.score < weakOff.score, '低覆盖条目降权后分数应下降')
    // 高覆盖条目折扣因子接近 1，降幅明显小于低覆盖条目。
    const weakRatio = weakOn.score / weakOff.score
    const strongRatio = strongOn.score / strongOff.score
    assert.ok(strongRatio > weakRatio, '高覆盖条目降幅应小于低覆盖条目')
    // cover 字段透出，供来路句 / 调试。
    assert.ok(typeof weakOn.cover === 'number' && weakOn.cover >= 0 && weakOn.cover <= 1)
  } finally {
    demote.close()
  }
})

test('整段子串：连续段命中给 phrase 加成，被标点隔开的散词不中；分量关闭置 0', () => {
  const ph = openDb(join(tmp, 'phrase.db'))
  try {
    const TS = 1733452800000
    const line = (o) => JSON.stringify(o)
    const strong = [
      line({ type: 'session', id: 'session-PH1', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '文件资源管理器的路径找不到了' }] } }),
    ].join('\n')
    const weak = [
      line({ type: 'session', id: 'session-PH2', createdAt: TS + 3000, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'turn/start', seq: 1, time: TS + 3000, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 2, time: TS + 4000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '先整理文件，再看资源，最后找到管理器' }] } }),
    ].join('\n')
    ingestSession(ph.db, parseSession(strong, { id: 'session-PH1' }))
    ingestSession(ph.db, parseSession(weak, { id: 'session-PH2' }))

    const on = search(ph.db, '文件资源管理器', {
      features: { ...DEFAULTS.features, phraseBoostEnabled: true },
      minScore: 0,
    })
    const strongHit = on.hits.find((h) => h.sessionId === 'session-PH1')
    const weakHit = on.hits.find((h) => h.sessionId === 'session-PH2')
    assert.ok(strongHit && weakHit, '两条都应在候选池（phrase 不踢池）')
    assert.equal(strongHit.phraseRaw, 1, '整段连续命中应记 1 段')
    assert.equal(weakHit.phraseRaw, 0, '被标点隔开的散词不应整段命中')
    assert.ok(strongHit.phraseN > 0 && strongHit.phraseN <= 1, 'phrase 归一落在 0–1')
    assert.equal(weakHit.phraseN, 0)

    const off = search(ph.db, '文件资源管理器', { features: DEFAULTS.features, minScore: 0 })
    for (const h of off.hits) assert.equal(h.phraseRaw, 0, '分量关闭时 phraseRaw 应为 0')
  } finally {
    ph.close()
  }
})

test('别名互通：别名查询借标准名召回同一条目；不配别名时字面不命中', () => {
  const al = openDb(join(tmp, 'alias.db'))
  try {
    const TS = 1733452800000
    const line = (o) => JSON.stringify(o)
    const session = [
      line({ type: 'session', id: 'session-ALIAS', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '沐点今天画了一张星图' }] } }),
    ].join('\n')
    ingestSession(al.db, parseSession(session, { id: 'session-ALIAS' }))

    const before = search(al.db, '点点', { minScore: 0 })
    assert.equal(before.totalCandidates, 0, '不配别名时字面「点点」捞不到「沐点」')

    const after = search(al.db, '点点', {
      minScore: 0,
      custom: { aliases: [['沐点', '点点', '沐点点']] },
    })
    const hit = after.hits.find((h) => h.sessionId === 'session-ALIAS')
    assert.ok(hit, '配别名后借标准名「沐点」召回同一条目')
  } finally {
    al.close()
  }
})

test('分段计时：返回六段非负毫秒；空候选查询也带齐段', () => {
  const hit = search(db, '星图环带')
  for (const key of ['query', 'recall', 'stats', 'features', 'score', 'rank']) {
    assert.ok(Number.isInteger(hit.timings[key]), `缺计时段 ${key}`)
    assert.ok(hit.timings[key] >= 0, `段 ${key} 为负`)
  }
  const empty = search(db, '紫晶螺旋欧米伽矩阵')
  for (const key of ['query', 'recall', 'stats', 'features', 'score', 'rank']) {
    assert.ok(Number.isInteger(empty.timings[key]) && empty.timings[key] >= 0, `空查询缺段 ${key}`)
  }
})

test('tag 口径：首句碰中词须正文 tfMap 真命中才计 tag；只在首句浮一层不计', () => {
  const q = prepareQuery('环带结构')
  const stats = { N: 1, avgLen: 10, idf: new Map() }
  const makeCand = (tfKeys) => ({
    entryId: 'c-tag',
    textNorm: '环带结构外壳',
    firstSentence: '环带结构外壳',
    identity: 'user',
    chars: 8,
    recallBoost: 0,
    tfMap: new Map(tfKeys.map((k) => [k, 1])),
  })
  const inBody = scoreCandidate(makeCand(q.contentTerms), q, stats)
  const headOnly = scoreCandidate(makeCand([]), q, stats)
  assert.ok(inBody.tag >= 1, '正文词面真命中应计入 tag')
  assert.equal(headOnly.tag, 0, '只在首句出现、正文 tfMap 无该词不应计 tag')
})

test('tag 泛词门槛：开关开时低 idf 首句命中不计 tag、高 idf 保留；关时维持旧行为', () => {
  const q = prepareQuery('环带结构 外壳')
  assert.ok(q.contentTerms.length >= 2, '夹具应拆出两个实词')
  const [hiTerm, loTerm] = q.contentTerms
  const stats = { N: 1, avgLen: 10, idf: new Map([[hiTerm, 1.2], [loTerm, 0.05]]) }
  const makeCand = () => ({
    entryId: 'c-tagfloor',
    textNorm: '环带结构 外壳 补充内容',
    firstSentence: '环带结构 外壳',
    identity: 'user',
    chars: 12,
    recallBoost: 0,
    tfMap: new Map(q.contentTerms.map((k) => [k, 1])),
  })
  const off = scoreCandidate(makeCand(), q, stats, {
    features: { ...ALL_FEATURES_ON, tagStopwordFloorEnabled: false },
    tagIdfFloor: 0.1,
  })
  assert.ok(off.tag >= 2, '门槛关时首句真命中的两词都计 tag')

  const on = scoreCandidate(makeCand(), q, stats, {
    features: { ...ALL_FEATURES_ON, tagStopwordFloorEnabled: true },
    tagIdfFloor: 0.1,
  })
  assert.equal(on.tag, 1, '门槛开时低 idf 泛词不计 tag，只留高 idf 命中')

  const noFloor = scoreCandidate(makeCand(), q, stats, {
    features: { ...ALL_FEATURES_ON, tagStopwordFloorEnabled: true },
    tagIdfFloor: 0,
  })
  assert.ok(noFloor.tag >= 2, 'floor=0 时不压制，维持旧行为')
})

test('tag 双字口径：开关开时单字首句浮层不计 tag、双字保留；关时维持旧行为', () => {
  const q = {
    contentTerms: ['外壳', '带'],
    expansions: [], phrases: [], trigramSet: new Set(), entityTerms: ['外壳'],
    norm: '外壳 带', pronouns: [],
  }
  const stats = { N: 1, avgLen: 10, idf: new Map([['外壳', 1.2], ['带', 1.2]]) }
  const makeCand = () => ({
    entryId: 'c-tagmulti',
    textNorm: '外壳 带 补充内容',
    firstSentence: '外壳 带',
    identity: 'user', chars: 12, recallBoost: 0,
    tfMap: new Map(q.contentTerms.map((k) => [k, 1])),
  })
  const off = scoreCandidate(makeCand(), q, stats, {
    features: { ...ALL_FEATURES_ON, tagMultiCharOnlyEnabled: false },
  })
  assert.equal(off.tag, 2, '口径关时双字与单字首句命中都计 tag')

  const on = scoreCandidate(makeCand(), q, stats, {
    features: { ...ALL_FEATURES_ON, tagMultiCharOnlyEnabled: true },
  })
  assert.equal(on.tag, 1, '口径开时单字首句浮层不计 tag，只留双字命中')
})
