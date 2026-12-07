/**
 * client.test.mjs —— 前端 bundle 契约：IIFE 注册、factory 产物、端点路径、字典完整。
 * client.js 是浏览器 IIFE，这里用函数沙箱喂入 module / window 桩后加载。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const clientPath = join(here, '..', 'lib', 'fish', 'client.js')
const code = readFileSync(clientPath, 'utf8')

function loadClient() {
  const moduleObj = { exports: {} }
  const fn = new Function('module', 'exports', 'window', code)
  fn(moduleObj, moduleObj.exports, undefined)
  return moduleObj.exports
}

const reactStub = {
  createElement: () => null,
  useState: () => [null, () => {}],
  useEffect: () => undefined,
  useCallback: (cb) => cb,
  useRef: (v) => ({ current: v }),
}

function makeClient() {
  const registration = loadClient()
  const client = registration.factory((name) => (name === 'react' ? reactStub : undefined))
  return { registration, client }
}

test('REGISTRATION：id 为包名，factory 是函数', () => {
  const { registration } = makeClient()
  assert.equal(registration.id, 'dsh-fish-xinhai')
  assert.equal(typeof registration.factory, 'function')
})

test('factory：注入 slots/locale，返回 apply、端点路径与测试面组件', () => {
  const { client } = makeClient()
  assert.deepEqual(client.inject, ['slots', 'locale'])
  assert.equal(typeof client.apply, 'function')
  assert.equal(client.panel.paths.STATE_PATH, '/api/dsh-fish-xinhai/state')
  assert.equal(client.panel.paths.SETTINGS_PATH, '/api/dsh-fish-xinhai/settings')
  assert.ok(client.panel.components.PanelPage)
  assert.ok(client.panel.components.BoolField)
  assert.ok(client.panel.components.NumberField)
  assert.ok(client.panel.components.StopSingleField)
  assert.ok(client.panel.components.SynonymsField)
})

test('字典：zh/en 键集合一致，无缺译', () => {
  const { client } = makeClient()
  const { zh, en } = client.panel.dictionaries
  const zhKeys = Object.keys(zh).sort()
  const enKeys = Object.keys(en).sort()
  assert.deepEqual(enKeys, zhKeys)
  assert.ok(zhKeys.length >= 20)
  for (const key of zhKeys) {
    assert.ok(typeof zh[key] === 'string' && zh[key] !== '', `zh ${key} 非空`)
    assert.ok(typeof en[key] === 'string' && en[key] !== '', `en ${key} 非空`)
  }
})
