/**
 * 原子写兜底单测：内容落盘、自动建目录、覆盖旧值、不留临时件。
 */

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileAtomic } from '../lib/core/fs/atomic.js'

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'xinhai-atomic-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

test('原子写：内容正确落盘，子目录自动创建', async () => {
  const file = join(tmp, 'sub', 'settings.json')
  await writeFileAtomic(file, '{"a":1}\n', 'utf8')
  assert.equal(readFileSync(file, 'utf8'), '{"a":1}\n')
})

test('原子写：覆盖旧值，不留临时件', async () => {
  const file = join(tmp, 'cold', 'reasoning.jsonl')
  await writeFileAtomic(file, '旧内容\n', 'utf8')
  await writeFileAtomic(file, '新内容\n', 'utf8')
  assert.equal(readFileSync(file, 'utf8'), '新内容\n')
  const leftovers = readdirSync(join(tmp, 'cold')).filter((n) => n.startsWith('.') && n.includes('.tmp-'))
  assert.deepEqual(leftovers, [])
})
