/**
 * parse.js —— fish v4 流水翻译器：解压后的 JSONL 事件 → 中立帧 / 条目模型（主稿 6.4 行→帧映射）。
 *
 * 本文件是 fish 适配层：只认 fish v4 事件类型（turn/start、user/message、assistant/message、
 * tool/call、tool/result …）。产出的帧 / 条目结构喂给中立内核 writer；换宿主另写翻译器。
 *
 * 口径：
 *   - 帧按 turn 归组；以 turn/start 后第一条真用户消息为一帧。
 *   - inbound 只取 source.kind === 'user' 的真用户消息；其余 kind 为注入，记 injections，不进正文。
 *   - outbound 取 assistant/message 的 text 块；reasoning 单列 thinking 标记（has / chars / ts），不进正文。
 *   - tool/call 与 tool/result 按 callId / toolCallId 配对，提炼工具名 + 出错标记 + 结果字数进 toolRefs，全文不存。
 *   - fish-wake 单列 wake 记录，不进 inbound 正文。
 *   - 坏行跳过并计数；半成品批次由上层校验，不进检索候选（O-16）。
 */

import {
  contentText,
  splitDateTime,
  hashText,
  looksLikeSecret,
  toEpochMs,
  normalizeTimeZone,
} from '../../core/ingest/text.js'
import { identityOf, sceneOf, isReceiptShell } from './text.js'

/**
 * @param {string} text 解压后的 JSONL 文本
 * @param {{id?:string, file?:string, size?:number}} meta
 * @param {{timeZone?:string}} [options]
 */
export function parseSession(text, meta = {}, options = {}) {
  const timeZone = normalizeTimeZone(options.timeZone)
  const sessionId = String(meta.id || '')
  const channelMap = options.channelMap
  const groupKeywords = options.groupKeywords

  const events = []
  let badLines = 0
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim()
    if (!line) continue
    try {
      events.push(JSON.parse(line))
    } catch {
      badLines++
    }
  }

  const session = {
    id: sessionId,
    createdAt: 0,
    cwd: '',
    scene: 'private',
    agentPreset: '',
    title: '',
  }
  const frames = new Map()
  const calls = new Map()
  const stats = {
    lines: events.length,
    userMsgs: 0,
    assistantMsgs: 0,
    injections: 0,
    toolCalls: 0,
    toolResults: 0,
    badLines,
  }

  let currentTurn = 0
  let currentFrame = null

  const frameFor = (turn, ts) => {
    const key = turn > 0 ? turn : 0
    if (!frames.has(key)) {
      const frameId = `${sessionId}:t${key || 'seed'}`
      const { date, time } = splitDateTime(ts, timeZone)
      const frame = {
        frameId,
        sessionId,
        seq: key,
        turn: key,
        ts: ts || 0,
        date,
        time,
        cwd: session.cwd,
        scene: session.scene,
        title: '',
        entries: [],
        wake: [],
        toolRefs: [],
        injections: [],
        messageCount: 0,
        partial: key === 0,
      }
      frames.set(key, frame)
    }
    return frames.get(key)
  }

  const emptyThinking = () => ({ has: false, chars: 0, ts: 0, text: '' })

  // 有效 seq：非空整数（fish v4 事件序号）。缺失时返回 null，由上层派生稳定占位，
  // 避免 entryId 落成 `session:undefined` 撞主键、seq 列落 NULL 归并错乱。
  const validSeq = (raw) => {
    if (raw === null || raw === undefined || raw === '') return null
    const n = Number(raw)
    return Number.isInteger(n) ? n : null
  }

  // 缺 seq 时的稳定后缀：事件行号 + 正文短哈希；行序在同一 JSONL 重采时稳定，哈希防行号漂移撞键。
  const seqSuffix = (seq, idx, bodyHash) => (seq !== null ? String(seq) : `x${idx}-${bodyHash.slice(0, 8)}`)

// X6-1 撤回墓碑识别位：候选字段与撤回类事件 type。当前 v4 流水不带这些信号，
// 分支默认空转、不改变现有行为；以后宿主推送撤回标记时按此打碑，读时已有 tombstone=0 自过滤。
const WITHDRAW_FIELDS = ['deleted', 'recalled', 'withdrawn', 'removed', 'revoked']
const WITHDRAW_TYPE_RE = /(recall|recalled|withdraw|withdrawn|delete|deleted|remove|removed|revoke|revoked|撤回)/i

const isTruthyFlag = (v) => {
  if (v === true || v === 1 || v === 'true' || v === 'yes') return true
  return typeof v === 'string'
    && ['deleted', 'recalled', 'withdrawn', 'removed', 'revoked'].includes(v.toLowerCase())
}

/** 预留识别口：字段候选命中，或事件 type 属撤回 / 删除类。当前真机流水均不命中。 */
function detectWithdrawal(e, data) {
  for (const k of WITHDRAW_FIELDS) {
    if (isTruthyFlag(e[k]) || isTruthyFlag(data[k])) return true
  }
  return WITHDRAW_TYPE_RE.test(String(e.type ?? ''))
}

/**
 * X6-3 replace 区间：surfaceOp={op:'replace',startSeq,endSeq}，端点含闭区间。
 * 返回被替换 seq 展开集合；append / 无 op 返回空数组。
 */
function replacedSeqsOf(e, data) {
  const op = e.surfaceOp ?? data.surfaceOp
  if (!op || typeof op !== 'object' || op.op !== 'replace') return []
  const start = Number(op.startSeq)
  const end = Number(op.endSeq)
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < 0) return []
  const lo = Math.min(start, end)
  const hi = Math.max(start, end)
  const seqs = []
  for (let s = lo; s <= hi; s++) seqs.push(s)
  return seqs
}

  for (let idx = 0; idx < events.length; idx++) {
    const e = events[idx]
    const type = String(e.type ?? '')
    const data = e.data ?? {}
    const ts = toEpochMs(e.time)

    switch (type) {
      case 'session':
        session.id = String(e.id ?? sessionId)
        session.createdAt = toEpochMs(e.createdAt) || ts
        session.cwd = String(e.cwd ?? '')
        session.agentPreset = String(e.agentPreset ?? '')
        session.scene = sceneOf({}, e, { channelMap, groupKeywords, title: session.title })
        break

      case 'turn/start':
        currentTurn = Number(data.turn) || currentTurn
        currentFrame = frameFor(currentTurn, ts)
        break

      case 'session/title':
        session.title = String(data.title ?? session.title).trim()
        // 标题晚于 session 事件到达：映射未命中时按标题兜底重算场景，末尾统一回填帧与身份。
        session.scene = sceneOf({}, { id: session.id, agentPreset: session.agentPreset }, {
          channelMap, groupKeywords, title: session.title,
        })
        break

      case 'user/message': {
        const source = data.source ?? {}
        const kind = String(source.kind ?? '')
        const rpc = String(source.rpcId ?? '')
        // 消息自带 source.scene：映射优先，其次沿用事件场景（高于标题兜底）；末尾统一回填身份。
        if (source.scene) {
          session.scene = sceneOf(source, { id: session.id, agentPreset: session.agentPreset, title: session.title }, { channelMap, groupKeywords })
        }
        const body = contentText(data.content)
        if (!body) break

        // 发言者稳定 id（QQ 号 / userId）：离线 v4 流水当前不带这类字段（D12），列先预留；
        // 桥消息以后能带 id 时从下列候选取，取不到留空。不接实时成员表、不按 id 合并身份。
        const userId = String(
          source.userId ?? source.senderId ?? source.peerId ?? source.from
          ?? data.userId ?? data.senderId ?? data.peerId ?? '',
        )

        // rpcId 以 wake-/proactive-/carry- 开头：唤醒、主动搭话、换房提示，属壳子注入。
        const rpcNoise = /^(wake|proactive|carry)(-|$)/.test(rpc)
        // 纯回执壳：整段是「刚才那间房…你回过了」转述信封，无新原话，判注入不进正文。
        const receiptShell = isReceiptShell(body)

        if (kind === 'user' && !rpcNoise && !receiptShell) {
          stats.userMsgs++
          currentFrame = frameFor(currentTurn, ts)
          const { date, time } = splitDateTime(ts, timeZone)
          const withdrawn = detectWithdrawal(e, data)
          const replacedSeqs = replacedSeqsOf(e, data)
          const seq = validSeq(e.seq)
          const bodyHash = hashText(body)
          currentFrame.entries.push({
            entryId: `${sessionId}:${seqSuffix(seq, idx, bodyHash)}`,
            frameId: currentFrame.frameId,
            seq: seq ?? -(idx + 1),
            role: 'inbound',
            speaker: '',
            userId,
            identity: identityOf(source, session.scene),
            sourceKind: kind,
            text: body,
            textNorm: '',
            textHash: bodyHash,
            ts,
            date,
            time,
            thinking: emptyThinking(),
            toolRefs: [],
            injections: [],
            tombstone: withdrawn,
            replacedSeqs,
          })
          currentFrame.messageCount++
        } else if (kind === 'fish-wake') {
          const target = currentFrame ?? frameFor(0, ts)
          target.wake.push({ at: ts, source: kind })
        } else {
          stats.injections++
          const target = currentFrame ?? frameFor(0, ts)
          target.injections.push({ kind, rpcId: rpc || undefined, shell: receiptShell ? 'receipt' : undefined, chars: body.length, ts })
        }
        break
      }

      case 'assistant/message': {
        stats.assistantMsgs++
        const content = Array.isArray(data.message?.content) ? data.message.content : []
        const body = contentText(content)
        let reasoningChars = 0
        let reasoningTs = 0
        const reasoningParts = []
        for (const part of content) {
          if (part?.type === 'reasoning' && typeof part.text === 'string') {
            if (part.text) reasoningParts.push(part.text)
            reasoningChars += part.text.length
            reasoningTs = ts
          }
        }
        const reasoningText = reasoningParts.join('\n')
        currentFrame = currentFrame ?? frameFor(currentTurn, ts)
        const { date, time } = splitDateTime(ts, timeZone)
        const withdrawn = detectWithdrawal(e, data)
        const replacedSeqs = replacedSeqsOf(e, data)
        const seq = validSeq(e.seq)
        const bodyHash = hashText(body || '')
        const base = {
          entryId: `${sessionId}:${seqSuffix(seq, idx, bodyHash)}`,
          frameId: currentFrame.frameId,
          seq: seq ?? -(idx + 1),
          role: 'outbound',
          speaker: 'model',
          userId: '',
          identity: 'model',
          sourceKind: 'model',
          textNorm: '',
          ts,
          date,
          time,
          toolRefs: [],
          injections: [],
          tombstone: withdrawn,
          replacedSeqs,
        }
        if (body) {
          currentFrame.entries.push({
            ...base,
            role: 'outbound',
            text: body,
            textHash: bodyHash,
            thinking: { has: reasoningChars > 0, chars: reasoningChars, ts: reasoningTs, text: reasoningText },
          })
          currentFrame.messageCount++
        } else if (reasoningChars > 0) {
          // 只有思考没有正文：挂 thinking 标记，不进正文检索。
          currentFrame.entries.push({
            ...base,
            role: 'outbound',
            text: '',
            textHash: bodyHash,
            thinking: { has: true, chars: reasoningChars, ts: reasoningTs, text: reasoningText },
          })
        }
        break
      }

      case 'tool/call': {
        stats.toolCalls++
        const callId = String(data.callId ?? data.toolCallId ?? '')
        const name = String(data.name ?? '')
        if (callId && name && !looksLikeSecret(name)) calls.set(callId, name)
        break
      }

      case 'tool/result': {
        stats.toolResults++
        const msg = data.message ?? {}
        const callId = String(msg.toolCallId ?? msg.callId ?? '')
        const name = calls.get(callId) ?? '未知工具'
        const resultChars = contentText(msg.content).length
        currentFrame = currentFrame ?? frameFor(currentTurn, ts)
        currentFrame.toolRefs.push({
          tool: name,
          callId,
          isError: Boolean(msg.isError || data.error),
          resultChars,
          pointer: null,
        })
        break
      }

      default:
        // 其余类型不进正文：
        //   system/message / developer/message / request/header / request/context：系统上下文、工具注册表、模型配置；
        //   agent/inbox/spliced：宿主把多条 inbound 拼进下一轮的投递副本，可能与正式 user/message 重复，
        //                        首版以 user/message 为准，回放副本不重复入库（T4 复核重复率后再定是否去重合并）；
        //   step/start / step/end / job/* / workspace/changes / permission/preset 等：流程与状态事件。
        break
    }
  }

  const framesOut = [...frames.values()]
  for (const f of framesOut) {
    f.title = session.title
    f.scene = session.scene
    // 场景在标题 / 映射到达后才定稿：按最终场景回填 inbound 身份（群=heard，私=owner）。
    for (const en of f.entries) {
      if (en.role === 'inbound') en.identity = identityOf({ kind: en.sourceKind }, session.scene)
    }
  }
  return { session, frames: framesOut, stats }
}
