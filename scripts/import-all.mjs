#!/usr/bin/env node
/**
 * 离线存量一次性导入（方案 A）：不进宿主工具面、不挂自动钩子，主人本机命令行直调。
 *
 * 用途：重建帧库后补录历史流水，或大批存量一次性灌入。复用采集链路的冷存隔离、
 * 离线解析、批次写隔离与幂等去重；默认只补缺采会话，重跑不重复入库；不自动删旧条目。
 *
 * 用法：
 *   node scripts/import-all.mjs [选项]
 *
 * 选项：
 *   --fish-root <dir>    心海根目录（默认 ~/.dsh-fish）
 *   --dsh-home <dir>     本体流水目录（默认 ~/.dsh）
 *   --data-dir <dir>     帧库 / 冷存目录（默认 <fish-root>/xinhai）
 *   --batch-size <n>     每批份数 1~50（默认 10）
 *   --session <id>       只补指定会话
 *   --refresh            强制重扫已归档会话（默认跳过）
 *   --features on|off   入库管线档位：on 全开 / off 全关（默认 off，与外发出厂一致）
 *
 * 退出码：枚举 / 开库失败为 1；单份会话失败不中断整轮，错误列在输出末尾，退出码仍为 0。
 */

import { resolvePaths } from '../lib/fish/config.js'
import { DEFAULTS, ALL_FEATURES_ON } from '../lib/core/config.js'
import { openDb } from '../lib/core/db.js'
import { importAll } from '../lib/fish/ingest/import-all.js'

function parseArgv(argv) {
  const out = { features: 'off' }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    switch (arg) {
      case '--refresh':
        out.refresh = true
        break
      case '--fish-root':
        out.fishRoot = argv[++i]
        break
      case '--dsh-home':
        out.dshHome = argv[++i]
        break
      case '--data-dir':
        out.dataDir = argv[++i]
        break
      case '--batch-size':
        out.batchSize = Number(argv[++i])
        break
      case '--session':
        out.onlySession = argv[++i]
        break
      case '--features':
        out.features = argv[++i] === 'on' ? 'on' : 'off'
        break
      default:
        if (arg && !arg.startsWith('--')) {
          console.error(`未识别参数：${arg}`)
          process.exit(1)
        }
    }
  }
  return out
}

function formatTotals(t) {
  return [
    `帧 ${t.frames}`,
    `正文条目 ${t.entries - t.thinkingShell}`,
    `思考空壳 ${t.thinkingShell}`,
    `词项 ${t.terms}`,
    `实体 ${t.entities}`,
    `跳过 ${t.skipped}`,
    `注入 ${t.injections}`,
    `坏行 ${t.badLines}`,
  ].join(' · ')
}

async function main() {
  const args = parseArgv(process.argv.slice(2))
  const paths = resolvePaths({
    fishRoot: args.fishRoot,
    dshHome: args.dshHome,
    dataDir: args.dataDir,
  })
  const features = args.features === 'on' ? ALL_FEATURES_ON : DEFAULTS.features

  let store
  try {
    store = openDb(paths.db)
  } catch (error) {
    console.error(`帧库打开失败：${String(error?.message ?? error).slice(0, 160)}`)
    process.exit(1)
  }

  try {
    const result = await importAll({
      paths,
      db: store.db,
      features,
      batchSize: args.batchSize,
      refresh: args.refresh,
      onlySession: args.onlySession,
      log: (level, msg) => console.log(`[${level}] ${msg}`),
    })

    if (!result.ok) {
      console.error(result.note)
      process.exit(1)
    }

    console.log(`枚举 ${result.enumerated} 份 · 待采 ${result.total} · 本次导入 ${result.imported} · 失败 ${result.failed} · 分 ${result.batches} 批`)
    console.log(formatTotals(result.totals))
    if (result.errors.length > 0) {
      console.log('失败：' + result.errors.slice(0, 10).join('；'))
    }
  } finally {
    try {
      store?.close?.()
    } catch {
      /* 关闭失败不阻断结果 */
    }
  }
}

main().catch((error) => {
  console.error(`导入中断：${String(error?.message ?? error).slice(0, 160)}`)
  process.exit(1)
})
