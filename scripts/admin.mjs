#!/usr/bin/env node
/**
 * 心海管理动作命令行（主人本机直调）。
 *
 * 归属 / 清理 / 诊断 / 标定这类管理动作不从本体工具面开放，统一走本脚本或本机面板；
 * 离线直调通道（cli）不挂受众兜底。采集（collect）另见 import-all.mjs。
 *
 * 用法：
 *   node scripts/admin.mjs <action> [选项]
 *
 * 动作：
 *   orphans            列未归类（cwd 空）会话
 *   reassign           把指定会话归入目标工作区目录（需 --session --cwd）
 *   gc                 冷存清理；默认 dry-run 预览，真删需 --confirm；连带删条目需 --with-entries
 *   diag               路径 / 库规模 / 开关 / 降级原因
 *   usage-report       导出脱敏标定报文（只读聚合）
 *   delete-entry      单条打墓碑删除（需 --entry；默认预览，真删需 --confirm；不可恢复）
 *   review-queue     列高风险待复核条目（外部 / 转述、归属歧义）
 *   review-done      把条目标记为已复核（需 --entry）；归属 / 去留修正走 reassign / delete-entry
 *
 * 选项：
 *   --session <id>          reassign 目标会话
 *   --cwd <dir>             reassign 目标目录
 *   --entry <id>            delete-entry / review-done 条目 id
 *   --older-than <n>        gc 保留最近 N 天，0 不按日期
 *   --max-bytes-mb <n>      gc 冷存上限 MB，0 不按大小
 *   --with-entries          gc 连带删库内条目（不可恢复）
 *   --confirm               gc 确认真删（默认仅预览）
 *   --vacuum                gc 删条目后收缩库文件
 *   --fish-root / --dsh-home / --data-dir   路径覆盖（同 import-all.mjs）
 */

import { resolvePaths } from '../lib/fish/config.js'
import { DEFAULTS } from '../lib/core/config.js'
import { openDb } from '../lib/core/db.js'
import { BudgetTracker } from '../lib/core/recall/budget.js'
import { runAction } from '../lib/core/recall/actions.js'

const MANUAL_ACTIONS = ['orphans', 'reassign', 'gc', 'diag', 'usage-report', 'delete-entry', 'review-queue', 'review-done']

function parseArgv(argv) {
  const out = { flags: {} }
  const [action, ...rest] = argv
  out.action = String(action ?? '').trim().toLowerCase()
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    switch (arg) {
      case '--session': out.flags.session = rest[++i]; break
      case '--cwd': out.flags.cwd = rest[++i]; break
      case '--entry': out.flags.entry = rest[++i]; break
      case '--older-than': out.flags.olderThan = Number(rest[++i]); break
      case '--max-bytes-mb': out.flags.maxBytesMb = Number(rest[++i]); break
      case '--with-entries': out.flags.withEntries = true; break
      case '--confirm': out.flags.confirm = true; break
      case '--vacuum': out.flags.vacuum = true; break
      case '--fish-root': out.fishRoot = rest[++i]; break
      case '--dsh-home': out.dshHome = rest[++i]; break
      case '--data-dir': out.dataDir = rest[++i]; break
      default:
        if (arg && !arg.startsWith('--')) {
          console.error(`未识别参数：${arg}`)
          process.exit(1)
        }
    }
  }
  return out
}

function main() {
  const args = parseArgv(process.argv.slice(2))
  if (!MANUAL_ACTIONS.includes(args.action)) {
    console.error(`动作须为：${MANUAL_ACTIONS.join(' / ')}（collect 见 import-all.mjs）。`)
    process.exit(1)
  }

  const paths = resolvePaths({
    fishRoot: args.fishRoot,
    dshHome: args.dshHome,
    dataDir: args.dataDir,
  })

  let store
  try {
    store = openDb(paths.db)
  } catch (error) {
    console.error(`帧库打开失败：${String(error?.message ?? error).slice(0, 160)}`)
    process.exit(1)
  }

  try {
    const budget = new BudgetTracker(DEFAULTS.budget)
    const result = runAction(
      store.db,
      args.action,
      { ...args.flags, __channel: 'cli' },
      budget,
      { ...DEFAULTS, paths, storeReason: 'cli' },
    )
    if (!result.ok) {
      console.error(result.note || '动作未执行。')
      process.exit(1)
    }
    if (result.text) console.log(result.text)
  } finally {
    try { store?.close?.() } catch { /* 关闭失败不阻断结果 */ }
  }
}

main()
