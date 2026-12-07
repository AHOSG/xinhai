/**
 * collect-scope.test.mjs —— P0-2 采集边界回归。
 *
 * 白名单 cwd 前缀生效时：前缀目录树下保留；其他 workspace 排除；首帧读不到 cwd 保守排除。
 * readFrame 注入，不解压真实 zstd。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { listSessionFiles } from '../lib/fish/ingest/collect.js'

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-scope-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

/** 在 dshHome/sessions/<enc>/<sessionId>/ 下建占位 zstd；cwd 由注入 readFrame 按 sessionId 返回。 */
function plant(dshHome, enc, sessionId, cwd) {
  const dir = join(dshHome, 'sessions', enc, sessionId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), '0')
  return cwd
}

function frameReader(cwdBySession) {
  return async (file) => {
    const sessionId = basename(join(file, '..'))
    const cwd = cwdBySession.get(sessionId)
    if (cwd === undefined) return ''
    return JSON.stringify({ type: 'session', cwd })
  }
}

test('白名单：前缀树下保留，其他 workspace 排除，读不到 cwd 保守排除', async () => {
  const dshHome = join(tmp, 'home1')
  const cwdBySession = new Map([
    ['session-in', 'C:/fish/home/room'],
    ['session-out', 'C:/other/workspace'],
    ['session-orphan', ''],
  ])
  plant(dshHome, 'enc-in', 'session-in', cwdBySession.get('session-in'))
  plant(dshHome, 'enc-out', 'session-out', cwdBySession.get('session-out'))
  plant(dshHome, 'enc-orphan', 'session-orphan', '')

  const files = await listSessionFiles(dshHome, {
    allowedCwdPrefixes: ['C:/fish'],
    readFrame: frameReader(cwdBySession),
  })
  assert.deepEqual(files.map((f) => f.id), ['session-in'])
  assert.equal(files[0].cwd, 'c:/fish/home/room')
})

test('前缀精确等值与目录边界：父目录匹配，平级目录不误纳', async () => {
  const dshHome = join(tmp, 'home2')
  const cwdBySession = new Map([
    ['session-same', 'C:/fish/home'],
    ['session-child', 'C:/fish/home/sub'],
    ['session-sibling', 'C:/fish-other/x'],
  ])
  plant(dshHome, 'e1', 'session-same', cwdBySession.get('session-same'))
  plant(dshHome, 'e2', 'session-child', cwdBySession.get('session-child'))
  plant(dshHome, 'e3', 'session-sibling', cwdBySession.get('session-sibling'))

  const files = await listSessionFiles(dshHome, {
    allowedCwdPrefixes: ['C:/fish/home'],
    readFrame: frameReader(cwdBySession),
  })
  assert.deepEqual(files.map((f) => f.id).sort(), ['session-child', 'session-same'])
})

test('无白名单：不做 cwd 过滤，全部枚举返回', async () => {
  const dshHome = join(tmp, 'home3')
  const cwdBySession = new Map([['session-a', 'C:/x'], ['session-b', '']])
  plant(dshHome, 'e1', 'session-a', cwdBySession.get('session-a'))
  plant(dshHome, 'e2', 'session-b', '')

  const files = await listSessionFiles(dshHome, { readFrame: frameReader(cwdBySession) })
  assert.deepEqual(files.map((f) => f.id).sort(), ['session-a', 'session-b'])
})
