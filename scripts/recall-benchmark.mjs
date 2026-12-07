#!/usr/bin/env node
/**
 * 真机召回率基准（Recall@K）：阈值 / 降权 / 泛词表标定前的尺子。
 *
 * 独立命令行跑，不依赖 FRSH 宿主运行时；只读帧库、不写库、不改本体。
 *
 * 用法：
 *   node scripts/recall-benchmark.mjs [--cases <file.json>] [--report]
 *        [--features on|off] [--fish-root <dir>] [--data-dir <dir>]
 *
 * - cases：正例文件（JSON，裸数组或 { cases: [...] }）；缺省读 scripts/bench-cases.json。
 *   格式与填写约束见 scripts/bench-cases.example.json。
 * - --report：只出脱敏 JSON 报文（位次 + 聚合指标），不带查询句 / 正文 / 会话 id；
 *   不带该参数则在本机打印逐条明细（含查询句，仅供本人回看）。
 *
 * 每条用例：query 当时怎么问；match 期望命中条目 { sessionId } 或 { textIncludes }；note 可选。
 */

import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolvePaths } from '../lib/fish/config.js'
import { DEFAULTS, ALL_FEATURES_ON } from '../lib/core/config.js'
import { openDb } from '../lib/core/db.js'
import { runBenchmark, normalizeCases, summarize, buildReport } from '../lib/core/recall/benchmark.js'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_CASES = join(SCRIPT_DIR, 'bench-cases.json')

/** 内置兜底正例（保留旧用法）；优先读外部 cases 文件。 */
const BUILTIN_CASES = []

function parseArgv(argv) {
  const out = { features: 'off' }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    switch (arg) {
      case '--features':
        out.features = argv[++i]
        break
      case '--fish-root':
        out.fishRoot = argv[++i]
        break
      case '--data-dir':
        out.dataDir = argv[++i]
        break
      case '--cases':
        out.cases = argv[++i]
        break
      case '--report':
        out.report = true
        break
      default:
        break
    }
  }
  return out
}

function loadCases(args) {
  const file = args.cases || (existsSync(DEFAULT_CASES) ? DEFAULT_CASES : null)
  if (file) {
    let raw
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      return { cases: [], error: `cases 文件解析失败：${String(error?.message ?? error).slice(0, 160)}` }
    }
    return { cases: normalizeCases(raw), source: file }
  }
  if (BUILTIN_CASES.length) return { cases: normalizeCases(BUILTIN_CASES) }
  return { cases: [], error: '还没有正例：复制 scripts/bench-cases.example.json 为 bench-cases.json，填入查询与期望条目。' }
}

function libraryProfile(db) {
  try {
    const entries = db.prepare("SELECT COUNT(*) c FROM entries WHERE tombstone = 0 AND textNorm != ''").get()?.c ?? 0
    return { entries: Number(entries) || 0 }
  } catch {
    return { entries: 0 }
  }
}

function main() {
  const args = parseArgv(process.argv.slice(2))
  const loaded = loadCases(args)
  if (loaded.error) {
    console.log(loaded.error)
    return
  }
  if (loaded.cases.length === 0) {
    console.log('正例都不合法：检查 query 与 match（sessionId / textIncludes）是否齐全。')
    return
  }

  const paths = resolvePaths({ fishRoot: args.fishRoot, dataDir: args.dataDir })
  let store
  try {
    store = openDb(paths.db)
  } catch (error) {
    console.error(`帧库打开失败：${String(error?.message ?? error).slice(0, 160)}`)
    process.exit(1)
  }

  try {
    const features = args.features === 'on' ? ALL_FEATURES_ON : DEFAULTS.features
    const results = runBenchmark(store.db, loaded.cases, { features })

    if (args.report) {
      const report = buildReport(results, { env: libraryProfile(store.db) })
      console.log(JSON.stringify(report, null, 2))
      return
    }

    for (const r of results) {
      const rank = r.rank === null ? '未进候选' : `第 ${r.rank} 条`
      const mark = r.hit && r.rank <= 3 ? '✓' : '✗'
      console.log(`${mark} ${r.query} — ${rank}${r.note ? `（${r.note}）` : ''}`)
    }
    const s = summarize(results)
    const pct = (v) => `${(v * 100).toFixed(1)}%`
    console.log(
      `\nRecall@1 ${pct(s.recall['@1'])}；Recall@3 ${pct(s.recall['@3'])}；Recall@5 ${pct(s.recall['@5'])}` +
      `（${s.total} 条；未进候选 ${s.dist.miss}）`,
    )
  } finally {
    store.close()
  }
}

main()
