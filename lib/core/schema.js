/**
 * schema.js —— 帧库建表口径（D6 SQLite，D17 侧车落帧库内，一套库管正文与状态）。
 *
 * 表分组：
 *   frames        帧（一轮真用户消息 + 同轮 outbound）；帧级 toolRefs / injections 各存一份
 *   entries       条目（inbound 真用户 / outbound 正文；注入只记帧级 injections）
 *   sidecar       B3 判断状态独立侧车（type / verdict / refs / topic）
 *   entities      O-14 规则版命名实体（人名 / 外号 / 项目 / 地名）
 *   terms         倒排词项（字 + 双字，BM25 词频）
 *   recalls       B1 复现回声记录（本地持久化，不回写本体）
 *   query_log     O-10 查询日志（命中 / 未命中 / 动作面）
 *   ingest_batches 采集批次（O-16 写隔离：半成品批次不进检索候选）
 */

/** 帧库 schema 版本；结构不兼容时 +1，启动时按 user_version 校验，不一致拒绝服务。 */
export const SCHEMA_VERSION = 3

export const DDL = [
  `CREATE TABLE IF NOT EXISTS frames (
    frameId      TEXT PRIMARY KEY,
    sessionId    TEXT,
    seq          INTEGER,
    ts           INTEGER,
    date         TEXT,
    time         TEXT,
    cwd          TEXT,
    scene        TEXT,
    title        TEXT,
    firstSentence TEXT,
    topic        TEXT,
    messageCount INTEGER DEFAULT 0,
    clusterId    TEXT,
    lengthBucket TEXT,
    partial      INTEGER DEFAULT 0,
    hash         TEXT,
    toolRefs     TEXT,
    injections   TEXT,
    batchId      TEXT,
    createdAt    INTEGER
  )`,

  `CREATE TABLE IF NOT EXISTS entries (
    entryId      TEXT PRIMARY KEY,
    frameId      TEXT,
    sessionId    TEXT,
    seq          INTEGER,
    role         TEXT,
    speaker      TEXT,
    userId       TEXT,
    identity     TEXT,
    sourceKind   TEXT,
    text         TEXT,
    textNorm     TEXT,
    tags         TEXT,
    topic        TEXT,
    date         TEXT,
    ts           INTEGER,
    chars        INTEGER DEFAULT 0,
    clusterId    TEXT,
    hasThinking  INTEGER DEFAULT 0,
    thinkingChars INTEGER DEFAULT 0,
    thinkingTs   INTEGER,
    -- reasoning 原文冷存指针：<sessionId>/reasoning.jsonl（相对 cold 目录）；原文不进正文列与倒排
    thinkingRef   TEXT,
    toolRefs     TEXT,
    injections   TEXT,
    -- 互动关系：本条 @ 到的稳定号数组（JSON）；quotedUserIds 预留引用对象号，桥历史当前不落被引用者号，先留空框架
    mentionedUserIds TEXT,
    quotedUserIds TEXT,
    tombstone    INTEGER DEFAULT 0,
    textHash     TEXT,
    createdAt    INTEGER,
    UNIQUE(sessionId, seq, textHash)
  )`,

  `CREATE TABLE IF NOT EXISTS sidecar (
    entryId    TEXT PRIMARY KEY,
    frameId    TEXT,
    type       TEXT,
    verdict    TEXT,
    refs       TEXT,
    topic      TEXT,
    updatedAt  INTEGER
  )`,

  `CREATE TABLE IF NOT EXISTS entities (
    entityId   INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT,
    normalized TEXT,
    kind       TEXT,
    entryId    TEXT,
    frameId    TEXT,
    UNIQUE(normalized, entryId)
  )`,

  `CREATE TABLE IF NOT EXISTS terms (
    term    TEXT,
    entryId TEXT,
    tf      INTEGER DEFAULT 1,
    PRIMARY KEY (term, entryId)
  )`,

  // 字符三元组预存（A2 trigram 覆盖度）：入库时按 textNorm 算好，查询读现成集合，不再每条候选现翻正文。
  `CREATE TABLE IF NOT EXISTS trigrams (
    term    TEXT,
    entryId TEXT,
    PRIMARY KEY (term, entryId)
  )`,

  `CREATE TABLE IF NOT EXISTS recalls (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    refType  TEXT,
    refId    TEXT,
    at       INTEGER,
    UNIQUE(refType, refId, at)
  )`,

  `CREATE TABLE IF NOT EXISTS query_log (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    at        INTEGER,
    query     TEXT,
    action    TEXT,
    hitCount  INTEGER,
    latencyMs INTEGER,
    note      TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS ingest_batches (
    batchId      TEXT PRIMARY KEY,
    sessionId    TEXT,
    compactionId TEXT,
    seqRange     TEXT,
    status       TEXT,
    reason       TEXT,
    size         INTEGER,
    lineCount    INTEGER,
    createdAt    INTEGER,
    updatedAt    INTEGER
  )`,

  // X4 库统计缓存：key/value 存 N（entry_count）与 avgLen（avg_chars）；缺 / 失效回退全表聚合。
  `CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  )`,

  // 使用样本（标定用，脱敏骨架）：只记数字与结构，不存查询原句 / 正文 / entryId / 身份。
  // visitor_id 为首启随机匿名 id；trace_id 串同一次换词序列；open_rank 为 read 回挂最近 find 的位次。
  `CREATE TABLE IF NOT EXISTS usage_samples (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    at          INTEGER,
    visitor_id  TEXT,
    trace_id    TEXT,
    round       INTEGER,
    action      TEXT,
    term_count  INTEGER,
    unique_len  INTEGER,
    hit_count   INTEGER,
    candidate_k INTEGER,
    top3        TEXT,
    open_rank   INTEGER,
    latency_ms  INTEGER,
    terms       TEXT
  )`,

  `CREATE INDEX IF NOT EXISTS idx_entries_session_date ON entries(sessionId, date)`,
  `CREATE INDEX IF NOT EXISTS idx_entries_date ON entries(date)`,
  `CREATE INDEX IF NOT EXISTS idx_entries_topic ON entries(topic)`,
  `CREATE INDEX IF NOT EXISTS idx_entries_source ON entries(sourceKind)`,
  `CREATE INDEX IF NOT EXISTS idx_entries_frame ON entries(frameId)`,
  `CREATE INDEX IF NOT EXISTS idx_frames_session ON frames(sessionId)`,
  `CREATE INDEX IF NOT EXISTS idx_entities_norm ON entities(normalized)`,
  `CREATE INDEX IF NOT EXISTS idx_entities_entry ON entities(entryId)`,
  `CREATE INDEX IF NOT EXISTS idx_terms_term ON terms(term)`,
  `CREATE INDEX IF NOT EXISTS idx_terms_entry ON terms(entryId)`,
  `CREATE INDEX IF NOT EXISTS idx_trigrams_entry ON trigrams(entryId)`,
  `CREATE INDEX IF NOT EXISTS idx_recalls_ref ON recalls(refType, refId)`,
]

/** 初始化帧库：开启 WAL，执行建表语句，写入 schema 版本。 */
export function initSchema(db) {
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  // 采集写库与查询读库撞上锁时，最多等 3s 再报 SQLITE_BUSY，避免直接崩断检索。
  db.exec('PRAGMA busy_timeout = 3000')
  for (const stmt of DDL) db.exec(stmt)
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
}
