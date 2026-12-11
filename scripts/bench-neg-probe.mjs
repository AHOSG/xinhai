#!/usr/bin/env node
/**
 * 只读探查：负例句子切词后逐词查 df，撞词标出来，沉默卷只留干净句。
 * 只读库、不写；探针本机留档，不外发。
 */
import { join } from 'node:path'
import { homedir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { prepareQuery } from '../lib/core/recall/query.js'

const dbPath = join(homedir(), '.dsh-fish', 'xinhai', 'frames.db')
const db = new DatabaseSync(dbPath, { readOnly: true })

const negatives = [
  '高炉炼铁的炉温怎么调控',
  '番茄牛腩要炖多久',
  '英超联赛本轮比分是多少',
  '水稻分蘖期怎么施肥',
  '数控机床三轴精度怎么调',
  '珊瑚礁白化的主要原因',
  '钢琴延音踏板怎么用',
  '螺纹钢期货最新行情',
  '白蚁防治用什么药剂',
  '光伏逆变器效率参数',
  '今天番茄牛腩炖了多久',
  '一个高炉的炉温怎么控制',
  '什么因素导致珊瑚礁白化',
  '水稻施肥的时候要注意什么',
  '钢琴踏板那个怎么用',
]

const stmt = db.prepare('SELECT COUNT(DISTINCT entryId) df FROM terms WHERE term=?')
for (const q of negatives) {
  const { contentTerms } = prepareQuery(q)
  const hits = contentTerms.map((t) => `${t}:${stmt.get(t).df}`)
  const bad = contentTerms.filter((t) => stmt.get(t).df > 0)
  console.log(`${bad.length ? '⚠ 撞' : '✓ 干净'}  ${q}\n    ${hits.join('  ')}`)
}
db.close()
