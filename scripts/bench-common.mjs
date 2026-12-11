/**
 * 离线对照共用件（只读）：路径 / 正例池解析抽样 / 查询派生 / 档位构造。
 * 不写库、不改出厂默认；仅本机离线基准使用。
 */
import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { listSessionFiles, ingestFile } from '../lib/fish/ingest/collect.js'
import { prepareQuery } from '../lib/core/recall/query.js'
import { DEFAULTS } from '../lib/core/config.js'

export function rng(seedValue) {
  let a = seedValue >>> 0
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
export function shuffle(list, rand) {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

export function paths() {
  const dshHome = join(homedir(), '.dsh')
  return {
    dshHome,
    db: join(homedir(), '.dsh-fish', 'xinhai', 'frames.db'),
    settings: join(dshHome, 'state', 'dsh-fish-xinhai', 'settings.json'),
  }
}

export function openDb(dbPath) {
  return new DatabaseSync(dbPath, { readOnly: true })
}

export function loadLocalFeatures(settingsPath) {
  if (existsSync(settingsPath)) {
    try {
      const json = JSON.parse(readFileSync(settingsPath, 'utf8'))
      if (json?.features && typeof json.features === 'object') return { features: json.features, source: 'settings.json' }
    } catch {
      /* 坏件回落全真 */
    }
  }
  const allOn = Object.fromEntries(Object.keys(DEFAULTS.features).map((k) => [k, true]))
  return { features: allOn, source: 'all-on-fallback' }
}

/** 解析 v4 会话，committed 且未墓碑入正例池，其余进观察批。 */
export async function buildPool(db, { dshHome, sceneFilter = '', fileCap = 0 } = {}) {
  const committedIds = new Set(
    db
      .prepare(
        `SELECT e.entryId FROM entries e
         JOIN frames f ON f.frameId=e.frameId
         JOIN ingest_batches b ON b.batchId=f.batchId
         WHERE e.tombstone=0 AND b.status='committed'`,
      )
      .all()
      .map((r) => r.entryId),
  )
  const liveIds = new Set(db.prepare('SELECT entryId FROM entries WHERE tombstone=0').all().map((r) => r.entryId))
  const tombIds = new Set(db.prepare('SELECT entryId FROM entries WHERE tombstone=1').all().map((r) => r.entryId))

  const files = await listSessionFiles(dshHome)
  const pool = []
  const observation = []
  const emptyBody = { outbound: 0, inbound: 0 }
  const sessionList = fileCap > 0 ? files.slice(0, fileCap) : files

  for (const f of sessionList) {
    let doc
    try {
      doc = await ingestFile(f.file, { id: f.id })
    } catch (error) {
      observation.push({ role: 'parse', reason: `parse-fail:${String(error?.message ?? error).slice(0, 80)}` })
      continue
    }
    const scene = doc.session?.scene ?? 'private'
    for (const en of doc.frames.flatMap((fr) => fr.entries)) {
      const text = String(en.text ?? '').replace(/\s+/g, ' ').trim()
      if (!text) { emptyBody[en.role] = (emptyBody[en.role] ?? 0) + 1; continue }
      const base = { entryId: en.entryId, sessionId: f.id, role: en.role, scene, sourceKind: en.sourceKind, text }
      if (committedIds.has(en.entryId)) pool.push(base)
      else if (tombIds.has(en.entryId)) observation.push({ ...base, reason: 'tombstone' })
      else if (liveIds.has(en.entryId)) observation.push({ ...base, reason: 'live-uncommitted' })
      else observation.push({ ...base, reason: 'not-in-db' })
    }
  }

  if (sceneFilter) {
    for (let i = pool.length - 1; i >= 0; i--) {
      if (pool[i].scene !== sceneFilter) {
        observation.push({ ...pool[i], reason: 'scene-filtered' })
        pool.splice(i, 1)
      }
    }
  }
  return { pool, observation, emptyBody, files, committedIds, liveIds, tombIds }
}

/** inbound / outbound 均衡、会话打散的确定性抽样。 */
export function samplePool(pool, sampleN, seed) {
  const rand = rng(seed)
  const byRole = {
    inbound: shuffle(pool.filter((p) => p.role === 'inbound'), rand),
    outbound: shuffle(pool.filter((p) => p.role === 'outbound'), rand),
  }
  const picked = []
  let bi = 0, bo = 0
  const limit = Math.min(sampleN, pool.length)
  while (picked.length < limit && (bi < byRole.inbound.length || bo < byRole.outbound.length)) {
    if (bi < byRole.inbound.length && picked.length % 2 === 0) picked.push(byRole.inbound[bi++])
    else if (bo < byRole.outbound.length) picked.push(byRole.outbound[bo++])
    else if (bi < byRole.inbound.length) picked.push(byRole.inbound[bi++])
  }
  return picked
}

const FULL_LIMIT = 120
const SHORT_LIMIT = 12
export function deriveQuery(text, kind) {
  if (kind === 'full') return text.slice(0, FULL_LIMIT)
  const chunks = text.split(/[\s，。！？!?；;：:、…—()（）【】\[\]"“”'‘’#>*\-_/]+/).map((s) => s.trim()).filter(Boolean)
  return (chunks[0] ?? text).slice(0, SHORT_LIMIT)
}
export function contentTermN(q) {
  return prepareQuery(q).contentTerms.length
}

/** 档位构造：在 A 出厂默认上叠加指定开关；fusion 覆盖走运行时 opts，不落默认。 */
export function makeTier(name, { flags = {}, fusion = null } = {}) {
  return { name, features: { ...DEFAULTS.features, ...flags }, fusion }
}
export const TIER_A = { name: 'A_default', features: DEFAULTS.features }
