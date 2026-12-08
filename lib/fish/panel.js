/**
 * fish/panel.js —— 心海面板后端（路线 B：自带本地 web 服务）。
 *
 * 与动作面同一套两层配置：
 *   cordis.patch.yml 的 config → 部署默认（需重启生效）
 *   $DSH_HOME/state/<pkg>/settings.json → 稀疏覆盖层（面板写入，即时生效）
 *
 * 只挂两条本机回环路由：
 *   GET  /api/dsh-fish-xinhai/state    只读快照（库规模 / 生效配置 / 默认值 / 注册工具）
 *   POST /api/dsh-fish-xinhai/settings  写一个白名单路径（value=null = 删除覆盖，回落部署默认）
 *
 * 安全口径：
 *   - Host 必须是回环主机；写操作再校验同源（sec-fetch-site / Origin / Referer 主机比对），挡跨站 CSRF 与 DNS rebinding。
 *   - 焊死项（受众门矩阵 / cwd 墙 / 写库门 / 脱敏口径 / 出厂全关）不进白名单，面板写不进来。
 *   - 快照只给计数与路径存在性，不带原文 / 昵称 / userId / 会话 id。
 */

import { readFile, mkdir } from 'node:fs/promises'
import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { writeFileAtomic } from '../core/fs/atomic.js'
import { DEFAULTS } from '../core/config.js'
import { diagInfo } from '../core/recall/gc.js'

/** 包名：state 目录与面板路由都以它为根。 */
export const pkg = 'dsh-fish-xinhai'

const STATE_PATH = `/api/${pkg}/state`
const SETTINGS_PATH = `/api/${pkg}/settings`
const ACTION_PATH = `/api/${pkg}/action`
const NO_CACHE = { 'cache-control': 'no-store' }
const MAX_BODY_BYTES = 16384

/** 默认允许的回环主机名。 */
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '::1']

/* ------------------------------------------------------------------ */
/* 版本                                                                */
/* ------------------------------------------------------------------ */

export const VERSION = (() => {
  try {
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))
    return typeof manifest.version === 'string' && manifest.version !== '' ? manifest.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
})()

/* ------------------------------------------------------------------ */
/* 白名单：面板允许写的配置路径                                          */
/* ------------------------------------------------------------------ */

const FEATURE_KEYS = Object.keys(DEFAULTS.features)
const BUDGET_KEYS = Object.keys(DEFAULTS.budget)
const RECALL_KEYS = Object.keys(DEFAULTS.recall)
const FUSION_KEYS = Object.keys(DEFAULTS.relevance.fusion)
const IDENTITY_KEYS = Object.keys(DEFAULTS.relevance.identity)
const BM25_KEYS = Object.keys(DEFAULTS.relevance.bm25)
/** 进阶档标量权重 / 阈值（折叠进面板，警示「不懂别动」）。 */
const RELEVANCE_SCALAR = [
  'minScore', 'relaxFactor', 'phraseIdfFloor', 'coverageDemoteLambda',
  'weakBand', 'marginGap', 'coverageTagFloor',
]
const CUSTOM_KEYS = ['stopSingle', 'synonyms', 'aliases']

/** 递归取对象自有键路径段集合。 */
function allowedLeafPaths() {
  const paths = new Set()
  for (const k of FEATURE_KEYS) paths.add(`features.${k}`)
  for (const k of BUDGET_KEYS) paths.add(`budget.${k}`)
  for (const k of RECALL_KEYS) paths.add(`recall.${k}`)
  for (const k of RELEVANCE_SCALAR) paths.add(`relevance.${k}`)
  for (const k of FUSION_KEYS) paths.add(`relevance.fusion.${k}`)
  for (const k of IDENTITY_KEYS) paths.add(`relevance.identity.${k}`)
  for (const k of BM25_KEYS) paths.add(`relevance.bm25.${k}`)
  for (const k of CUSTOM_KEYS) paths.add(`custom.${k}`)
  paths.add('audience.whitelist')
  paths.add('audience.blacklist')
  return paths
}

const ALLOWED_PATHS = allowedLeafPaths()

/** 路径是否在面板白名单内；未知 / 焊死路径一律拒收。 */
export function isAllowedPath(path) {
  return typeof path === 'string' && ALLOWED_PATHS.has(path)
}

/* ------------------------------------------------------------------ */
/* 两层覆盖层                                                          */
/* ------------------------------------------------------------------ */

/** 状态目录：$DSH_HOME/state/<pkg>，与其它插件同级。 */
export function stateDirectory() {
  const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh')
  return join(home, 'state', pkg)
}

/**
 * 稀疏覆盖层文件：只存面板显式改过的键，缺省字段回落部署配置。
 * 读-改-写在同一条 promise 链上串行，两个并发改动不会互相覆盖。
 */
export class FileStore {
  constructor(location) {
    this.location = location
    this.pending = Promise.resolve()
    this.latest = null
  }

  get file() {
    return join(this.location.dir, this.location.file)
  }

  read() {
    const run = this.pending.then(async () => {
      if (this.latest !== null) return this.latest
      const value = await this.readRaw()
      this.latest = value
      return value
    })
    this.pending = run.then(() => undefined, () => undefined)
    return run
  }

  async readRaw() {
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8'))
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  mutate(mutator) {
    const run = this.pending.then(async () => {
      const current = this.latest ?? (await this.readRaw())
      const next = mutator(current) ?? current
      await mkdir(this.location.dir, { recursive: true })
      await writeFileAtomic(this.file, JSON.stringify(next, null, 2) + '\n', 'utf8')
      this.latest = next
      return next
    })
    this.pending = run.then(() => undefined, () => undefined)
    return run
  }
}

/** 深拼：override 逐层盖到 base 上；返回新对象，不改入参。 */
export function deepMerge(base, override) {
  const out = { ...(base && typeof base === 'object' ? base : {}) }
  if (!override || typeof override !== 'object') return out
  for (const [key, value] of Object.entries(override)) {
    if (value && typeof value === 'object' && !Array.isArray(value) &&
      out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = deepMerge(out[key], value)
    } else {
      out[key] = value
    }
  }
  return out
}

function setByPath(layer, parts, value) {
  let node = layer
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]
    if (!node[seg] || typeof node[seg] !== 'object' || Array.isArray(node[seg])) node[seg] = {}
    node = node[seg]
  }
  node[parts[parts.length - 1]] = value
}

function deleteByPath(layer, parts) {
  let node = layer
  for (let i = 0; i < parts.length - 1; i++) {
    node = node?.[parts[i]]
    if (!node || typeof node !== 'object') return
  }
  delete node[parts[parts.length - 1]]
}

/* ------------------------------------------------------------------ */
/* 回环校验与报文                                                       */
/* ------------------------------------------------------------------ */

/** Host 头里的裸主机名；裸 IPv6（两个及以上冒号）不按 host:port 剥端口。 */
function bareHost(host) {
  const text = String(host ?? '').split(',')[0]?.trim() ?? ''
  if (text === '') return ''
  const lower = text.toLowerCase()
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(lower)
  if (bracketed) return bracketed[1]
  if (/^[0-9a-f:]+$/.test(lower) && (lower.match(/:/g) ?? []).length >= 2) return lower
  return lower.replace(/:\d+$/, '')
}

/** 从 Origin / Referer 头取裸主机名；坏件回空串。 */
function sourceHost(header) {
  const raw = String(header ?? '').trim()
  if (!raw) return ''
  try { return bareHost(new URL(raw).host) } catch { return '' }
}

/** 面板请求是否来自本机回环。Host 必须是回环主机名。 */
export function isAdmitted(request) {
  const host = bareHost(request?.headers?.host)
  if (host === '') return false
  return LOOPBACK_HOSTS.some((entry) => host === entry)
}

/**
 * 写操作同源校验：挡跨站 CSRF / DNS rebinding。
 * - sec-fetch-site 存在且非 same-origin / none → 拒；
 * - Origin 存在时主机必须等于请求 Host；Origin 缺失回落 Referer；
 * - 两者都无头（curl / 本体内部直连）放行，不误伤非浏览器调用。
 */
export function isSameOrigin(request) {
  const headers = request?.headers ?? {}
  const site = String(headers['sec-fetch-site'] ?? '').toLowerCase()
  if (site && site !== 'same-origin' && site !== 'none') return false
  const target = bareHost(headers.host).toLowerCase()
  if (!target) return false
  const origin = sourceHost(headers.origin)
  if (origin) return origin === target
  const referer = sourceHost(headers.referer)
  if (referer) return referer === target
  return true
}

function writeJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...NO_CACHE })
  res.end(JSON.stringify(body))
}

async function readJsonBody(request, limit = MAX_BODY_BYTES) {
  const chunks = []
  let received = 0
  try {
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      received += buffer.byteLength
      if (received > limit) return { ok: false, error: '请求体过大' }
      chunks.push(buffer)
    }
  } catch {
    return { ok: false, error: '无法读取请求体' }
  }
  if (chunks.length === 0) return { ok: false, error: '需要一个 JSON 请求体' }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { ok: true, value: parsed }
      : { ok: false, error: '请求体必须是 JSON 对象' }
  } catch {
    return { ok: false, error: '请求体不是合法 JSON' }
  }
}

/* ------------------------------------------------------------------ */
/* 只读快照                                                             */
/* ------------------------------------------------------------------ */

function libraryCounts(db) {
  const count = (sql) => {
    if (!db) return 0
    try { return Number(db.prepare(sql).get()?.c ?? 0) } catch { return 0 }
  }
  return {
    entries: count('SELECT COUNT(*) c FROM entries WHERE tombstone = 0'),
    frames: count('SELECT COUNT(*) c FROM frames'),
    sessions: count('SELECT COUNT(DISTINCT sessionId) c FROM frames'),
    entities: count('SELECT COUNT(*) c FROM entities'),
  }
}

/** 组装只读状态快照。面板与工具读同一份口径；不泄原文 / 昵称 / userId / 会话 id。 */
export function buildState(wiring) {
  const cfg = wiring.cfg
  const db = wiring.store?.db ?? null
  const diag = diagInfo(db, wiring.paths, { features: cfg.features, storeReason: wiring.storeReason })
  return {
    ok: true,
    now: Date.now(),
    plugin: { name: pkg, entry: 'fish-xinhai', version: VERSION },
    effective: {
      budget: cfg.budget,
      recall: cfg.recall,
      relevance: cfg.relevance,
      custom: cfg.custom,
      audience: cfg.audience,
      features: cfg.features,
      autoCollect: cfg.autoCollect,
    },
    defaults: {
      budget: DEFAULTS.budget,
      recall: DEFAULTS.recall,
      relevance: DEFAULTS.relevance,
      custom: DEFAULTS.custom,
      audience: DEFAULTS.audience,
      features: DEFAULTS.features,
    },
    whitelist: [...ALLOWED_PATHS],
    tools: wiring.registeredTools.slice(),
    db: { ...diag.db, ...libraryCounts(db), paths: diag.paths, reasons: diag.reasons },
  }
}

/* ------------------------------------------------------------------ */
/* 路由注册                                                             */
/* ------------------------------------------------------------------ */

/**
 * 挂两条路由：读状态、改设置。
 * @returns {Function|null} 反注册回调；宿主没有 webServer 时返回 null。
 */
export function registerRoutes(ctx, wiring) {
  let webServer = null
  try {
    webServer = ctx.webServer ?? ctx.get?.('webServer') ?? null
  } catch {
    webServer = null
  }
  if (webServer === null || typeof webServer.register !== 'function') return null

  const register = (path, handler) => {
    try {
      return webServer.register({ kind: 'exact', path, handler })
    } catch (error) {
      wiring.logger?.warn?.(`${pkg}: 路由注册失败 ${path}: ${error?.message ?? error}`)
      return null
    }
  }

  const onState = register(STATE_PATH, (request, response) => {
    if (!isAdmitted(request)) return writeJson(response, 403, { ok: false, error: '禁止：来源不匹配' })
    const method = request.method === undefined ? 'GET' : request.method
    if (method !== 'GET' && method !== 'HEAD') return writeJson(response, 405, { ok: false, error: '方法不允许' })
    try {
      writeJson(response, 200, buildState(wiring))
    } catch (error) {
      writeJson(response, 200, { ok: false, error: error?.message ?? String(error) })
    }
  })

  // 管理动作通道：仅回环本机面板可调；动作白名单与受众兜底由内核 adminAction 闭包把关。
  const onAction = register(ACTION_PATH, async (request, response) => {
    if (!isAdmitted(request)) return writeJson(response, 403, { ok: false, error: '禁止：来源不匹配' })
    if (!isSameOrigin(request)) return writeJson(response, 403, { ok: false, error: '禁止：非同源来源' })
    if (request.method !== undefined && request.method !== 'POST') {
      return writeJson(response, 405, { ok: false, error: '方法不允许' })
    }
    const ct = String(request.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    if (ct !== 'application/json') return writeJson(response, 415, { ok: false, error: 'content-type 必须是 application/json' })
    const body = await readJsonBody(request)
    if (!body.ok) return writeJson(response, 400, { ok: false, error: body.error })
    const { action, args } = body.value
    if (typeof action !== 'string' || action === '') {
      return writeJson(response, 400, { ok: false, error: '缺少 action' })
    }
    if (typeof wiring.adminAction !== 'function') {
      return writeJson(response, 500, { ok: false, error: '管理通道未就绪' })
    }
    try {
      const res = await wiring.adminAction(action, args && typeof args === 'object' ? args : {})
      writeJson(response, 200, res)
    } catch (error) {
      writeJson(response, 200, { ok: false, error: error?.message ?? String(error) })
    }
  })

  const onSettings = register(SETTINGS_PATH, async (request, response) => {
    if (!isAdmitted(request)) return writeJson(response, 403, { ok: false, error: '禁止：来源不匹配' })
    if (!isSameOrigin(request)) return writeJson(response, 403, { ok: false, error: '禁止：非同源来源' })
    if (request.method !== undefined && request.method !== 'POST') {
      return writeJson(response, 405, { ok: false, error: '方法不允许' })
    }
    const ct = String(request.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    if (ct !== 'application/json') return writeJson(response, 415, { ok: false, error: 'content-type 必须是 application/json' })
    const body = await readJsonBody(request)
    if (!body.ok) return writeJson(response, 400, { ok: false, error: body.error })
    const { path, value } = body.value
    if (typeof path !== 'string' || path === '') {
      return writeJson(response, 400, { ok: false, error: '缺少 path' })
    }
    if (!isAllowedPath(path)) {
      return writeJson(response, 400, { ok: false, error: `未知或不可写字段 '${path}'` })
    }
    const parts = path.split('.')
    try {
      const next = await wiring.store.mutate((current) => {
        const copy = JSON.parse(JSON.stringify(current ?? {}))
        if (value === null || value === undefined) deleteByPath(copy, parts)
        else setByPath(copy, parts, value)
        return copy
      })
      wiring.layer = next
      // 重算生效配置并重挂工具 / 钩子；失败不阻断面板读。
      wiring.reload?.()
      writeJson(response, 200, buildState(wiring))
    } catch (error) {
      writeJson(response, 500, { ok: false, error: error?.message ?? String(error) })
    }
  })

  return () => {
    for (const off of [onState, onSettings, onAction]) {
      if (typeof off === 'function') {
        try { off() } catch { /* 宿主可能已拆除 */ }
      }
    }
  }
}
