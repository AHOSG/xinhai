/**
 * custom-vocab.test.mjs —— 本机追加词表：停用单字叠加过滤、同义组叠加扩展。
 * 内置表不动，只叠加本机追加项。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { termFrequencies } from '../lib/core/ingest/terms.js'
import { prepareQuery } from '../lib/core/recall/query.js'
import { resolveConfig } from '../lib/core/config.js'

test('追加停用单字不进入库词频（内置表不受影响）', () => {
  const extraStop = new Set(['环'])
  const freqs = termFrequencies('环带结构', extraStop)
  const terms = freqs.map((x) => x.term)
  assert.ok(!terms.includes('环'), '追加停用的单字「环」不进频次')
  assert.ok(terms.includes('环带'), '双字词组保留')
})

test('查询侧：追加停用字被滤出实词，追加同义组被扩展', () => {
  const q = prepareQuery('环带结构', {
    stopSingle: ['环'],
    synonyms: [['环带', '星环']],
  })
  assert.ok(!q.contentTerms.includes('环'), '追加停用单字不进实词')
  assert.ok(q.contentTerms.includes('环带'))
  assert.ok(q.expansions.some((e) => e.term === '星环'), '追加同义组扩展出「星环」')
})

test('查询侧：别名组互通，扩展出标准名并进实体匹配键', () => {
  const q = prepareQuery('点点', { aliases: [['沐点', '点点', '沐点点']] })
  const alias = q.expansions.find((e) => e.term === '沐点')
  assert.ok(alias, '别名扩展出标准名「沐点」')
  assert.equal(alias.kind, 'alias')
  assert.ok(q.entityTerms.includes('沐点'), '标准名进实体匹配键')
})

test('内置同义组：由来 / 取名 动作词互相扩展', () => {
  const origin = prepareQuery('名字由来')
  assert.ok(origin.expansions.some((e) => e.term === '来历'), '「由来」扩展出「来历」')
  const name = prepareQuery('取名')
  assert.ok(name.expansions.some((e) => e.term === '起名'), '「取名」扩展出「起名」')
  assert.ok(!name.expansions.some((e) => e.term === '拆出'), '「拆出」已剔出取名组，不再扩展')
})

test('配置解析：停用表只收单字，同义组 / 别名组至少两词，去空去重', () => {
  const cfg = resolveConfig({
    custom: {
      stopSingle: ['环', '环', '星', '带结构', ''],
      synonyms: [['环带', '星环', '环带'], ['孤组']],
      aliases: [['沐点', '点点', '沐点'], ['独名']],
    },
  })
  assert.deepEqual(cfg.custom.stopSingle, ['环', '星'])
  assert.deepEqual(cfg.custom.synonyms, [['环带', '星环']])
  assert.deepEqual(cfg.custom.aliases, [['沐点', '点点']])
})

test('缺省 custom 为空表，不内置任何追加项', () => {
  const cfg = resolveConfig({})
  assert.deepEqual(cfg.custom.stopSingle, [])
  assert.deepEqual(cfg.custom.synonyms, [])
  assert.deepEqual(cfg.custom.aliases, [])
})
