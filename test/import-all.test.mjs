/**
 * 离线存量导入编排单测：补缺跳过、跨批循环、单份失败不中断、refresh 重扫、
 * 思考冷存闸与单会话过滤。落库 / 解析真链路由 writer / ingest 测试覆盖，这里注入假依赖。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { importAll } from '../lib/fish/ingest/import-all.js'
import { DEFAULTS } from '../lib/core/config.js'

const files = (ids) => ids.map((id) => ({ id, file: `/s/${id}`, size: 1, mtimeMs: 0 }))

function makeDeps() {
  const writes = []
  const thinkingCalls = []
  const deps = {
    paths: { dshHome: '/dsh', cold: '/cold' },
    listFiles: async () => [],
    copyFile: async (file) => ({ copy: file }),
    ingest: async (_file, meta) => ({
      session: { id: meta.id },
      frames: [],
      stats: { injections: 0, badLines: 0 },
    }),
    writeThinking: async () => {
      thinkingCalls.push(true)
      return 'session-x/reasoning.jsonl'
    },
    write: () => ({ frames: 1, entries: 2, thinkingShell: 0, terms: 3, entities: 0, skipped: 0 }),
  }
  return { deps, writes, thinkingCalls }
}

function attachWrite(deps, writes, { failIds = [] } = {}) {
  deps.write = (_db, parsed) => {
    const id = parsed.session?.id
    writes.push(id)
    if (failIds.includes(id)) throw new Error('模拟落库失败')
    return { frames: 1, entries: 2, thinkingShell: 0, terms: 3, entities: 0, skipped: 0 }
  }
}

test('默认跳过已 committed 会话，只补待采', async () => {
  const { deps, writes } = makeDeps()
  deps.listFiles = async () => files(['a', 'b'])
  attachWrite(deps, writes)
  const res = await importAll({ ...deps, features: DEFAULTS.features, knownIds: new Set(['a']) })
  assert.equal(res.ok, true)
  assert.equal(res.total, 1)
  assert.equal(res.imported, 1)
  assert.deepEqual(writes, ['b'])
})

test('跨批循环：batchSize=2 跑完全部 4 份，分 2 批', async () => {
  const { deps, writes } = makeDeps()
  deps.listFiles = async () => files(['a', 'b', 'c', 'd'])
  attachWrite(deps, writes)
  const res = await importAll({ ...deps, features: DEFAULTS.features, batchSize: 2 })
  assert.equal(res.imported, 4)
  assert.equal(res.batches, 2)
  assert.deepEqual(writes, ['a', 'b', 'c', 'd'])
})

test('单份失败不中断整轮：失败计数 + 错误收集，其余照常入库', async () => {
  const { deps, writes } = makeDeps()
  deps.listFiles = async () => files(['a', 'b', 'c'])
  attachWrite(deps, writes, { failIds: ['b'] })
  const res = await importAll({ ...deps, features: DEFAULTS.features })
  assert.equal(res.imported, 2)
  assert.equal(res.failed, 1)
  assert.deepEqual(writes, ['a', 'b', 'c'])
  assert.match(res.errors[0], /^b: 模拟落库失败/)
})

test('refresh=true 强制重扫已归档会话', async () => {
  const { deps, writes } = makeDeps()
  deps.listFiles = async () => files(['a', 'b'])
  attachWrite(deps, writes)
  const res = await importAll({
    ...deps,
    features: DEFAULTS.features,
    knownIds: new Set(['a']),
    refresh: true,
  })
  assert.equal(res.imported, 2)
  assert.deepEqual(writes, ['a', 'b'])
})

test('onlySession 只补指定会话', async () => {
  const { deps, writes } = makeDeps()
  deps.listFiles = async () => files(['a', 'b'])
  attachWrite(deps, writes)
  const res = await importAll({ ...deps, features: DEFAULTS.features, onlySession: 'b' })
  assert.equal(res.imported, 1)
  assert.deepEqual(writes, ['b'])
})

test('thinkingColdEnabled 关：不调思考冷存；开：每份落一次', async () => {
  const off = makeDeps()
  off.deps.listFiles = async () => files(['a', 'b'])
  attachWrite(off.deps, off.writes)
  await importAll({ ...off.deps, features: DEFAULTS.features })
  assert.equal(off.thinkingCalls.length, 0)

  const on = makeDeps()
  on.deps.listFiles = async () => files(['a', 'b'])
  attachWrite(on.deps, on.writes)
  await importAll({ ...on.deps, features: { ...DEFAULTS.features, thinkingColdEnabled: true } })
  assert.equal(on.thinkingCalls.length, 2)
})
