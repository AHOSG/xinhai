/**
 * panel.test.mjs —— 面板后端：白名单、覆盖层合并、回环校验、只读快照口径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULTS, resolveConfig } from '../lib/core/config.js'
import {
  FileStore, deepMerge, isAllowedPath, isAdmitted, isSameOrigin, buildState, pkg, VERSION,
} from '../lib/fish/panel.js'
import { resolvePaths } from '../lib/fish/config.js'

test('VERSION：读到根 package.json 版本，不回退 0.0.0', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(VERSION, manifest.version)
  assert.notEqual(VERSION, '0.0.0')
})

test('白名单：日常档 / 进阶档可写，焊死项与路径键拒收', () => {
  assert.equal(isAllowedPath('features.recallEnabled'), true)
  assert.equal(isAllowedPath('budget.resultLimit'), true)
  assert.equal(isAllowedPath('relevance.fusion.phrase'), true)
  assert.equal(isAllowedPath('relevance.identity.owner'), true)
  assert.equal(isAllowedPath('relevance.bm25.k1'), true)
  assert.equal(isAllowedPath('custom.stopSingle'), true)

  // 焊死 / 不开放段：自动采集开关、库路径、注入句柄、延迟回填。
  assert.equal(isAllowedPath('autoCollect.onCompaction'), false)
  assert.equal(isAllowedPath('autoCollect.gc.autoGcEnabled'), false)
  assert.equal(isAllowedPath('paths.db'), false)
  assert.equal(isAllowedPath('openStore'), false)
  assert.equal(isAllowedPath('reclusterDelayMs'), false)
  assert.equal(isAllowedPath('features.notAKey'), false)
  assert.equal(isAllowedPath(''), false)
  assert.equal(isAllowedPath('relevance'), false)
})

test('deepMerge：覆盖层逐层盖到部署默认，不丢未覆盖段', () => {
  const base = { budget: { resultLimit: 20, listClip: 60 }, recall: { tauDays: 14 } }
  const override = { budget: { listClip: 90 } }
  const out = deepMerge(base, override)
  assert.equal(out.budget.resultLimit, 20)
  assert.equal(out.budget.listClip, 90)
  assert.equal(out.recall.tauDays, 14)
  // 入参不被改写。
  assert.equal(base.budget.listClip, 60)
})

test('isAdmitted：只放行回环主机，跨源主机拒收', () => {
  const admit = (host) => isAdmitted({ headers: { host } })
  assert.equal(admit('localhost'), true)
  assert.equal(admit('localhost:5173'), true)
  assert.equal(admit('127.0.0.1:3000'), true)
  assert.equal(admit('[::1]'), true)
  assert.equal(admit('example.com'), false)
  assert.equal(admit('192.168.1.8'), false)
  assert.equal(admit(''), false)
  assert.equal(admit(undefined), false)
})

test('isSameOrigin：同源 Origin / Referer 放行，跨站与 cross-site 拒；无头直连放行', () => {
  const check = (headers) => isSameOrigin({ headers })
  // 同源 Origin。
  assert.equal(check({ host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000' }), true)
  // 跨站 Origin。
  assert.equal(check({ host: '127.0.0.1:3000', origin: 'http://example.com' }), false)
  // sec-fetch-site 标记跨站。
  assert.equal(check({ host: '127.0.0.1:3000', 'sec-fetch-site': 'cross-site' }), false)
  // 同源 Referer 回落。
  assert.equal(check({ host: 'localhost:5173', referer: 'http://localhost:5173/settings' }), true)
  // 异源 Referer。
  assert.equal(check({ host: 'localhost:5173', referer: 'http://evil.example/a' }), false)
  // 无 Origin / Referer（curl / 内部直连）放行。
  assert.equal(check({ host: '127.0.0.1:3000' }), true)
})

test('FileStore：串行读写覆盖层，value=null 删除该键回落默认', async () => {
  const dir = mkdtempSync(join(tmpdir(), `xinhai-panel-${pkg}-`))
  try {
    const store = new FileStore({ dir, file: 'settings.json' })
    await store.mutate((cur) => ({ ...cur, budget: { resultLimit: 10 } }))
    await store.mutate((cur) => ({ ...cur, features: { recallEnabled: true } }))
    let layer = await store.read()
    assert.equal(layer.budget.resultLimit, 10)
    assert.equal(layer.features.recallEnabled, true)

    // 删除覆盖键：深路径置回 undefined 后由 resolveConfig 回落部署默认。
    await store.mutate((cur) => {
      delete cur.features?.recallEnabled
      return cur
    })
    layer = await store.read()
    assert.equal(layer.features?.recallEnabled, undefined)
    assert.equal(layer.budget.resultLimit, 10)

    const onDisk = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))
    assert.equal(onDisk.budget.resultLimit, 10)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('前端面板会写的路径全部在白名单内', () => {
  const frontPaths = [
    // features 20 键
    ...Object.keys(DEFAULTS.features).map((k) => `features.${k}`),
    // budget 16 键
    ...Object.keys(DEFAULTS.budget).map((k) => `budget.${k}`),
    ...Object.keys(DEFAULTS.recall).map((k) => `recall.${k}`),
    // relevance 日常 + 进阶标量
    'relevance.minScore', 'relevance.relaxFactor', 'relevance.phraseIdfFloor',
    'relevance.coverageDemoteLambda', 'relevance.weakBand', 'relevance.marginGap',
    'relevance.coverageTagFloor',
    ...Object.keys(DEFAULTS.relevance.fusion).map((k) => `relevance.fusion.${k}`),
    ...Object.keys(DEFAULTS.relevance.identity).map((k) => `relevance.identity.${k}`),
    ...Object.keys(DEFAULTS.relevance.bm25).map((k) => `relevance.bm25.${k}`),
    'custom.stopSingle', 'custom.synonyms', 'custom.aliases',
    'audience.whitelist', 'audience.blacklist',
  ]
  for (const p of frontPaths) assert.equal(isAllowedPath(p), true, `白名单应收录 ${p}`)
})

test('buildState：只读快照给计数 / 路径存在性 / 生效与默认值，不带原文身份字段', () => {
  const dir = mkdtempSync(join(tmpdir(), `xinhai-state-${pkg}-`))
  try {
    const wiring = {
      cfg: resolveConfig({}),
      paths: resolvePaths({ dataDir: dir, dshHome: dir }),
      store: null,
      storeReason: '',
      registeredTools: [],
      layer: {},
    }
    const state = buildState(wiring)
    assert.equal(state.ok, true)
    assert.equal(state.plugin.name, pkg)
    assert.deepEqual(Object.keys(state.effective).sort(), [
      'audience', 'autoCollect', 'budget', 'custom', 'features', 'recall', 'relevance',
    ])
    assert.equal(state.effective.budget.resultLimit, state.defaults.budget.resultLimit)
    assert.ok(state.whitelist.includes('features.recallEnabled'))
    assert.ok(!state.whitelist.includes('autoCollect.onCompaction'))

    // 库段：只有计数与路径布尔，无原文 / 昵称 / userId / 会话 id。
    assert.equal(typeof state.db.entries, 'number')
    assert.equal(typeof state.db.frames, 'number')
    assert.equal(typeof state.db.sessions, 'number')
    assert.equal(typeof state.db.entities, 'number')
    assert.equal(typeof state.db.paths.db, 'boolean')
    assert.deepEqual(Object.keys(state.db.paths).sort(), [
      'cold', 'db', 'dshHome', 'fishRoot', 'logs', 'root',
    ])
    const serialized = JSON.stringify(state)
    for (const leak of ['userId', 'nickname', 'sessionId', 'content', 'text']) {
      assert.ok(!serialized.includes(`"${leak}"`), `快照不应泄露字段 ${leak}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
