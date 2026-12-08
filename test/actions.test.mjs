/**
 * actions 单测：list / find / read / state 四动作面出口与预算截断。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../lib/core/db.js'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { ingestSession } from '../lib/core/store/writer.js'
import { writeSession } from '../lib/fish/store.js'
import { runAction, hitVerdict, weakTag, originTag, queryLine } from '../lib/core/recall/actions.js'
import { clipAround } from '../lib/core/recall/excerpt.js'
import { BudgetTracker } from '../lib/core/recall/budget.js'
import { DEFAULTS } from '../lib/core/config.js'

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-actions-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const TS = 1733452800000
const line = (obj) => JSON.stringify(obj)

function buildSession(id, userText, assistantText, cwd = 'C:/x') {
  const text = [
    line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message', seq: 2, time: TS + 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] },
    }),
    line({
      type: 'assistant/message', seq: 4, time: TS + 2000,
      data: { turn: 1, message: { content: [{ type: 'text', text: assistantText }] } },
    }),
  ].join('\n')
  return parseSession(text, { id })
}

function buildMultiTurn(id, turns) {
  const lines = [
    line({ type: 'session', id, createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
  ]
  let seq = 1
  turns.forEach((t, i) => {
    const turn = i + 1
    lines.push(line({ type: 'turn/start', seq: seq++, time: TS + i * 3000, data: { turn } }))
    lines.push(line({
      type: 'user/message', seq: seq++, time: TS + i * 3000 + 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: t.user }] },
    }))
    lines.push(line({
      type: 'assistant/message', seq: seq++, time: TS + i * 3000 + 2000,
      data: { turn, message: { content: [{ type: 'text', text: t.assistant }] } },
    }))
  })
  return parseSession(lines.join('\n'), { id })
}

function seed(db) {
  ingestSession(db, buildSession('session-A', '帮我看下星图的环带结构', '好的，环带分内外两层。'))
  ingestSession(db, buildSession('session-B', '今天中午吃了什么饭', '吃了米饭和青菜。'))
}

test('list：列目录，含日期、身份与条目 id', () => {
  const { db, close } = openDb(join(tmp, 'a1.db'))
  try {
    seed(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', {}, budget)
    assert.ok(res.ok)
    assert.ok(res.hits >= 2)
    assert.match(res.text, /2026-12-0[1-9]|20\d\d-\d\d-\d\d/)
    assert.match(res.text, /session-A:2|session-B:2/)
  } finally {
    close()
  }
})

test('find：按实词命中会话 A，短摘录；分数默认不显示，detail 开才挂', () => {
  const { db, close } = openDb(join(tmp, 'a2.db'))
  try {
    seed(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'find', { query: '星图环带' }, budget)
    assert.ok(res.ok)
    assert.ok(res.hits.length > 0)
    assert.match(res.text, /环带/)
    assert.doesNotMatch(res.text, /bm/)
    assert.ok(Number.isInteger(res.timings.attach) && res.timings.attach >= 0, 'find 缺 attach 段')
    for (const k of ['attachPost', 'attachMark', 'attachEcho', 'attachLoop', 'attachStats', 'attachPack']) {
      assert.ok(Number.isInteger(res.timings[k]) && res.timings[k] >= 0, `find 缺 attach 子段 ${k}`)
    }
    assert.ok(Number.isInteger(res.timings.attachShown) && res.timings.attachShown >= 0, 'find 缺出口条数')
    const resDetail = runAction(db, 'find', { query: '星图环带', detail: true }, budget)
    assert.match(resDetail.text, /bm/)
  } finally {
    close()
  }
})

test('read：默认只出指定条目本条原文', () => {
  const { db, close } = openDb(join(tmp, 'a3.db'))
  try {
    seed(db)
    const entryId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-A' AND role='inbound'").get().entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'read', { entry: entryId }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /星图的环带结构/)
    assert.match(res.text, new RegExp(entryId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  } finally {
    close()
  }
})

test('read：head 标题走出口清洗，剥 XML / 媒体标签 / 本机路径', () => {
  const { db, close } = openDb(join(tmp, 'a6.db'))
  try {
    const raw = [
      line({ type: 'session', id: 'session-dirty', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'session/title', seq: 1, time: TS, data: { title: '<b>备忘</b> [图片] C:\\Users\\secret\\note' } }),
      line({ type: 'turn/start', seq: 2, time: TS, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 3, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '正文一句' }] } }),
    ].join('\n')
    ingestSession(db, parseSession(raw, { id: 'session-dirty' }))
    const entryId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-dirty'").get().entryId
    const res = runAction(db, 'read', { entry: entryId }, new BudgetTracker(DEFAULTS.budget))
    assert.ok(res.ok)
    assert.doesNotMatch(res.text, /<b>|<\/b>/)
    assert.doesNotMatch(res.text, /\[图片\]/)
    assert.doesNotMatch(res.text, /secret/)
    assert.match(res.text, /备忘/)
  } finally {
    close()
  }
})

test('state：返回身份 / 来源 / 在库状态，侧车缺失有兜底', () => {
  const { db, close } = openDb(join(tmp, 'a4.db'))
  try {
    seed(db)
    const entryId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-B'").get().entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'state', { entry: entryId }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /身份:/)
    assert.match(res.text, /在库|已撤回/)
  } finally {
    close()
  }
})

test('find 无 query / read 无 entry：静默返回 not ok，不抛错', () => {
  const { db, close } = openDb(join(tmp, 'a5.db'))
  try {
    seed(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    assert.equal(runAction(db, 'find', {}, budget).ok, false)
    assert.equal(runAction(db, 'read', {}, budget).ok, false)
  } finally {
    close()
  }
})

test('list offset：翻页跳过前 offset 条，第二页不返回空目录', () => {
  const { db, close } = openDb(join(tmp, 'a6.db'))
  try {
    seed(db)
    const p1 = runAction(db, 'list', { limit: 1, offset: 0 }, new BudgetTracker(DEFAULTS.budget))
    const p2 = runAction(db, 'list', { limit: 1, offset: 1 }, new BudgetTracker(DEFAULTS.budget))
    assert.ok(p1.ok && p2.ok)
    assert.ok(p1.text.trim().length > 0)
    assert.ok(p2.text.trim().length > 0)
    assert.notEqual(p1.text, p2.text)
  } finally {
    close()
  }
})

test('budget：list / read 出口记账，滑动窗口累计增长', () => {
  const { db, close } = openDb(join(tmp, 'a7.db'))
  try {
    seed(db)
    const listBudget = new BudgetTracker(DEFAULTS.budget)
    runAction(db, 'list', {}, listBudget)
    assert.ok(listBudget.windowChars(Date.now()) > 0)

    const entryId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-A' AND role='inbound'").get().entryId
    const readBudget = new BudgetTracker(DEFAULTS.budget)
    runAction(db, 'read', { entry: entryId }, readBudget)
    assert.ok(readBudget.windowChars(Date.now()) > 0)
  } finally {
    close()
  }
})

test('find 空结果：回一行库规模（条数 + 日期范围），分清「库里没有」与「没搜对词」', () => {
  const { db, close } = openDb(join(tmp, 'a8.db'))
  try {
    seed(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'find', { query: '量子拓扑叠层反应堆' }, budget)
    assert.ok(res.ok)
    assert.equal(res.hits.length, 0)
    assert.match(res.text, /（\d+ 条/)
    assert.match(res.text, /\d{4}-\d{2}-\d{2} ~ \d{4}-\d{2}-\d{2}/)
  } finally {
    close()
  }
})

test('find 零命中：回一行换词引导（Y9），不自动拼近义词', () => {
  const { db, close } = openDb(join(tmp, 'a8b.db'))
  try {
    seed(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'find', { query: '量子拓扑叠层反应堆' }, budget)
    assert.ok(res.ok)
    assert.equal(res.hits.length, 0)
    assert.match(res.text, /换说法或换词/)
  } finally {
    close()
  }
})

test('find 有命中：出口带检索词口径行', () => {
  const { db, close } = openDb(join(tmp, 'qline.db'))
  try {
    seed(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'find', { query: '星图环带' }, budget)
    assert.match(res.text, /检索词：/)
  } finally {
    close()
  }
})

test('检索口径行：实词 + 同义 / 别名 / 人称分类列出', () => {
  const line = queryLine({
    query: {
      terms: ['星图', '环带'],
      expansions: [
        { term: '星环', kind: 'synonym' },
        { term: '沐点', kind: 'alias' },
        { term: '你', kind: 'flip' },
      ],
    },
  })
  assert.match(line, /检索词：星图、环带/)
  assert.match(line, /同义：星环/)
  assert.match(line, /别名：沐点/)
  assert.match(line, /人称：你/)
})

test('find 出口分级：多条位次进括号 + 三数分开；单条无旁证；零命中带 0；余条提示翻页', () => {
  const { db, close } = openDb(join(tmp, 'p3.db'))
  try {
    seed(db)
    const multi = runAction(db, 'find', { query: '环带' }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(multi.total, 2)
    assert.ok(typeof multi.totalCandidates === 'number')
    assert.match(multi.text, /多条接近/)
    assert.match(multi.text, /· #1/)
    assert.match(multi.text, /· #2/)
    assert.match(multi.text, /命中 2；候选 2/)
    assert.doesNotMatch(multi.text, /显出/)

    const single = runAction(db, 'find', { query: '米饭' }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(single.total, 1)
    assert.match(single.text, /只有一条够上，无旁证/)
    assert.doesNotMatch(single.text, /· #\d+/)
    assert.match(single.text, /命中 1；候选 1/)
    assert.doesNotMatch(single.text, /显出/)

    const none = runAction(db, 'find', { query: '量子拓扑叠层反应堆' }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(none.total, 0)
    assert.match(none.text, /候选 0/)
    assert.doesNotMatch(none.text, /显出|命中 0/)

    const paged = runAction(db, 'find', { query: '环带', limit: 1 }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(paged.total, 2)
    assert.match(paged.text, /显出 1 \/ 命中 2；候选 2/)
    assert.match(paged.text, /余 1（offset 1）/)
  } finally {
    close()
  }
})

test('find 整批全弱：最高覆盖率跌破线，不列清单，只回一句等于没有', () => {
  const { db, close } = openDb(join(tmp, 'weak.db'))
  try {
    ingestSession(db, buildSession('w-C', '讲讲鲸鱼', '鲸鱼沉在水底。'))
    ingestSession(db, buildSession('w-D', '说说灯塔', '灯塔立在海边。'))
    ingestSession(db, buildSession('w-E', '提到琥珀', '琥珀封住小虫。'))
    ingestSession(db, buildSession('w-F', '聊聊峡谷', '峡谷夹着河流。'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'find', { query: '鲸鱼 灯塔 琥珀 峡谷' }, budget, { relevance: { minScore: 0 } })
    assert.ok(res.ok)
    assert.ok(res.total > 0)
    assert.match(res.text, /最高只对上 25%/)
    assert.match(res.text, /等于没有/)
    assert.doesNotMatch(res.text, /沉在水底|立在海边|封住小虫|夹着河流/)
  } finally {
    close()
  }
})

test('命中分布结论：唯一一条无旁证 / 首末拉开突出 / 首尾挤在一起接近；首条低覆盖前置「没对上大半」', () => {
  assert.match(hitVerdict({ total: 1, topScore: 0.3, tailScore: 0.3 }, 0.25), /只有一条够上，无旁证/)
  assert.match(hitVerdict({ total: 2, topScore: 0.99, tailScore: 0.41 }, 0.25), /首条突出/)
  assert.match(hitVerdict({ total: 2, topScore: 0.99, tailScore: 0.98 }, 0.25), /多条接近/)
  // 首条覆盖率 1/5=0.2 低于下限，分差再大也不夸突出
  const low = { total: 2, topScore: 0.99, tailScore: 0.41, hits: [{ baseHits: 1, queryTermN: 5 }] }
  assert.match(hitVerdict(low, 0.25, 0.3), /没对上大半/)
  // 首条覆盖率 4/5 达标 → 仍走突出档
  const ok = { total: 2, topScore: 0.99, tailScore: 0.41, hits: [{ baseHits: 4, queryTermN: 5 }] }
  assert.match(hitVerdict(ok, 0.25, 0.3), /首条突出/)
})

test('压线弱标：门槛窄带内挂「勉强对」；高出不带；放宽轮（未过门槛）行内不重复标', () => {
  const minScore = 0.12
  const weakBand = 1.2
  assert.equal(weakTag({ score: 0.13 }, minScore, weakBand), '[勉强对]')
  assert.equal(weakTag({ score: 0.3 }, minScore, weakBand), '')
  assert.equal(weakTag({ score: 0.1 }, minScore, weakBand), '')
})

test('覆盖率来路句：低覆盖才挂百分比；原词零命中靠扩展标扩展，达标 / 无词不挂', () => {
  const floor = 0.3
  // 4/5 达标 → 不挂
  assert.equal(originTag({ baseHits: 4, synHits: 0, queryTermN: 5 }, floor), '')
  // 1/5=20% 低覆盖、不靠扩展 → 挂百分比
  assert.equal(originTag({ baseHits: 1, synHits: 0, queryTermN: 5 }, floor), '对上 20%')
  // 0/5 全靠同义词扩展 → 标扩展词对上
  assert.equal(originTag({ baseHits: 0, synHits: 2, queryTermN: 5 }, floor), '对上 0%，靠扩展词对上')
  // 1/3 ≈ 0.333 达标 → 不挂
  assert.equal(originTag({ baseHits: 1, synHits: 0, queryTermN: 3 }, floor), '')
  // 无查询词 → 不挂
  assert.equal(originTag({ baseHits: 0, synHits: 0, queryTermN: 0 }, floor), '')
})

test('list 预算耗尽：截断时出口补截断提示（Y8）', () => {
  const { db, close } = openDb(join(tmp, 'a8c.db'))
  try {
    seed(db)
    const tight = new BudgetTracker({ ...DEFAULTS.budget, list: 10 })
    const res = runAction(db, 'list', {}, tight)
    assert.ok(res.ok)
    assert.match(res.text, /已按预算截断/)
  } finally {
    close()
  }
})

test('find 空库：提示还没有归档条目，不报规模日期范围', () => {
  const { db, close } = openDb(join(tmp, 'a9.db'))
  try {
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'find', { query: '随便查查' }, budget)
    assert.ok(res.ok)
    assert.equal(res.hits.length, 0)
    assert.match(res.text, /库内无归档/)
  } finally {
    close()
  }
})

test('find 有命中：结果末尾也挂库规模行，避免把小库的命中当成全部', () => {
  const { db, close } = openDb(join(tmp, 'a10.db'))
  try {
    seed(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'find', { query: '星图环带' }, budget)
    assert.ok(res.ok)
    assert.ok(res.hits.length > 0)
    assert.match(res.text, /（\d+ 条/)
    assert.match(res.text, /\d{4}-\d{2}-\d{2} ~ \d{4}-\d{2}-\d{2}/)
  } finally {
    close()
  }
})

test('list 有命中：目录末尾也挂库规模行', () => {
  const { db, close } = openDb(join(tmp, 'a11.db'))
  try {
    seed(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', {}, budget)
    assert.ok(res.ok)
    assert.match(res.text, /（\d+ 条/)
    assert.match(res.text, /\d{4}-\d{2}-\d{2} ~ \d{4}-\d{2}-\d{2}/)
  } finally {
    close()
  }
})

test('state 不传 entry：回当前作用域总览规模，不再报「需要 entry」', () => {
  const { db, close } = openDb(join(tmp, 'a12.db'))
  try {
    seed(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'state', {}, budget)
    assert.ok(res.ok)
    assert.match(res.text, /（\d+ 条/)
    assert.match(res.text, /\d{4}-\d{2}-\d{2} ~ \d{4}-\d{2}-\d{2}/)
  } finally {
    close()
  }
})

test('state 无 entry 空库：提示还没有归档条目', () => {
  const { db, close } = openDb(join(tmp, 'a13.db'))
  try {
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'state', {}, budget)
    assert.ok(res.ok)
    assert.match(res.text, /库内无归档/)
  } finally {
    close()
  }
})

test('find 命中：摘录取本条正文，不串用同帧首句（身份 / 内容不错位）', () => {
  const { db, close } = openDb(join(tmp, 'a14.db'))
  try {
    ingestSession(db, buildSession('session-C', '阿尔法伽马首句提问', '贝塔德尔塔回复内容'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'find', { query: '贝塔德尔塔' }, budget)
    assert.ok(res.ok)
    assert.ok(res.hits.length > 0)
    assert.match(res.text, /贝塔德尔塔/)
    assert.doesNotMatch(res.text, /阿尔法伽马/)
  } finally {
    close()
  }
})

test('read：只给数字 seq + session 可回退查到条目', () => {
  const { db, close } = openDb(join(tmp, 'a15.db'))
  try {
    seed(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'read', { entry: '2', session: 'session-A' }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /星图的环带结构/)
  } finally {
    close()
  }
})

test('read 默认只出本条：不带相邻轮，并附 around 展开提示', () => {
  const { db, close } = openDb(join(tmp, 'a16.db'))
  try {
    ingestSession(db, buildMultiTurn('session-M', [
      { user: '第一轮说的门轴位置', assistant: '第一轮回复门外半扇' },
      { user: '第二轮说的环带结构', assistant: '第二轮回复内外两层' },
      { user: '第三轮说的材料厚度', assistant: '第三轮回复玻璃加厚' },
    ]))
    const entryId = db.prepare(
      "SELECT entryId FROM entries WHERE sessionId='session-M' AND role='inbound' ORDER BY seq ASC",
    ).all()[1].entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'read', { entry: entryId }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /第二轮说的环带结构/)
    assert.doesNotMatch(res.text, /第一轮说的门轴位置/)
    assert.doesNotMatch(res.text, /第三轮说的材料厚度/)
    assert.match(res.text, /around/)
  } finally {
    close()
  }
})

test('read around:2：跨帧取前后各一轮，每轮带整轮正文并标轮边界', () => {
  const { db, close } = openDb(join(tmp, 'a17.db'))
  try {
    ingestSession(db, buildMultiTurn('session-N', [
      { user: '前轮用户问句', assistant: '前轮模型回答' },
      { user: '本轮用户问句', assistant: '本轮模型回答' },
      { user: '后轮用户问句', assistant: '后轮模型回答' },
    ]))
    const entryId = db.prepare(
      "SELECT entryId FROM entries WHERE sessionId='session-N' AND role='inbound' ORDER BY seq ASC",
    ).all()[1].entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'read', { entry: entryId, around: 2 }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /【上一轮】/)
    assert.match(res.text, /【本轮】/)
    assert.match(res.text, /【下一轮】/)
    assert.match(res.text, /前轮用户问句/)
    assert.match(res.text, /前轮模型回答/)
    assert.match(res.text, /本轮用户问句/)
    assert.match(res.text, /本轮模型回答/)
    assert.match(res.text, /后轮用户问句/)
    assert.match(res.text, /后轮模型回答/)
    assert.match(res.text, /▶/)
  } finally {
    close()
  }
})

test('read around:1：只带上一轮，不带下一轮', () => {
  const { db, close } = openDb(join(tmp, 'a17b.db'))
  try {
    ingestSession(db, buildMultiTurn('session-N1', [
      { user: '前轮用户问句', assistant: '前轮模型回答' },
      { user: '本轮用户问句', assistant: '本轮模型回答' },
      { user: '后轮用户问句', assistant: '后轮模型回答' },
    ]))
    const entryId = db.prepare(
      "SELECT entryId FROM entries WHERE sessionId='session-N1' AND role='inbound' ORDER BY seq ASC",
    ).all()[1].entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'read', { entry: entryId, around: 1 }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /【上一轮】/)
    assert.match(res.text, /前轮用户问句/)
    assert.doesNotMatch(res.text, /【下一轮】/)
    assert.doesNotMatch(res.text, /后轮用户问句/)
  } finally {
    close()
  }
})

test('read around:-1：只带下一轮，不上一轮', () => {
  const { db, close } = openDb(join(tmp, 'a17c.db'))
  try {
    ingestSession(db, buildMultiTurn('session-N2', [
      { user: '前轮用户问句', assistant: '前轮模型回答' },
      { user: '本轮用户问句', assistant: '本轮模型回答' },
      { user: '后轮用户问句', assistant: '后轮模型回答' },
    ]))
    const entryId = db.prepare(
      "SELECT entryId FROM entries WHERE sessionId='session-N2' AND role='inbound' ORDER BY seq ASC",
    ).all()[1].entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'read', { entry: entryId, around: -1 }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /【下一轮】/)
    assert.match(res.text, /后轮用户问句/)
    assert.doesNotMatch(res.text, /【上一轮】/)
    assert.doesNotMatch(res.text, /前轮用户问句/)
  } finally {
    close()
  }
})

test('read 同帧超条数：每轮先给 2 条，超出标「还有 N 条」', () => {
  const { db, close } = openDb(join(tmp, 'a17d.db'))
  try {
    const text = [
      line({ type: 'session', id: 'session-Multi', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第一条主人问句' }] } }),
      line({ type: 'assistant/message', seq: 3, time: TS + 2000, data: { turn: 1, message: { content: [{ type: 'text', text: '第一条模型回复' }] } } }),
      line({ type: 'assistant/message', seq: 4, time: TS + 3000, data: { turn: 1, message: { content: [{ type: 'text', text: '第三条模型回复' }] } } }),
    ].join('\n')
    ingestSession(db, parseSession(text, { id: 'session-Multi' }))
    const entryId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-Multi' AND role='inbound'").get().entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'read', { entry: entryId, around: 2 }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /第一条主人问句/)
    assert.match(res.text, /第一条模型回复/)
    assert.doesNotMatch(res.text, /第三条模型回复/)
    assert.match(res.text, /本轮还有 1 条/)
  } finally {
    close()
  }
})

test('read 单轮会话：无相邻轮，不附 around:1 提示', () => {
  const { db, close } = openDb(join(tmp, 'a18.db'))
  try {
    seed(db)
    const entryId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-A' AND role='inbound'").get().entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'read', { entry: entryId }, budget)
    assert.ok(res.ok)
    assert.doesNotMatch(res.text, /around:1/)
  } finally {
    close()
  }
})

function seedTwoScope(db) {
  ingestSession(db, buildSession('scope-A', '星图环带结构讨论', '环带分内外两层。', 'C:/x'))
  ingestSession(db, buildSession('scope-B', '午饭吃了米饭青菜', '米饭配青菜。', 'C:/y'))
}

/** assistant 只带 reasoning、无正文：落一条思考空壳；user 问句仍是正文 inbound。 */
function buildShellSession(id, userText, cwd) {
  const text = [
    line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message', seq: 2, time: TS + 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: userText }] },
    }),
    line({
      type: 'assistant/message', seq: 3, time: TS + 2000,
      data: { turn: 1, message: { content: [{ type: 'reasoning', text: '斟酌了一下措辞，倾向先确认需求。' }] } },
    }),
  ].join('\n')
  return parseSession(text, { id })
}

test('规模行：有命中 list 不铺隔壁；state 总览仍列出隔壁条数', () => {
  const { db, close } = openDb(join(tmp, 'b1.db'))
  try {
    seedTwoScope(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', { cwd: 'C:/x' }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /（2 条/)
    assert.doesNotMatch(res.text, /隔壁/)
    const st = runAction(db, 'state', { cwd: 'C:/x' }, budget)
    assert.match(st.text, /隔壁 2 条，不参与检索/)
  } finally {
    close()
  }
})

test('规模行：同工作区被 session 收窄的条目不算隔壁，不出现隔壁附注', () => {
  const { db, close } = openDb(join(tmp, 'b1b.db'))
  try {
    seed(db) // session-A / session-B 同在 C:/x
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', { session: 'session-A' }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /（2 条/)
    assert.doesNotMatch(res.text, /隔壁/)
  } finally {
    close()
  }
})

test('规模行：allWorkspaces 跨区时不出现隔壁附注', () => {
  const { db, close } = openDb(join(tmp, 'b2.db'))
  try {
    seedTwoScope(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', { allWorkspaces: true }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /（4 条/)
    assert.doesNotMatch(res.text, /隔壁/)
  } finally {
    close()
  }
})

test('规模行：当前作用域为空但全库有归档时，仍标出隔壁条数，不静默当成没有', () => {
  const { db, close } = openDb(join(tmp, 'b3.db'))
  try {
    seedTwoScope(db)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', { cwd: 'C:/zz' }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /本目录无归档/)
    assert.match(res.text, /隔壁 4 条，不参与检索/)
  } finally {
    close()
  }
})

test('规模行：隔壁计数双列正文与思考空壳，壳不混进正文', () => {
  const { db, close } = openDb(join(tmp, 'b4.db'))
  try {
    ingestSession(db, buildSession('scope-A', '星图环带结构讨论', '环带分内外两层。', 'C:/x'))
    ingestSession(db, buildSession('scope-B', '午饭吃了米饭青菜', '米饭配青菜。', 'C:/y'))
    ingestSession(db, buildShellSession('scope-B-shell', '隔壁只思考没正文的问句', 'C:/y'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', { cwd: 'C:/x' }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /（2 条/)
    assert.doesNotMatch(res.text, /隔壁/)
    // 隔壁 C:/y：正常会话 2 正文 + 壳会话 user 1 正文 + assistant 1 壳 → 正文 3、壳 1、总数 4；双列只在 state 总览展开
    const st = runAction(db, 'state', { cwd: 'C:/x' }, budget)
    assert.match(st.text, /隔壁 4 条（正文 3 \/ 壳 1），不参与检索/)
  } finally {
    close()
  }
})

test('list 同帧多条：摘录取本条正文，不串用帧首句', () => {
  const { db, close } = openDb(join(tmp, 'a19.db'))
  try {
    ingestSession(db, buildSession('session-C', '阿尔法主人首句提问', '贝塔模型回答内容'))
    const modelId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-C' AND role='outbound'").get().entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', {}, budget)
    assert.ok(res.ok)
    const modelLine = res.text.split('\n').find((l) => l.includes(modelId))
    assert.ok(modelLine, 'model 条目应出现在 list')
    assert.match(modelLine, /贝塔模型回答内容/)
    assert.doesNotMatch(modelLine, /阿尔法主人首句提问/)
  } finally {
    close()
  }
})

function buildThinkingMulti(id, turns) {
  const lines = [line({ type: 'session', id, createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} })]
  let seq = 1
  turns.forEach((t, i) => {
    const turn = i + 1
    lines.push(line({ type: 'turn/start', seq: seq++, time: TS + i * 3000, data: { turn } }))
    lines.push(line({
      type: 'user/message', seq: seq++, time: TS + i * 3000 + 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: t.user }] },
    }))
    lines.push(line({
      type: 'assistant/message', seq: seq++, time: TS + i * 3000 + 2000,
      data: { turn, message: { content: [{ type: 'reasoning', text: `思考${turn}` }, { type: 'text', text: t.assistant }] } },
    }))
  })
  return parseSession(lines.join('\n'), { id })
}

test('list 行标记：相邻轮 ↑↓ 与思考块 思', () => {
  const { db, close } = openDb(join(tmp, 'c1.db'))
  try {
    ingestSession(db, buildThinkingMulti('session-T', [
      { user: '第一轮门轴位置', assistant: '第一轮门外半扇' },
      { user: '第二轮环带结构', assistant: '第二轮内外两层' },
      { user: '第三轮材料厚度', assistant: '第三轮玻璃加厚' },
    ]))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', {}, budget)
    assert.ok(res.ok)
    const inbound = db
      .prepare("SELECT entryId FROM entries WHERE sessionId='session-T' AND role='inbound' ORDER BY seq ASC")
      .all()
    const lineOf = (id) => res.text.split('\n').find((l) => l.includes(id))
    // 首帧：只有下一轮；中帧：前后都有；末帧：只有上一轮。
    assert.match(lineOf(inbound[0].entryId), /↓/)
    assert.doesNotMatch(lineOf(inbound[0].entryId), /↑/)
    assert.match(lineOf(inbound[1].entryId), /↑↓/)
    assert.match(lineOf(inbound[2].entryId), /↑/)
    assert.doesNotMatch(lineOf(inbound[2].entryId), /↓/)
    // assistant 正文行带思考块标记。
    const outbound = db
      .prepare("SELECT entryId FROM entries WHERE sessionId='session-T' AND role='outbound' ORDER BY seq ASC")
      .all()
    assert.match(lineOf(outbound[0].entryId), /思/)
  } finally {
    close()
  }
})

function buildSameTurn(id, texts, cwd = 'C:/x') {
  const lines = [line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} })]
  let seq = 1
  lines.push(line({ type: 'turn/start', seq: seq++, time: TS, data: { turn: 1 } }))
  texts.forEach((t, i) => {
    lines.push(line({
      type: 'user/message', seq: seq++, time: TS + i * 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: t }] },
    }))
  })
  lines.push(line({
    type: 'assistant/message', seq: seq++, time: TS + 3000,
    data: { turn: 1, message: { content: [{ type: 'text', text: '统一回复' }] } },
  }))
  return parseSession(lines.join('\n'), { id })
}

function buildSameTurnAssistant(id, texts, cwd = 'C:/x') {
  const lines = [line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} })]
  let seq = 1
  lines.push(line({ type: 'turn/start', seq: seq++, time: TS, data: { turn: 1 } }))
  lines.push(line({
    type: 'user/message', seq: seq++, time: TS + 500,
    data: { source: { kind: 'user' }, content: [{ type: 'text', text: '主人一句提问' }] },
  }))
  texts.forEach((t, i) => {
    lines.push(line({
      type: 'assistant/message', seq: seq++, time: TS + 1000 + i * 1000,
      data: { turn: 1, message: { content: [{ type: 'text', text: t }] } },
    }))
  })
  return parseSession(lines.join('\n'), { id })
}

test('list 同轮多条：各自成行；Y5 后行内不再挂轮×N 标记', () => {
  const { db, close } = openDb(join(tmp, 'c2.db'))
  try {
    ingestSession(db, buildSameTurn('session-S', ['门轴在左侧', '把手是铜的']))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', {}, budget)
    assert.ok(res.ok)
    const inbound = db
      .prepare("SELECT entryId FROM entries WHERE sessionId='session-S' AND role='inbound' ORDER BY seq ASC")
      .all()
    assert.equal(inbound.length, 2)
    const lineOf = (id) => res.text.split('\n').find((l) => l.includes(id))
    // 同轮多条仍各自成行；轮数标记已从行内收掉（Y5），只留思 / ↑↓。
    assert.ok(lineOf(inbound[0].entryId))
    assert.ok(lineOf(inbound[1].entryId))
    assert.doesNotMatch(res.text, /轮×/)
  } finally {
    close()
  }
})

function buildDupSession(id, dupText, reply, cwd = 'C:/x') {
  const lines = [
    line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message', seq: 2, time: TS + 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: dupText }] },
    }),
    line({
      type: 'user/message', seq: 3, time: TS + 1500,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: dupText }] },
    }),
    line({
      type: 'assistant/message', seq: 4, time: TS + 2000,
      data: { turn: 1, message: { content: [{ type: 'text', text: reply }] } },
    }),
  ]
  return parseSession(lines.join('\n'), { id })
}

test('find 同簇折叠：完全重复只显最高分代表一条；Y5 后行内不标同簇×N', () => {
  const { db, close } = openDb(join(tmp, 'c3.db'))
  try {
    ingestSession(db, buildDupSession('session-D', '星图环带双层结构', '回复一句不相干的话'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'find', { query: '环带双层' }, budget)
    assert.ok(res.ok)
    assert.equal(res.hits.length, 1)
    assert.doesNotMatch(res.text, /同簇×/)
  } finally {
    close()
  }
})

test('list 同簇折叠：重复正文只显最新代表一条，不占两行', () => {
  const { db, close } = openDb(join(tmp, 'c4.db'))
  try {
    ingestSession(db, buildDupSession('session-E', '星图环带双层结构', '回复一句不相干的话'))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', {}, budget)
    assert.ok(res.ok)
    const inbound = db.prepare("SELECT entryId FROM entries WHERE role='inbound'").all()
    assert.equal(inbound.length, 2)
    const shown = res.text.split('\n').filter((l) => inbound.some((x) => l.includes(x.entryId)))
    assert.equal(shown.length, 1)
    assert.doesNotMatch(shown[0], /同簇×/)
  } finally {
    close()
  }
})

function buildToolSession(id, cwd = 'C:/x') {
  const lines = [
    line({ type: 'session', id, createdAt: TS, cwd, agentPreset: 'desktop', data: {} }),
    line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
    line({
      type: 'user/message', seq: 2, time: TS + 1000,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '帮我翻一下上次的环带记忆' }] },
    }),
    line({ type: 'tool/call', seq: 3, time: TS + 1100, data: { callId: 'c1', name: 'her_xinhai_find' } }),
    line({
      type: 'tool/result', seq: 4, time: TS + 1200,
      data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '命中三条环带记录' }] } },
    }),
    line({ type: 'tool/call', seq: 5, time: TS + 1300, data: { callId: 'c2', name: 'her_xinhai_collect' } }),
    line({
      type: 'tool/result', seq: 6, time: TS + 1400,
      data: { message: { toolCallId: 'c2', isError: true, content: [{ type: 'text', text: '采集超时' }] } },
    }),
    line({
      type: 'assistant/message', seq: 7, time: TS + 2000,
      data: { turn: 1, message: { content: [{ type: 'text', text: '环带的事我记起来了' }] } },
    }),
  ]
  return parseSession(lines.join('\n'), { id })
}

test('read：本轮块尾补一行工具痕迹（成功 / 出错 / 结果字数）', () => {
  const { db, close } = openDb(join(tmp, 'c5.db'))
  try {
    ingestSession(db, buildToolSession('session-T'))
    const entryId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-T' AND role='inbound'").get().entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'read', { entry: entryId }, budget)
    assert.ok(res.ok)
    assert.match(res.text, /本轮工具：/)
    assert.match(res.text, /her_xinhai_find，结果 \d+ 字/)
    assert.match(res.text, /her_xinhai_collect（出错/)
  } finally {
    close()
  }
})

test('read：本轮没调工具时不挂工具痕迹行', () => {
  const { db, close } = openDb(join(tmp, 'c6.db'))
  try {
    seed(db)
    const entryId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-A' AND role='inbound'").get().entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'read', { entry: entryId }, budget)
    assert.doesNotMatch(res.text, /本轮工具：/)
  } finally {
    close()
  }
})

test('展示开关 markersEnabled 关：list 行内不带 ↑↓ / 思 / 轮× / 同簇×', () => {
  const { db, close } = openDb(join(tmp, 'c7.db'))
  try {
    ingestSession(db, buildThinkingMulti('session-MK', [
      { user: '第一轮门轴位置', assistant: '第一轮门外半扇' },
      { user: '第二轮环带结构', assistant: '第二轮内外两层' },
    ]))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', {}, budget, { features: DEFAULTS.features })
    assert.ok(res.ok)
    assert.doesNotMatch(res.text, /↑|↓|思|轮×|同簇×/)
  } finally {
    close()
  }
})

test('展示开关 markersEnabled 单项开：行内恢复相邻轮 / 思考标记', () => {
  const { db, close } = openDb(join(tmp, 'c8.db'))
  try {
    ingestSession(db, buildThinkingMulti('session-MO', [
      { user: '第一轮门轴位置', assistant: '第一轮门外半扇' },
      { user: '第二轮环带结构', assistant: '第二轮内外两层' },
    ]))
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'list', {}, budget, { features: { ...DEFAULTS.features, markersEnabled: true } })
    assert.ok(res.ok)
    assert.match(res.text, /↓/)
    assert.match(res.text, /思/)
  } finally {
    close()
  }
})

test('read 时效注：markersEnabled 开仅 model 行挂当时回复标注；owner 行与开关关不挂', () => {
  const { db, close } = openDb(join(tmp, 'stamp.db'))
  try {
    ingestSession(db, buildSession('session-ST', '主人提问句', '模型回答句'))
    const modelId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-ST' AND role='outbound'").get().entryId
    const ownerId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-ST' AND role='inbound'").get().entryId
    const on = new BudgetTracker(DEFAULTS.budget)
    const resOn = runAction(db, 'read', { entry: modelId, around: 1 }, on, { features: { ...DEFAULTS.features, markersEnabled: true } })
    const modelLine = resOn.text.split('\n').find((l) => l.includes(modelId))
    const ownerLine = resOn.text.split('\n').find((l) => l.includes(ownerId))
    assert.ok(modelLine, 'model 行应在 read 展开里')
    assert.match(modelLine, /当时的回复，不代表仍成立；结论以当前为准/)
    assert.ok(ownerLine, 'owner 行应在本轮展开里')
    assert.doesNotMatch(ownerLine, /当时的回复/)
    const off = new BudgetTracker(DEFAULTS.budget)
    const resOff = runAction(db, 'read', { entry: modelId }, off, { features: DEFAULTS.features })
    assert.doesNotMatch(resOff.text, /当时的回复/)
  } finally {
    close()
  }
})

test('read 时效注：同轮多条 model 只第一条挂注，后续不重复', () => {
  const { db, close } = openDb(join(tmp, 'stamp-dedup.db'))
  try {
    ingestSession(db, buildSameTurnAssistant('session-SD', ['模型第一段回复', '模型第二段回复']))
    const outbound = db
      .prepare("SELECT entryId FROM entries WHERE sessionId='session-SD' AND role='outbound' ORDER BY seq ASC")
      .all()
    assert.equal(outbound.length, 2)
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(
      db, 'read', { entry: outbound[0].entryId, around: 1 }, budget,
      { features: { ...DEFAULTS.features, markersEnabled: true }, budget: { readPerTurn: 5 } },
    )
    const lineOf = (id) => res.text.split('\n').find((l) => l.includes(id))
    const first = lineOf(outbound[0].entryId)
    const second = lineOf(outbound[1].entryId)
    assert.ok(first && second, '两条 model 都应在本轮展开里')
    assert.match(first, /当时的回复，不代表仍成立；结论以当前为准/)
    assert.doesNotMatch(second, /当时的回复/)
    assert.equal((res.text.match(/当时的回复/g) || []).length, 1)
  } finally {
    close()
  }
})

test('展示开关 toolTraceLineEnabled 关：read 不挂本轮工具痕迹行', () => {
  const { db, close } = openDb(join(tmp, 'c9.db'))
  try {
    ingestSession(db, buildToolSession('session-TL'))
    const entryId = db.prepare("SELECT entryId FROM entries WHERE sessionId='session-TL' AND role='inbound'").get().entryId
    const budget = new BudgetTracker(DEFAULTS.budget)
    const res = runAction(db, 'read', { entry: entryId }, budget, { features: DEFAULTS.features })
    assert.ok(res.ok)
    assert.doesNotMatch(res.text, /本轮工具：/)
  } finally {
    close()
  }
})

test('read / state：跨工作区目录的条目读不到，不串隔壁归档', () => {
  const { db, close } = openDb(join(tmp, 'b5.db'))
  try {
    seedTwoScope(db)
    // scope-B 属 C:/y，在 C:/x 作用域内应落空。
    const bId = db.prepare("SELECT entryId FROM entries WHERE sessionId='scope-B'").get().entryId
    const readX = runAction(db, 'read', { entry: bId, cwd: 'C:/x' }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(readX.ok, false)
    const stateX = runAction(db, 'state', { entry: bId, cwd: 'C:/x' }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(stateX.ok, false)
    // 传同目录能读到；不传目录（跨区降级）仍可读。
    const readY = runAction(db, 'read', { entry: bId, cwd: 'C:/y' }, new BudgetTracker(DEFAULTS.budget))
    assert.ok(readY.ok)
    const readAny = runAction(db, 'read', { entry: bId }, new BudgetTracker(DEFAULTS.budget))
    assert.ok(readAny.ok)
  } finally {
    close()
  }
})

test('read：桥接信封只出口剥壳原话，抬头 / 说话人前缀 / 指令壳不进 read 正文', () => {
  const { db, close } = openDb(join(tmp, 'a-env.db'))
  try {
    const envelope = [
      '## 这次', '## 群里有人跟你说话',
      '（这是外部群聊，不是他私下跟你说话。这里的话不算"他来找过你"。）',
      '阿林在群里说：', '能听到吗',
      '回一句给群里。回完了用 growth_commit 记下来——不回也不记，也可以。',
    ].join('\n')
    const text = [
      line({ type: 'session', id: 'session-env', createdAt: TS, cwd: 'C:/x', agentPreset: 'desktop', data: {} }),
      line({ type: 'turn/start', seq: 1, time: TS, data: { turn: 1 } }),
      line({ type: 'user/message', seq: 2, time: TS + 1000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: envelope }] } }),
    ].join('\n')
    writeSession(db, parseSession(text, { id: 'session-env' }))
    const entryId = db.prepare("SELECT entryId FROM entries WHERE role='inbound'").get().entryId
    const res = runAction(db, 'read', { entry: entryId }, new BudgetTracker(DEFAULTS.budget))
    assert.ok(res.ok)
    assert.match(res.text, /能听到吗/)
    assert.doesNotMatch(res.text, /## 这次|外部群聊|growth_commit|回一句给群里|阿林在群里说/)
  } finally {
    close()
  }
})

test('P2-9 证据标注与行内标记解耦：弱证据 / 来路句走 evidenceTagEnabled，verdict 结论行不挂开关', () => {
  const { db, close } = openDb(join(tmp, 'p2-9.db'))
  try {
    seed(db)
    // markers 开、证据标注关：行内小标记通道独立，弱证据标 / 覆盖率来路句不挂。
    const eoff = runAction(
      db, 'find', { query: '环带' }, new BudgetTracker(DEFAULTS.budget),
      { features: { ...DEFAULTS.features, markersEnabled: true, evidenceTagEnabled: false } },
    )
    assert.ok(eoff.ok)
    assert.doesNotMatch(eoff.text, /勉强对|对上 \d+%|靠扩展词/)

    // 两开关都关：结论 verdict 行仍在，不被标注开关连带消失。
    const bothOff = runAction(db, 'find', { query: '环带' }, new BudgetTracker(DEFAULTS.budget), { features: DEFAULTS.features })
    assert.match(bothOff.text, /只有一条够上，无旁证|多条接近|首条突出|没对上大半/)
    assert.doesNotMatch(bothOff.text, /勉强对|对上 \d+%|靠扩展词/)
  } finally {
    close()
  }
})

test('T-18 clipAround：锚点在深处时围绕锚点取片段并带前置省略号；找不到 / 空锚点退化从头截', () => {
  const anchor = '关键锚点词'
  const text = '前'.repeat(80) + anchor + '后'.repeat(80)
  const around = clipAround(text, 60, [anchor])
  assert.ok(around.includes(anchor), '片段应保住命中锚点')
  assert.ok(around.startsWith('…'), '锚点不在开头时应带前置省略号')

  const miss = clipAround(text, 60, ['不存在词'])
  assert.ok(miss.startsWith('前'), '锚点找不到时退化从头截')
  assert.ok(!miss.includes(anchor), '从头截的短窗口看不到深处锚点')

  const empty = clipAround(text, 60, [])
  assert.ok(empty.startsWith('前'), '空锚点退化为从头截')
})

test('T-12 review-queue：列未复核高风险条目；已复核被滤；review-done 回写标记；tool 通道拦、不存在条目拒', () => {
  const { db, close } = openDb(join(tmp, 'review.db'))
  try {
    seed(db)
    const rows = db.prepare('SELECT entryId FROM entries ORDER BY seq').all()
    const [pending, done] = rows
    db.prepare('UPDATE entries SET tags=? WHERE entryId=?')
      .run(JSON.stringify({ risk: ['source'] }), pending.entryId)
    db.prepare('UPDATE entries SET tags=? WHERE entryId=?')
      .run(JSON.stringify({ risk: ['attribution'], reviewed: true, reviewedAt: Date.now() }), done.entryId)

    const queue = runAction(db, 'review-queue', {}, new BudgetTracker(DEFAULTS.budget))
    assert.ok(queue.ok)
    assert.match(queue.text, /风险:外部\/转述来源/)
    assert.ok(!queue.text.includes(done.entryId), '已复核条目不应出现在待审队列')

    const doneRes = runAction(db, 'review-done', { entry: pending.entryId }, new BudgetTracker(DEFAULTS.budget))
    assert.ok(doneRes.ok)
    const after = db.prepare('SELECT tags FROM entries WHERE entryId=?').get(pending.entryId)
    assert.equal(JSON.parse(after.tags).reviewed, true)

    const empty = runAction(db, 'review-queue', {}, new BudgetTracker(DEFAULTS.budget))
    assert.match(empty.text, /没有待复核的高风险条目/)

    const nope = runAction(db, 'review-done', { entry: 'nope:9' }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(nope.ok, false)

    const tool = runAction(db, 'review-queue', { __channel: 'tool' }, new BudgetTracker(DEFAULTS.budget))
    assert.equal(tool.ok, false)
  } finally {
    close()
  }
})

test('T-30 state 同步行：空库不挂同步行；有 pending / failed 挂计数与最近一批状态', () => {
  const { db, close } = openDb(join(tmp, 'sync.db'))
  try {
    const empty = runAction(db, 'state', {}, new BudgetTracker(DEFAULTS.budget))
    assert.ok(empty.ok)
    assert.doesNotMatch(empty.text, /同步：/)

    const now = Date.now()
    const insert = db.prepare(
      `INSERT INTO ingest_batches(batchId,sessionId,status,reason,size,lineCount,createdAt,updatedAt)
         VALUES(?,?,?,?,?,?,?,?)`,
    )
    insert.run('b-pending', 'session-x', 'pending', '', 1, 5, now - 60000, now - 60000)
    insert.run('b-failed', 'session-y', 'failed', '读不到文件', 1, 3, now - 1000, now - 1000)

    const mixed = runAction(db, 'state', {}, new BudgetTracker(DEFAULTS.budget))
    assert.match(mixed.text, /同步：最近一批/)
    assert.match(mixed.text, /失败（读不到文件）/)
    assert.match(mixed.text, /待同步 1/)
    assert.match(mixed.text, /失败 1/)
  } finally {
    close()
  }
})
