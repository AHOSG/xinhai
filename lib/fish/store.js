/**
 * fish/store.js —— fish 适配层落库包装。
 *
 * 内核 writer 对桥接信封格式中立；这里把 fish 群聊桥接剥壳（unwrapBridge）作为钩子
 * 注入，采集链路与离线脚本统一从这里落库，避免各处重复拼 options。
 */

import { ingestSession } from '../core/store/writer.js'
import { unwrapBridge } from './ingest/text.js'
import { ALL_FEATURES_ON } from '../core/config.js'

/**
 * 把 fish 翻译器产出的中立帧 / 条目落进帧库。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} parsed parseSession 产出的 { session, frames, stats }
 * @param {{batchId?:string, compactionId?:string, seqRange?:string, nicknameIdResolver?:(ctx:object)=>string|null}} [meta]
 * @param {object} [features] 功能开关；缺省视为全开（内核直调兼容），运行时由适配层传入默认全关的 features。
 * @param {{stopSingle?:string[], synonyms?:string[][]}} [custom] 本机追加词表
 */
export function writeSession(db, parsed, meta = {}, features = ALL_FEATURES_ON, custom = {}) {
  const options = { features, custom }
  // 桥接剥壳受 bridgeUnwrapEnabled 闸；关闭时原样保留正文与 speaker。
  if (features.bridgeUnwrapEnabled) options.unwrapBridge = unwrapBridge
  // 昵称反查补号回调；缺省不注入，落库层按无 resolver 处理。
  if (typeof meta.nicknameIdResolver === 'function') options.nicknameIdResolver = meta.nicknameIdResolver
  return ingestSession(db, parsed, meta, options)
}
