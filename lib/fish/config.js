/**
 * fish/config.js —— fish 适配层路径推导。
 *
 * 边界（对齐主稿 11.0）：心海自己的数据落 `~/.dsh-fish/xinhai/`，
 * 对宿主目录只读，不在宿主会话活动时直接打开 / 解压宿主原文件。
 * 阈值常量在中立内核 core/config.js，这里只管宿主目录约定。
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizeTimeZone } from '../core/ingest/text.js'

/**
 * 推导心海数据目录与各子路径。
 * @param {{fishRoot?:string, dshHome?:string, dataDir?:string, timeZone?:string}} [config]
 */
export function resolvePaths(config = {}) {
  const fishRoot = String(config.fishRoot || process.env.DSH_FISH_HOME || join(homedir(), '.dsh-fish'))
  const dshHome = String(config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh'))
  const root = String(config.dataDir || join(fishRoot, 'xinhai'))
  const timeZone = normalizeTimeZone(config.timeZone)
  // 桥本地历史目录：可显式配置；缺省按桥插件约定位置找。找不到回挂自动跳过，不依赖它。
  const bridgeHistory = String(config.bridgeHistoryDir || join(dshHome, 'plugins', 'qq-bridge-lite', 'state', 'history'))

  return {
    fishRoot,
    dshHome,
    root,
    db: join(root, 'frames.db'),
    /** 原始 v4 zstd 副本 + 离线解析副本（双份留存，主稿 6.3）。 */
    cold: join(root, 'cold'),
    logs: join(root, 'logs'),
    /** fish 落盘的场次记录（群 / 私权威映射），缺文件时场景判定走兜底规则。 */
    channels: join(fishRoot, 'channels.json'),
    /** 桥本地聊天历史（可选回挂发送者号用）；缺失时回挂跳过。 */
    bridgeHistory,
    timeZone,
  }
}
