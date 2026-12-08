/**
 * config.test.mjs —— 配置解析：日常档新键回退、钳制与纠正。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULTS, resolveConfig } from '../lib/core/config.js'
import { normalizeProvider, getArchiveProvider, ARCHIVE_PROVIDERS } from '../lib/core/archive/provider.js'

test('缺省回退 DEFAULTS：日常档条数 / 摘录 / 翻轮 / 放宽系数', () => {
  const cfg = resolveConfig({})
  assert.equal(cfg.budget.resultLimit, DEFAULTS.budget.resultLimit)
  assert.equal(cfg.budget.resultLimitMax, DEFAULTS.budget.resultLimitMax)
  assert.equal(cfg.budget.listClip, DEFAULTS.budget.listClip)
  assert.equal(cfg.budget.findClip, DEFAULTS.budget.findClip)
  assert.equal(cfg.budget.refClip, DEFAULTS.budget.refClip)
  assert.equal(cfg.budget.aroundMin, DEFAULTS.budget.aroundMin)
  assert.equal(cfg.budget.aroundMax, DEFAULTS.budget.aroundMax)
  assert.equal(cfg.relevance.relaxFactor, DEFAULTS.relevance.relaxFactor)
})

test('合法覆盖生效', () => {
  const cfg = resolveConfig({
    budget: { resultLimit: 10, listClip: 80, findClip: 150, aroundMax: 1 },
    relevance: { relaxFactor: 0.8 },
  })
  assert.equal(cfg.budget.resultLimit, 10)
  assert.equal(cfg.budget.listClip, 80)
  assert.equal(cfg.budget.findClip, 150)
  assert.equal(cfg.budget.aroundMax, 1)
  assert.equal(cfg.relevance.relaxFactor, 0.8)
})

test('非法值回落默认，越界被钳制', () => {
  const cfg = resolveConfig({
    budget: { resultLimit: 'abc', listClip: 5, findClip: 9999, refClip: -40 },
    relevance: { relaxFactor: 9 },
  })
  assert.equal(cfg.budget.resultLimit, DEFAULTS.budget.resultLimit)
  assert.equal(cfg.budget.listClip, 20)
  assert.equal(cfg.budget.findClip, 500)
  assert.equal(cfg.budget.refClip, 20)
  assert.equal(cfg.relevance.relaxFactor, 1)
})

test('resultLimitMax 小于 resultLimit 时被抬到 resultLimit', () => {
  const cfg = resolveConfig({ budget: { resultLimit: 30, resultLimitMax: 10 } })
  assert.equal(cfg.budget.resultLimitMax, 30)
})

test('aroundMax 小于 aroundMin 时纠正为 aroundMin', () => {
  const cfg = resolveConfig({ budget: { aroundMin: 0, aroundMax: -1 } })
  assert.equal(cfg.budget.aroundMax, 0)
})

test('xinhai 包裹层同样解析', () => {
  const cfg = resolveConfig({ xinhai: { budget: { resultLimit: 7 }, relevance: { relaxFactor: 0.5 } } })
  assert.equal(cfg.budget.resultLimit, 7)
  assert.equal(cfg.relevance.relaxFactor, 0.5)
})

test('collect.scope：默认空数组；覆盖去空去重保序；非数组回空', () => {
  assert.deepEqual(resolveConfig({}).collect.scope, [])
  const cfg = resolveConfig({ collect: { scope: ['C:/fish/home', 'C:/fish/home', '', '   '] } })
  assert.deepEqual(cfg.collect.scope, ['C:/fish/home'])
  assert.deepEqual(resolveConfig({ collect: { scope: 'not-an-array' } }).collect.scope, [])
})

test('workspace.allowlist：默认空数组；逐项规整去空去重；非数组回空；与 collect.scope 独立', () => {
  assert.deepEqual(resolveConfig({}).workspace.allowlist, [])
  const cfg = resolveConfig({ workspace: { allowlist: ['C:/fish/home/', ' C:/fish/home ', ''] } })
  assert.deepEqual(cfg.workspace.allowlist, ['c:/fish/home'])
  assert.deepEqual(resolveConfig({ workspace: { allowlist: 'not-an-array' } }).workspace.allowlist, [])
  assert.deepEqual(cfg.collect.scope, [])
})

test('audience 名单：默认空数组；白 / 黑名单去空去重保序；非数组回空', () => {
  assert.deepEqual(resolveConfig({}).audience.whitelist, [])
  assert.deepEqual(resolveConfig({}).audience.blacklist, [])
  const cfg = resolveConfig({ audience: { whitelist: ['111', '111', '', '  '], blacklist: ['222'] } })
  assert.deepEqual(cfg.audience.whitelist, ['111'])
  assert.deepEqual(cfg.audience.blacklist, ['222'])
  assert.deepEqual(resolveConfig({ audience: { whitelist: 'x', blacklist: 9 } }).audience.whitelist, [])
})

test('T-62 archive.provider：默认 unset；大小写归一；非法回退 unset', () => {
  assert.equal(resolveConfig({}).archive.provider, 'unset')
  assert.equal(resolveConfig({ archive: { provider: 'TRILLION' } }).archive.provider, 'trillion')
  assert.equal(resolveConfig({ archive: { provider: 'nope' } }).archive.provider, 'unset')
  assert.deepEqual(ARCHIVE_PROVIDERS, ['unset', 'local', 'trillion', 'both'])
  assert.equal(normalizeProvider(undefined), 'unset')
})

test('T-62 provider 门面：local/unset 已接通；trillion/both 适配器留空未接，不双写不读对方库', () => {
  const local = getArchiveProvider('local')
  assert.equal(local.wired, true)
  assert.equal(local.kind, 'local')
  const unset = getArchiveProvider('unset')
  assert.equal(unset.wired, true)

  for (const p of ['trillion', 'both']) {
    const face = getArchiveProvider(p)
    assert.equal(face.wired, false)
    assert.equal(face.kind, 'unwired')
    assert.match(face.note, /不双写|不读/)
  }
})
