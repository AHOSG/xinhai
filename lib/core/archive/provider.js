/**
 * archive/provider.js —— 档案来源兼容门面（T-62）。
 *
 * 枚举 `unset / local / trillion / both` 先留接口位；第一版只落 `local`（本机自有帧库）。
 * `trillion` / `both` 适配器留空未接：不双写、不读对方内部 index.db 表、不自动把检索结果灌进档案。
 * 双源并行取数（T-60）挂起，本门面只做来源解析与能力探测，不接检索链路。
 */

export const ARCHIVE_PROVIDERS = ['unset', 'local', 'trillion', 'both']

/** 归一 provider 名；非法 / 缺省回退 unset。 */
export function normalizeProvider(name) {
  const p = String(name ?? 'unset').toLowerCase().trim()
  return ARCHIVE_PROVIDERS.includes(p) ? p : 'unset'
}

/**
 * 解析档案来源门面。
 * - unset：未配置，回退本机 local；
 * - local：本机自有档案存储（帧库），已接通；
 * - trillion / both：适配器未接，wired=false，调用方不得据此双写或回读对方内部库。
 */
export function getArchiveProvider(name) {
  const provider = normalizeProvider(name)
  if (provider === 'local' || provider === 'unset') {
    return {
      provider,
      wired: true,
      kind: 'local',
      note: '本机自有档案存储（帧库）。',
    }
  }
  return {
    provider,
    wired: false,
    kind: 'unwired',
    note: `${provider} 适配器留空未接：不双写、不读对方内部库、不自动把检索结果灌入档案。`,
  }
}
