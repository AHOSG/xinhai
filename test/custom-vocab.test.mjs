/**
 * custom-vocab.test.mjs —— 本机追加词表：停用单字叠加过滤、同义组叠加扩展。
 * 内置表不动，只叠加本机追加项。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { termFrequencies } from '../lib/core/ingest/terms.js'
import { prepareQuery } from '../lib/core/recall/query.js'
import { isAntonym, filterSynonymGroups } from '../lib/core/recall/pairs.js'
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

test('反义参照表：表内硬反义命中，表外近义放行', () => {
  assert.ok(isAntonym('喜欢', '讨厌'), '表内反义对命中')
  assert.ok(!isAntonym('喜欢', '喜爱'), '表外近义不误判反义')
  const kept = filterSynonymGroups([['喜欢', '讨厌'], ['环带', '星环']])
  assert.deepEqual(kept, [['环带', '星环']], '含反义的整组剔出，同向组保留')
})

test('同义组：含硬反义对的整组不扩展，不把反义词拉进召回', () => {
  const q = prepareQuery('喜欢', { synonyms: [['喜欢', '讨厌']] })
  assert.ok(!q.expansions.some((e) => e.term === '讨厌'), '反义「讨厌」不被扩展')
  const ok = prepareQuery('环带', { synonyms: [['环带', '星环']] })
  assert.ok(ok.expansions.some((e) => e.term === '星环'), '同向组照常扩展')
})

test('别名：跨两组的歧义词不参与互通，不硬归并实体', () => {
  const aliases = [['沐点', '点点'], ['点点', '沐点点']]
  const byStandard = prepareQuery('沐点', { aliases })
  assert.ok(!byStandard.expansions.some((e) => e.kind === 'alias'), '「沐点」不扩到歧义别名')
  const byAmbiguous = prepareQuery('点点', { aliases })
  assert.ok(!byAmbiguous.expansions.some((e) => e.kind === 'alias'), '歧义词「点点」不反查')
  const byOther = prepareQuery('沐点点', { aliases })
  assert.ok(!byOther.expansions.some((e) => e.term === '点点'), '同组歧义别名仍跳过')
})
