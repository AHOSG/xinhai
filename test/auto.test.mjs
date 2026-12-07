/**
 * auto-collect 单测：分源开关默认全关、压缩落定触发、静止兜底筛选、busy 重入闸、dispose 关停。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig } from '../lib/core/config.js'
import { registerAutoCollect } from '../lib/fish/auto-collect.js'

function fakeCtx() {
  const handlers = {}
  return {
    handlers,
    on(type, cb) {
      handlers[type] = cb
      return () => { handlers[type] = null }
    },
  }
}

const basePaths = { dshHome: 'x' }
const baseStore = { db: {} }

function makeDeps(overrides = {}) {
  const calls = []
  const collect = async (args) => { calls.push(args) }
  const deps = {
    paths: basePaths,
    store: baseStore,
    collect,
    knownIds: () => new Set(overrides.known ?? []),
    listFiles: async () => overrides.files ?? [],
    log: () => {},
  }
  return { calls, deps }
}

test('默认配置：两条触发源开关全关，阈值回退默认', () => {
  const ac = resolveConfig({}).autoCollect
  assert.equal(ac.onCompaction, false)
  assert.equal(ac.onIdleScan, false)
  assert.equal(ac.idleHours, 6)
  assert.equal(ac.batchSize, 5)
})

test('配置覆盖：字符串 true 归一为布尔，缺项回退默认', () => {
  const ac = resolveConfig({ autoCollect: { onCompaction: 'true', idleHours: 3 } }).autoCollect
  assert.equal(ac.onCompaction, true)
  assert.equal(ac.onIdleScan, false)
  assert.equal(ac.idleHours, 3)
})

test('双关：不挂事件监听，dispose 安全', () => {
  const ctx = fakeCtx()
  const { calls, deps } = makeDeps()
  const hook = registerAutoCollect(ctx, { ...deps, cfg: resolveConfig({}).autoCollect })
  assert.equal(ctx.handlers['session/event'], undefined)
  hook.dispose()
  assert.equal(calls.length, 0)
})

test('压缩落定：end 无 error 单补该会话；带 error / 非 end 不触发', async () => {
  const ctx = fakeCtx()
  const { calls, deps } = makeDeps()
  const cfg = { ...resolveConfig({}).autoCollect, onCompaction: true }
  const hook = registerAutoCollect(ctx, { ...deps, cfg })

  const cb = ctx.handlers['session/event']
  assert.equal(typeof cb, 'function')

  cb({ header: { id: 's-ok' } }, { type: 'compaction/end' })
  cb({ header: { id: 's-err' } }, { type: 'compaction/end', data: { error: 'boom' } })
  cb({ header: { id: 's-msg' } }, { type: 'user/message' })
  await Promise.resolve()

  assert.deepEqual(calls.map((c) => c.session), ['s-ok'])
  hook.dispose()
})

test('busy 重入闸：同一会话并发重投只采一次', async () => {
  const ctx = fakeCtx()
  const calls = []
  let release
  const collect = (args) => {
    calls.push(args)
    return new Promise((r) => { release = r })
  }
  const cfg = { ...resolveConfig({}).autoCollect, onCompaction: true }
  const hook = registerAutoCollect(ctx, {
    paths: basePaths, store: baseStore, collect,
    knownIds: () => new Set(), listFiles: async () => [], log: () => {}, cfg,
  })
  const cb = ctx.handlers['session/event']

  cb({ header: { id: 's1' } }, { type: 'compaction/end' })
  cb({ header: { id: 's1' } }, { type: 'compaction/end' })
  await Promise.resolve()
  assert.equal(calls.length, 1)

  release()
  await Promise.resolve()
  hook.dispose()
})

test('静止兜底：只采未归档且静止超阈值的会话；known / 新近跳过', async () => {
  const now = Date.now()
  const files = [
    { id: 'old-idle', mtimeMs: now - 2 * 3600 * 1000 },
    { id: 'known-s', mtimeMs: now - 2 * 3600 * 1000 },
    { id: 'fresh', mtimeMs: now },
  ]
  const { calls, deps } = makeDeps({ files, known: ['known-s'] })
  const cfg = { ...resolveConfig({}).autoCollect, onIdleScan: true, idleHours: 1 }
  const hook = registerAutoCollect({ on() { return () => {} } }, { ...deps, cfg })

  await hook.tick()
  await Promise.resolve()

  assert.deepEqual(calls.map((c) => c.session), ['old-idle'])
  hook.dispose()
})

test('dispose 后：事件与轮询都不再触发', async () => {
  const ctx = fakeCtx()
  const { calls, deps } = makeDeps()
  const cfg = { ...resolveConfig({}).autoCollect, onCompaction: true, onIdleScan: true }
  const hook = registerAutoCollect(ctx, { ...deps, cfg })
  hook.dispose()

  ctx.handlers['session/event']?.({ header: { id: 's1' } }, { type: 'compaction/end' })
  await hook.tick()
  await Promise.resolve()
  assert.equal(calls.length, 0)
})

test('静止兜底（增量指纹）：已采但文件变大的静止会话重采，指纹一致跳过', async () => {
  const now = Date.now()
  const files = [
    { id: 'grown', size: 200, mtimeMs: now - 2 * 3600 * 1000 },
    { id: 'same', size: 100, mtimeMs: now - 2 * 3600 * 1000 },
  ]
  const calls = []
  const deps = {
    paths: basePaths,
    store: baseStore,
    collect: async (args) => calls.push(args),
    knownIds: () => new Map([['grown', 120], ['same', 100]]),
    listFiles: async () => files,
    log: () => {},
  }
  const cfg = { ...resolveConfig({}).autoCollect, onIdleScan: true, idleHours: 1 }
  const hook = registerAutoCollect({ on() { return () => {} } }, { ...deps, cfg })

  await hook.tick()
  await Promise.resolve()
  assert.deepEqual(calls.map((c) => c.session), ['grown'])
  hook.dispose()
})
