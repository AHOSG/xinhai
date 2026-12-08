/**
 * gc.test.mjs —— gc 清理 + diag 诊断口单测（批次 5 · N8 / N4 / N5）。
 *
 * 基准钉住：默认 dry-run 不删；真删冷存不连带库条目；withEntries 显式带参才级联删；
 * 自动档不删库条目；diag 只读、不泄 userId；外人侧由 audience-gate 用例拦。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, utimesSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../lib/core/db.js'
import { parseSession } from '../lib/fish/ingest/parse.js'
import { ingestSession } from '../lib/core/store/writer.js'
import { runAction } from '../lib/core/recall/actions.js'
import { search } from '../lib/core/recall/search.js'
import { scanCold, planGc, pruneCold, deleteEntries, diagInfo } from '../lib/core/recall/gc.js'
import { recordRecall } from '../lib/core/recall/recall.js'
import { BudgetTracker } from '../lib/core/recall/budget.js'
import { DEFAULTS, ALL_FEATURES_ON, resolveConfig } from '../lib/core/config.js'

let tmp
let coldDir
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-gc-'))
  coldDir = join(tmp, 'cold')
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const TS = 1733452800000
const DAY = 24 * 60 * 60 * 1000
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

/** 造一份 cold 会话副本；size 字节，mtimeMs  指定目录与文件时间。 */
function makeCold(sid, size, mtimeMs) {
  const dir = join(coldDir, sid)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), Buffer.alloc(size, 'x'))
  writeFileSync(join(dir, 'reasoning.jsonl'), '')
  utimesSync(dir, new Date(mtimeMs), new Date(mtimeMs))
  utimesSync(join(dir, 'session.v4.jsonl.zstd'), new Date(mtimeMs), new Date(mtimeMs))
  utimesSync(join(dir, 'reasoning.jsonl'), new Date(mtimeMs), new Date(mtimeMs))
  return dir
}

function seed(db) {
  ingestSession(db, buildSession('gc-a', '星图环带分内外两层', '内环冷色外环暖色。'))
  ingestSession(db, buildSession('gc-b', '午饭吃了米饭青菜', '米饭配清淡青菜。'))
}

const budget = () => new BudgetTracker(DEFAULTS.budget)
const cfg = (dbPath) => ({
  paths: { cold: coldDir, db: dbPath ?? join(tmp, 'frames.db'), root: tmp, fishRoot: tmp, dshHome: tmp, logs: join(tmp, 'logs') },
  features: ALL_FEATURES_ON,
})

test('配置：autoCollect.gc 默认全关 / 阈值 0；覆盖归一生效', () => {
  const base = resolveConfig({}).autoCollect.gc
  assert.equal(base.autoGcEnabled, false)
  assert.equal(base.gcMaxBytesMb, 0)
  assert.equal(base.gcOlderDays, 0)
  const on = resolveConfig({ autoCollect: { gc: { autoGcEnabled: 'true', gcMaxBytesMb: 200, gcOlderDays: 30 } } }).autoCollect.gc
  assert.equal(on.autoGcEnabled, true)
  assert.equal(on.gcMaxBytesMb, 200)
  assert.equal(on.gcOlderDays, 30)
  const bad = resolveConfig({ autoCollect: { gc: { gcMaxBytesMb: 'abc' } } }).autoCollect.gc
  assert.equal(bad.gcMaxBytesMb, 0)
})

test('dry-run：不删任何 cold 副本 / 库条目，只出预览与提醒', () => {
  const { db, close } = openDb(join(tmp, 'dry.db'))
  try {
    seed(db)
    const old = Date.now() - 30 * DAY
    const dirA = makeCold('gc-a', 64 * 1024, old)
    const dirB = makeCold('gc-b', 64 * 1024, old)

    const res = runAction(db, 'gc', {}, budget(), cfg(join(tmp, 'dry.db')))
    assert.ok(res.ok)
    assert.match(res.text, /预览清理：/)
    assert.match(res.text, /gc-a/)
    assert.match(res.text, /gc-b/)
    assert.match(res.text, /冷存删除后旧条目仍在库内/)
    assert.ok(existsSync(dirA), 'dry-run 不应删 cold 目录')
    assert.ok(existsSync(dirB))
    const left = db.prepare('SELECT COUNT(*) c FROM entries WHERE sessionId IN (?,?)').get('gc-a', 'gc-b').c
    assert.equal(Number(left), 4, 'dry-run 不动库条目')
  } finally {
    close()
    rmSync(coldDir, { recursive: true, force: true })
  }
})

test('真删冷存：confirm:true 删 cold 目录，库条目保留并挂提醒', () => {
  const { db, close } = openDb(join(tmp, 'prune.db'))
  try {
    seed(db)
    const old = Date.now() - 30 * DAY
    const dirA = makeCold('gc-a', 64 * 1024, old)
    const dirB = makeCold('gc-b', 64 * 1024, Date.now())

    const res = runAction(db, 'gc', { confirm: true, olderThan: 1 }, budget(), cfg(join(tmp, 'prune.db')))
    assert.ok(res.ok)
    assert.match(res.text, /已清冷存 1 份/)
    assert.match(res.text, /冷存删除后旧条目仍在库内/)
    assert.ok(!existsSync(dirA), '旧会话 cold 应已删')
    assert.ok(existsSync(dirB), '新近会话 cold 保留')
    const leftA = db.prepare('SELECT COUNT(*) c FROM entries WHERE sessionId=?').get('gc-a').c
    assert.equal(Number(leftA), 2, '未带 withEntries，库条目保留')
  } finally {
    close()
    rmSync(coldDir, { recursive: true, force: true })
  }
})

test('olderThan：只清早于 cutoff 的会话，新近会话保留', () => {
  const { db, close } = openDb(join(tmp, 'older.db'))
  try {
    seed(db)
    const dirA = makeCold('gc-a', 32 * 1024, Date.now() - 30 * DAY)
    const dirB = makeCold('gc-b', 32 * 1024, Date.now())
    const res = runAction(db, 'gc', { confirm: true, olderThan: 1 }, budget(), cfg(join(tmp, 'older.db')))
    assert.ok(res.ok)
    assert.ok(!existsSync(dirA), '旧会话 cold 应已删')
    assert.ok(existsSync(dirB), '新近会话 cold 保留')
    const bStill = db.prepare('SELECT COUNT(*) c FROM entries WHERE sessionId=?').get('gc-b').c
    assert.equal(Number(bStill), 2)
  } finally {
    close()
    rmSync(coldDir, { recursive: true, force: true })
  }
})

test('maxBytesMb：超阈值从最旧往上删到线以下，较新的保留', () => {
  const { db, close } = openDb(join(tmp, 'size.db'))
  try {
    seed(db)
    const dirOld = makeCold('gc-old', 60 * 1024, Date.now() - 30 * DAY)
    const dirNew = makeCold('gc-new', 10 * 1024, Date.now() - 2 * DAY)
    const res = runAction(db, 'gc', { confirm: true, maxBytesMb: 0.05 }, budget(), cfg(join(tmp, 'size.db')))
    assert.ok(res.ok)
    assert.ok(!existsSync(dirOld), '最旧会话应先被删')
    assert.ok(existsSync(dirNew), '较新会话保留')
  } finally {
    close()
    rmSync(coldDir, { recursive: true, force: true })
  }
})

test('withEntries：级联删条目及 terms / entities / sidecar / recalls / frames / batches，其他会话不动', () => {
  const { db, close } = openDb(join(tmp, 'cascade.db'))
  try {
    seed(db)
    makeCold('gc-a', 32 * 1024, Date.now() - 30 * DAY)
    makeCold('gc-b', 32 * 1024, Date.now() - 30 * DAY)

    const entryA = db.prepare("SELECT entryId FROM entries WHERE sessionId='gc-a'").all()[0].entryId
    recordRecall(db, 'entry', entryA)

    const res = runAction(db, 'gc', { confirm: true, withEntries: true, session: 'gc-a' }, budget(), cfg(join(tmp, 'cascade.db')))
    assert.ok(res.ok)
    assert.match(res.text, /连带删库条目 \d+ 条（不可恢复）/)

    const left = (sql, ...p) => Number(db.prepare(sql).get(...p).c ?? 0)
    assert.equal(left('SELECT COUNT(*) c FROM entries WHERE sessionId=?', 'gc-a'), 0)
    assert.equal(left('SELECT COUNT(*) c FROM frames WHERE sessionId=?', 'gc-a'), 0)
    assert.equal(left('SELECT COUNT(*) c FROM terms WHERE entryId IN (SELECT entryId FROM entries WHERE sessionId=?)', 'gc-a'), 0)
    assert.equal(left('SELECT COUNT(*) c FROM sidecar WHERE entryId IN (SELECT entryId FROM entries WHERE sessionId=?)', 'gc-a'), 0)
    assert.equal(left('SELECT COUNT(*) c FROM entities WHERE entryId IN (SELECT entryId FROM entries WHERE sessionId=?)', 'gc-a'), 0)
    assert.equal(left('SELECT COUNT(*) c FROM recalls WHERE refType=? AND refId=?', 'entry', entryA), 0)
    assert.equal(left('SELECT COUNT(*) c FROM ingest_batches WHERE sessionId=?', 'gc-a'), 0)
    // gc-b 完整保留。
    assert.equal(left('SELECT COUNT(*) c FROM entries WHERE sessionId=?', 'gc-b'), 2)
  } finally {
    close()
    rmSync(coldDir, { recursive: true, force: true })
  }
})

test('vacuum：连带删条目后按需 VACUUM，出口附收缩行；不带则不挂', () => {
  const { db, close } = openDb(join(tmp, 'vacuum.db'))
  try {
    seed(db)
    makeCold('gc-a', 32 * 1024, Date.now() - 30 * DAY)
    const resVac = runAction(db, 'gc', { confirm: true, withEntries: true, vacuum: true, session: 'gc-a' }, budget(), cfg(join(tmp, 'vacuum.db')))
    assert.match(resVac.text, /已 VACUUM 收缩/)

    makeCold('gc-b', 32 * 1024, Date.now() - 30 * DAY)
    const resPlain = runAction(db, 'gc', { confirm: true, withEntries: true, session: 'gc-b' }, budget(), cfg(join(tmp, 'vacuum.db')))
    assert.doesNotMatch(resPlain.text, /VACUUM/)
  } finally {
    close()
    rmSync(coldDir, { recursive: true, force: true })
  }
})

test('无候选：回「没有符合条件的冷存可清理」，不抛错', () => {
  const { db, close } = openDb(join(tmp, 'empty.db'))
  try {
    seed(db)
    const res = runAction(db, 'gc', {}, budget(), cfg(join(tmp, 'empty.db')))
    assert.ok(res.ok)
    assert.match(res.text, /没有符合条件的冷存可清理/)
  } finally {
    close()
    rmSync(coldDir, { recursive: true, force: true })
  }
})

test('diag：路径 / 库规模 / 开关 / 降级原因字段齐全，不泄 userId', () => {
  const dbPath = join(tmp, 'diag.db')
  const { db, close } = openDb(dbPath)
  try {
    seed(db)
    makeCold('gc-a', 32 * 1024, Date.now())
    const diagCfg = {
      paths: { cold: coldDir, db: dbPath, root: tmp, fishRoot: tmp, dshHome: tmp, logs: join(tmp, 'logs') },
      features: DEFAULTS.features,
    }
    const res = runAction(db, 'diag', {}, budget(), diagCfg)
    assert.ok(res.ok)
    assert.match(res.text, /路径：/)
    assert.match(res.text, /fishRoot 存在/)
    assert.match(res.text, /cold 存在/)
    assert.match(res.text, /库：frames.db/)
    assert.match(res.text, /frames \d+/)
    assert.match(res.text, /entries \d+/)
    assert.match(res.text, /开关：/)
    assert.match(res.text, /recallEnabled: false/)
    assert.match(res.text, /降级原因：无/)
    assert.doesNotMatch(res.text, /userId/)
  } finally {
    close()
    rmSync(coldDir, { recursive: true, force: true })
  }
})

test('diagInfo：库不可读时计数回 0，Node 版本不足进降级原因', () => {
  const info = diagInfo(null, { cold: join(tmp, 'nope') }, { features: DEFAULTS.features, nodeVersion: '20.0.0' })
  assert.equal(info.db.frames, 0)
  assert.equal(info.db.entries, 0)
  assert.ok(info.reasons.some((r) => /Node 版本/.test(r)))
  const ok = diagInfo(null, {}, { nodeVersion: '22.5.0' })
  assert.ok(!ok.reasons.some((r) => /Node 版本/.test(r)))
})

test('planGc：session 单取；日期与大小条件交集；纯函数不改盘', () => {
  const rows = [
    { sessionId: 's-old', size: 60 * 1024, mtimeMs: Date.now() - 30 * DAY, entryCount: 1, frameCount: 1 },
    { sessionId: 's-mid', size: 5 * 1024, mtimeMs: Date.now() - 20 * DAY, entryCount: 1, frameCount: 1 },
    { sessionId: 's-fresh', size: 5 * 1024, mtimeMs: Date.now(), entryCount: 0, frameCount: 0 },
  ]
  const bySession = planGc(rows, null, { session: 's-mid' })
  assert.deepEqual(bySession.candidates.map((r) => r.sessionId), ['s-mid'])
  const byAge = planGc(rows, null, { olderThanDays: 7 })
  assert.deepEqual(byAge.candidates.map((r) => r.sessionId), ['s-old', 's-mid'])
  const bySize = planGc(rows, null, { maxBytesMb: 0.05 })
  assert.deepEqual(bySize.candidates.map((r) => r.sessionId), ['s-old'])
})

test('planGc：总量未超大小阈值候选为空、释放 0；交集档未超线同样不产生候选', () => {
  const rows = [
    { sessionId: 'old1', size: 10 * 1024, mtimeMs: Date.now() - 30 * DAY, entryCount: 0, frameCount: 0 },
    { sessionId: 'fresh1', size: 10 * 1024, mtimeMs: Date.now(), entryCount: 0, frameCount: 0 },
  ]
  const under = planGc(rows, null, { maxBytesMb: 50 })
  assert.deepEqual(under.candidates, [])
  assert.equal(under.releasedBytes, 0)

  // 交集：日期只留旧会话，旧集仍未超大小阈值 → 不整集进清理。
  const inter = planGc(rows, null, { olderThanDays: 7, maxBytesMb: 50 })
  assert.deepEqual(inter.candidates, [])
  assert.equal(inter.releasedBytes, 0)
})

test('planGc：交集档超阈值时，只在日期集内从最旧往上剪', () => {
  const rows = [
    { sessionId: 'old-a', size: 40 * 1024, mtimeMs: Date.now() - 30 * DAY, entryCount: 0, frameCount: 0 },
    { sessionId: 'old-b', size: 40 * 1024, mtimeMs: Date.now() - 20 * DAY, entryCount: 0, frameCount: 0 },
    { sessionId: 'fresh', size: 40 * 1024, mtimeMs: Date.now(), entryCount: 0, frameCount: 0 },
  ]
  const res = planGc(rows, null, { olderThanDays: 7, maxBytesMb: 0.05 })
  assert.deepEqual(res.candidates.map((r) => r.sessionId), ['old-a'])
})

test('P2-13：pruneCold 拒绝越界 sessionId（.. / 绝对路径），不删 cold 目录外内容', () => {
  try {
    makeCold('gc-a', 16 * 1024, Date.now() - 30 * DAY)
    const outside = join(tmp, 'outside')
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(outside, 'keep.txt'), 'do-not-delete')

    const res = pruneCold(coldDir, ['gc-a', '../outside', '/etc/xinhai/escape', '..\\win-escape'])
    assert.deepEqual(res.removed, ['gc-a'])
    assert.deepEqual(res.rejected, ['../outside', '/etc/xinhai/escape', '..\\win-escape'])
    assert.equal(res.missing.length, 0)
    assert.ok(existsSync(join(outside, 'keep.txt')), '目录外诱饵文件不得被删')
    assert.ok(!existsSync(join(coldDir, 'gc-a')), '合法会话 cold 正常删')
  } finally {
    rmSync(coldDir, { recursive: true, force: true })
    rmSync(join(tmp, 'outside'), { recursive: true, force: true })
  }
})

test('delete-entry：dry-run 预览不动库；confirm 后打墓碑清派生、检索不可见；重采不回灌', () => {
  const dbPath = join(tmp, 'tomb.db')
  const { db, close } = openDb(dbPath)
  try {
    ingestSession(db, buildSession('tomb-a', '星图环带分内外两层', '内环冷色。'))
    const entryId = db.prepare("SELECT entryId FROM entries WHERE sessionId='tomb-a' AND role='inbound'").get().entryId
    const count = (sql, ...p) => Number(db.prepare(sql).get(...p).c ?? 0)

    // dry-run：不打墓碑、不清派生，只给不可恢复提醒。
    const preview = runAction(db, 'delete-entry', { entry: entryId }, budget())
    assert.ok(preview.ok)
    assert.match(preview.text, /不可恢复/)
    assert.equal(Number(db.prepare('SELECT tombstone FROM entries WHERE entryId=?').get(entryId).tombstone), 0)
    assert.ok(count('SELECT COUNT(*) c FROM terms WHERE entryId=?', entryId) > 0)

    // tool 通道被管理门拦。
    const tool = runAction(db, 'delete-entry', { entry: entryId, __channel: 'tool' }, budget())
    assert.equal(tool.ok, false)

    // confirm 真删：打墓碑、清派生，条目行保留不物理删。
    const res = runAction(db, 'delete-entry', { entry: entryId, confirm: true }, budget())
    assert.ok(res.ok)
    assert.equal(Number(db.prepare('SELECT tombstone FROM entries WHERE entryId=?').get(entryId).tombstone), 1)
    assert.equal(count('SELECT COUNT(*) c FROM terms WHERE entryId=?', entryId), 0)
    assert.equal(count('SELECT COUNT(*) c FROM trigrams WHERE entryId=?', entryId), 0)
    assert.equal(count('SELECT COUNT(*) c FROM sidecar WHERE entryId=?', entryId), 0)
    assert.equal(count('SELECT COUNT(*) c FROM entities WHERE entryId=?', entryId), 0)
    assert.equal(count('SELECT COUNT(*) c FROM entries WHERE entryId=?', entryId), 1)

    // 检索找不到该条。
    const found = search(db, '环带')
    assert.ok(!found.hits.some((h) => h.entryId === entryId))

    // 重采同会话：墓碑条目不回灌，派生不重插。
    ingestSession(db, buildSession('tomb-a', '星图环带分内外两层', '内环冷色。'))
    assert.equal(Number(db.prepare('SELECT tombstone FROM entries WHERE entryId=?').get(entryId).tombstone), 1)
    assert.equal(count('SELECT COUNT(*) c FROM terms WHERE entryId=?', entryId), 0)

    // 重复删回 already；不存在条目回拒。
    const again = runAction(db, 'delete-entry', { entry: entryId, confirm: true }, budget())
    assert.match(again.text, /已是墓碑/)
    const missing = runAction(db, 'delete-entry', { entry: 'nope:x', confirm: true }, budget())
    assert.equal(missing.ok, false)
  } finally {
    close()
  }
})
