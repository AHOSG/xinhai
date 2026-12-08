/**
 * smoke.test.mjs —— 骨架冒烟：入口能挂载、帧库能建表、工具能调用、库缺失能静默降级。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, name, featFingerprint, timingFingerprint, boundaryFingerprint } from '../lib/fish/index.js'
import { openDb } from '../lib/core/db.js'
import { DEFAULTS, resolveConfig, ALL_FEATURES_ON } from '../lib/core/config.js'

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-smoke-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

function mockCtx() {
  const registered = []
  const ctx = {
    logger: { warn() {}, info() {}, error() {} },
    tools: {
      register(def) {
        registered.push(def)
      },
    },
    _registered: registered,
  }
  return ctx
}

test('插件名与入口导出', () => {
  assert.equal(name, 'fish-xinhai')
})

test('挂载后注册 her_xinhai 工具，execute 返回占位且不抛错', async () => {
  const ctx = mockCtx()
  const app = apply(ctx, { dataDir: join(tmp, 'fish'), features: ALL_FEATURES_ON })

  const def = ctx._registered.find((d) => d.name === 'her_xinhai')
  assert.ok(def, '应注册 her_xinhai')
  assert.ok(typeof def.execute === 'function')

  const out = await def.execute({ action: 'list', limit: 5 })
  assert.equal(out.ok, true)
  assert.ok(out.text.includes('心海'))
  assert.match(out.text, /耗时 \d+ms|耗时 \d+\.\d+s/)
  app.close()
})

test('帧库表已建好', () => {
  const { db, close } = openDb(join(tmp, 'fish', 'frames.db'))
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map((r) => r.name)
  for (const table of [
    'frames',
    'entries',
    'sidecar',
    'entities',
    'terms',
    'recalls',
    'query_log',
    'ingest_batches',
  ]) {
    assert.ok(rows.includes(table), `缺表 ${table}`)
  }
  close()
})

test('库不可用时 execute 静默降级，不抛错', async () => {
  const ctx = mockCtx()
  const app = apply(ctx, {
    openStore: () => {
      throw new Error('boom')
    },
    features: ALL_FEATURES_ON,
  })
  const def = ctx._registered[0]
  const out = await def.execute({ action: 'find', query: '测试' })
  assert.equal(out.ok, false)
  assert.ok(out.note.length > 0)
  app.close()
})

test('resolveConfig：缺项回退默认，合法覆盖生效，非法值回退默认，兼容 xinhai 包裹', () => {
  // 无覆盖：全部取 DEFAULTS。
  const base = resolveConfig({})
  assert.deepEqual(base.budget, DEFAULTS.budget)
  assert.deepEqual(base.recall, DEFAULTS.recall)
  assert.deepEqual(base.relevance, DEFAULTS.relevance)

  // 平铺覆盖：只改给定键，其余保留默认。
  const mixed = resolveConfig({ budget: { find: 999 }, relevance: { minScore: 0.3 } })
  assert.equal(mixed.budget.find, 999)
  assert.equal(mixed.budget.list, DEFAULTS.budget.list)
  assert.equal(mixed.relevance.minScore, 0.3)
  assert.equal(mixed.relevance.satK, DEFAULTS.relevance.satK)

  // 非法值（NaN / 字符串）回退默认。
  const bad = resolveConfig({ budget: { read: 'abc' }, recall: { tauDays: NaN } })
  assert.equal(bad.budget.read, DEFAULTS.budget.read)
  assert.equal(bad.recall.tauDays, DEFAULTS.recall.tauDays)

  // 包一层 xinhai 也能解析。
  const wrapped = resolveConfig({ xinhai: { recall: { tauDays: 7 } } })
  assert.equal(wrapped.recall.tauDays, 7)

  // 嵌套打分参数覆盖：bm25 / fusion / identity 逐项回退默认，非法值回退默认项。
  const tuned = resolveConfig({
    relevance: { bm25: { k1: 2.2 }, fusion: { tag: 0.9 }, identity: { owner: 1.5 } },
  })
  assert.equal(tuned.relevance.bm25.k1, 2.2)
  assert.equal(tuned.relevance.bm25.b, DEFAULTS.relevance.bm25.b)
  assert.equal(tuned.relevance.fusion.tag, 0.9)
  assert.equal(tuned.relevance.fusion.trigram, DEFAULTS.relevance.fusion.trigram)
  assert.equal(tuned.relevance.identity.owner, 1.5)
  assert.equal(tuned.relevance.identity.model, DEFAULTS.relevance.identity.model)
  const badNested = resolveConfig({ relevance: { bm25: { k1: 'x' } } })
  assert.equal(badNested.relevance.bm25.k1, DEFAULTS.relevance.bm25.k1)

  // features 默认全关；逐项覆盖与字符串归一生效；xinhai 包裹同口径。
  const baseFeat = resolveConfig({}).features
  for (const key of Object.keys(DEFAULTS.features)) {
    assert.equal(baseFeat[key], false, `${key} 默认应为关闭`)
  }
  const on = resolveConfig({ features: { recallEnabled: 'true', entitiesEnabled: 1 } }).features
  assert.equal(on.recallEnabled, true)
  assert.equal(on.entitiesEnabled, false, '非 true / "true" 的非法值回退关闭')
  const wrappedFeat = resolveConfig({ xinhai: { features: { clusterEnabled: true } } }).features
  assert.equal(wrappedFeat.clusterEnabled, true)
})

test('collect 撤出本体工具面；面板通道可执行采集，独立写库工具不再注册', async () => {
  const ctx = mockCtx()
  const app = apply(ctx, {
    dataDir: join(tmp, 'collect'),
    dshHome: join(tmp, 'empty-dsh'),
    features: ALL_FEATURES_ON,
  })
  assert.equal(ctx._registered.find((d) => d.name === 'her_xinhai_collect'), undefined, '独立写库工具不应再注册')
  const def = ctx._registered.find((d) => d.name === 'her_xinhai')
  assert.ok(def, '应注册 her_xinhai')
  // 本体工具面：collect 属管理动作，直接拦，本体调不动。
  const toolOut = await def.execute({ action: 'collect' })
  assert.equal(toolOut.ok, false)
  assert.match(toolOut.note, /面板|命令行|工具面/)
  // 面板主人通道：空目录跑通汇总，不抛错。
  const panelOut = await app.adminAction('collect', {})
  assert.equal(panelOut.ok, true)
  assert.ok(panelOut.text.includes('采集完成'))
  app.close()
})

test('collect 指定 session 但无流水时返回未命中提示（面板通道）', async () => {
  const ctx = mockCtx()
  const app = apply(ctx, {
    dataDir: join(tmp, 'collect2'),
    dshHome: join(tmp, 'empty-dsh2'),
    features: ALL_FEATURES_ON,
  })
  const out = await app.adminAction('collect', { session: 'nope-session' })
  assert.equal(out.ok, false)
  assert.ok(out.note.includes('没找到'))
  app.close()
})

test('effect 注册关停：传工厂函数，装载后句柄保持打开，停用才关库', async () => {
  const disposers = []
  const ctx = mockCtx()
  // 模拟 cordis：effect 立即调用传入的工厂，把返回值登记为停用 disposer。
  ctx.effect = (fn) => {
    const disposer = fn()
    if (typeof disposer === 'function') disposers.push(disposer)
  }
  const app = apply(ctx, { dataDir: join(tmp, 'effect'), features: ALL_FEATURES_ON })
  assert.equal(disposers.length, 1)
  assert.equal(typeof disposers[0], 'function')

  const def = ctx._registered.find((d) => d.name === 'her_xinhai')
  const out = await def.execute({ action: 'list', limit: 3 })
  assert.equal(out.ok, true, '装载后句柄应仍打开，不应 database is not open')

  // 停用 disposer 后旧句柄关闭；下次调用由自愈兜底探测失效并重开，仍可用。
  disposers[0]()
  const out2 = await def.execute({ action: 'list', limit: 3 })
  assert.equal(out2.ok, true, '句柄失效后应自愈重开，不应直接降级')
  app.close()
})

test('默认全关：不注册检索 / 采集工具，不替主人启用', () => {
  const ctx = mockCtx()
  const app = apply(ctx, { dataDir: join(tmp, 'off') })
  assert.equal(ctx._registered.find((d) => d.name === 'her_xinhai'), undefined)
  assert.equal(ctx._registered.find((d) => d.name === 'her_xinhai_collect'), undefined)
  app.close()
})

test('入口单项：只开检索时注册 her_xinhai，不出现独立写库工具', () => {
  const ctx = mockCtx()
  const app = apply(ctx, {
    dataDir: join(tmp, 'recall-only'),
    features: { recallEnabled: true },
  })
  assert.ok(ctx._registered.find((d) => d.name === 'her_xinhai'), '应注册检索工具')
  assert.equal(ctx._registered.find((d) => d.name === 'her_xinhai_collect'), undefined)
  app.close()
})

test('展示开关 latencyLineEnabled 关：检索出口不挂耗时行', async () => {
  const ctx = mockCtx()
  const app = apply(ctx, {
    dataDir: join(tmp, 'latency-off'),
    features: { recallEnabled: true },
  })
  const def = ctx._registered.find((d) => d.name === 'her_xinhai')
  const out = await def.execute({ action: 'list', limit: 5 })
  assert.equal(out.ok, true)
  assert.doesNotMatch(out.text, /（耗时/)
  app.close()
})

test('展示开关 latencyLineEnabled 单项开：出口末尾挂耗时行', async () => {
  const ctx = mockCtx()
  const app = apply(ctx, {
    dataDir: join(tmp, 'latency-on'),
    features: { recallEnabled: true, latencyLineEnabled: true },
  })
  const def = ctx._registered.find((d) => d.name === 'her_xinhai')
  const out = await def.execute({ action: 'list', limit: 5 })
  assert.equal(out.ok, true)
  assert.match(out.text, /耗时 \d+ms|耗时 \d+\.\d+s/)
  app.close()
})

test('写库门：本体工具面通道拦采集（含群外人）；面板主人通道无上下文放行', async () => {
  const ctx = mockCtx()
  const app = apply(ctx, {
    dataDir: join(tmp, 'collect-gate'),
    dshHome: join(tmp, 'empty-gate'),
    features: ALL_FEATURES_ON,
  })
  const def = ctx._registered.find((d) => d.name === 'her_xinhai')
  const groupExec = { session: { id: 'qqb-g-100', header: { id: 'qqb-g-100' }, source: { kind: 'group' } } }
  const guestOut = await def.execute({ action: 'collect' }, groupExec)
  assert.equal(guestOut.ok, false)
  assert.match(guestOut.note, /面板|命令行|工具面/)

  // 面板 / 后台主人通道不传群外人受众，按主人侧放行。
  const bgOut = await app.adminAction('collect', {})
  assert.ok(bgOut.ok, '面板主人通道无上下文应放行')
  app.close()
})

test('查询日志指纹：带版本号，打分分量按开关出 1/0；全关全 0、全开全 1', () => {
  const off = featFingerprint(DEFAULTS.features)
  assert.match(off, /^v\d+\.\d+\.\d+;/)
  assert.match(off, /phrase=0,entity=0,ident=0,recall=0,cover=0/)
  const on = featFingerprint(ALL_FEATURES_ON)
  assert.match(on, /phrase=1,entity=1,ident=1,recall=1,cover=1/)
})

test('分段计时指纹：六段+attach 毫秒出串，缺结果落空串，非有限值落 0', () => {
  const t = timingFingerprint({ query: 1, recall: 2.7, stats: 0, features: 3, score: 4, rank: 1, attach: 5 })
  assert.equal(t, 'q=1,r=2,s=0,f=3,sc=4,k=1,a=5')
  assert.equal(timingFingerprint(undefined), '')
  assert.equal(timingFingerprint(null), '')
  const nan = timingFingerprint({ query: NaN, recall: undefined, stats: 0, features: 0, score: 0, rank: 0 })
  assert.match(nan, /q=0,r=0/)
  assert.match(nan, /a=0/)
  const sub = timingFingerprint({ query: 1, recall: 2, stats: 0, features: 3, score: 4, rank: 1, attach: 5, attachPost: 0, attachMark: 4, attachEcho: 22, attachLoop: 22, attachStats: 169, attachPack: 0, attachShown: 10 })
  assert.match(sub, /; ap=0,am=4,ae=22,al=22,as=169,ak=0,n=10/)
})

test('边界段指纹：setup/core/post 出串，缺结果落空串，非有限值落 0', () => {
  assert.equal(boundaryFingerprint({ setup: 2, core: 180.4, post: 3.9 }), 'setup=2,core=180,post=3')
  assert.equal(boundaryFingerprint(undefined), '')
  assert.equal(boundaryFingerprint(null), '')
  const nan = boundaryFingerprint({ setup: NaN, core: undefined, post: 0 })
  assert.match(nan, /setup=0,core=0,post=0/)
})
