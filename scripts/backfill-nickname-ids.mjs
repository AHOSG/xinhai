#!/usr/bin/env node
/**
 * 存量昵称反查补号：给入库时没挂上发送者号、但剥出了昵称的条目，按桥历史对照表补号。
 *
 * 用途：#518 原话回挂对不上的存量条目，再走昵称这条路补；新采集链路在开关开时自动补，
 * 本脚本只负责回填老库。不进宿主工具面、不挂自动钩子，主人本机命令行直调。
 *
 * 口径：
 *   - 一个昵称唯一对应一个号才补；多号歧义 / 查表无记录 -> 留空，不猜；
 *   - 已有号的条目不覆盖；主人（owner）条目不靠昵称反查；
 *   - 只补 userId 列，不动身份档、正文、倒排与实体。
 *
 * 用法：
 *   node scripts/backfill-nickname-ids.mjs [选项]
 *
 * 选项：
 *   --fish-root <dir>    心海根目录（默认 ~/.dsh-fish）
 *   --dsh-home <dir>     本体流水目录（默认 ~/.dsh）
 *   --data-dir <dir>     帧库 / 冷存目录（默认 <fish-root>/xinhai）
 *   --session <id>       只回填指定会话
 *   --apply              真正写库；缺省只干跑出报告，不改库
 *
 * 退出码：开库失败 / 对照表读取异常为 1；干跑与成功落库均为 0。
 */

import { resolvePaths } from '../lib/fish/config.js'
import { openDb } from '../lib/core/db.js'
import { loadNicknameIdMap, resolveNicknameId } from '../lib/fish/ingest/nickname-id.js'

function parseArgv(argv) {
  const out = { apply: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    switch (arg) {
      case '--apply':
        out.apply = true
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
      case '--session':
        out.onlySession = argv[++i]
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

async function main() {
  const args = parseArgv(process.argv.slice(2))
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
    const map = await loadNicknameIdMap(paths.bridgeHistory)
    if (map.size === 0) {
      console.log('桥历史对照表为空（目录缺失 / 无带号记录），没有可补的号，库未改动。')
      return
    }

    const sessionFilter = String(args.onlySession ?? '').trim()
    const rows = store.db.prepare(
      `SELECT e.entryId, e.sessionId, e.identity, e.speaker
         FROM entries e
         WHERE e.role = 'inbound'
           AND TRIM(COALESCE(e.userId, '')) = ''
           AND TRIM(COALESCE(e.speaker, '')) <> ''
           AND e.identity != 'owner'
           ${sessionFilter ? 'AND e.sessionId = ?' : ''}`,
    ).all(...(sessionFilter ? [sessionFilter] : []))

    const unique = []
    const ambiguous = new Map() // 归一昵称 -> { raw, ids:Set }
    let missing = 0
    const missingSamples = []

    for (const row of rows) {
      const { userId, status } = resolveNicknameId(map, row.speaker)
      if (status === 'unique') {
        unique.push({ entryId: row.entryId, userId, speaker: row.speaker })
      } else if (status === 'ambiguous') {
        const key = row.speaker.trim().toLowerCase().replace(/\s+/g, '')
        if (!ambiguous.has(key)) ambiguous.set(key, { raw: row.speaker, ids: new Set() })
        const ids = map.get(key)
        if (ids) for (const id of ids) ambiguous.get(key).ids.add(id)
      } else {
        missing++
        if (missingSamples.length < 10) missingSamples.push(row.speaker)
      }
    }

    console.log(`对照表昵称 ${map.size} 个 · 待补候选 ${rows.length} 条`)
    console.log(`可唯一补号 ${unique.length} 条 · 多号歧义 ${ambiguous.size} 个昵称 · 查表无记录 ${missing} 条`)

    if (ambiguous.size > 0) {
      console.log('歧义昵称（留空，不猜）：')
      for (const [, v] of ambiguous) {
        console.log(`  ${v.raw} -> ${[...v.ids].join(' / ')}`)
      }
    }
    if (missingSamples.length > 0) {
      console.log(`无记录昵称样例：${missingSamples.join('、')}`)
    }

    if (!args.apply) {
      console.log('干跑模式：库未改动。确认无误后加 --apply 落库。')
      return
    }

    if (unique.length === 0) {
      console.log('没有可落库的唯一命中条目。')
      return
    }

    const update = store.db.prepare(
      `UPDATE entries SET userId = ?
        WHERE entryId = ? AND TRIM(COALESCE(userId, '')) = ''`,
    )
    let applied = 0
    store.db.exec('BEGIN')
    try {
      for (const u of unique) {
        applied += update.run(u.userId, u.entryId).changes
      }
      store.db.exec('COMMIT')
    } catch (error) {
      store.db.exec('ROLLBACK')
      throw error
    }
    console.log(`已落库补号 ${applied} 条（已有号 / 歧义 / 无记录条目均未改动）。`)
  } finally {
    try {
      store?.close?.()
    } catch {
      /* 关闭失败不阻断结果 */
    }
  }
}

main().catch((error) => {
  console.error(`回填中断：${String(error?.message ?? error).slice(0, 160)}`)
  process.exit(1)
})
