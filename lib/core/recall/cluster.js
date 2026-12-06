/**
 * cluster.js —— 同簇折叠（O-7）：clusterId 相同的条目只保留首条，
 * 代表挂 clusterSize（结果集内同簇条数）；无簇条目各自成组。
 * 调用方保证输入已按优劣 / 时间排序；顺序沿用输入。
 */
export function collapseClusters(items) {
  const groups = new Map()
  for (const it of items) {
    const key = it.clusterId ?? `__${it.entryId}`
    const g = groups.get(key)
    if (g) g.push(it)
    else groups.set(key, [it])
  }
  const reps = []
  for (const g of groups.values()) {
    if (g.length > 1) g[0].clusterSize = g.length
    reps.push(g[0])
  }
  return reps
}
