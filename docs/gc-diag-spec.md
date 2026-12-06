# GC 清理 + 诊断口 落地规格（批次 5 · N8 / N4 / N5，2026-12-07 拍板）

## 基准（贯穿所有改动，不可违背）

- **不替主人选择**：能设开关就设开关，能提醒就提醒；删除类动作默认 dry-run，不默认删库内条目。
- 管理动作随 `her_xinhai` 注册（`recallEnabled` 闸注册面），主人侧；外人侧（`SIDE.GUEST`）由现有 `adminBlock` / 写库门拦住。
- **自动清理档只清冷存副本，永不自动删库内条目**；库条目连带删除只能由主人手动显式带参触发。
- 现有全量测试必须保持绿；新增动作出口纳入 `context-cost.test.mjs` 体积秤。

## 一、`gc` 动作（并入 `her_xinhai`，主人侧）

### 参数

| 参数 | 含义 | 默认 |
| --- | --- | --- |
| `session` | 只清该会话 | 空 = 全部候选 |
| `olderThan` | 保留最近 N 天；清早于 cutoff 的会话冷存 | 0 / 缺省 = 不按日期 |
| `maxBytesMb` | 冷存总量上限（MB）；超了从最旧会话开始删到线以下 | 0 / 缺省 = 不按大小 |
| `withEntries` | 是否连带删库内对应旧条目 | `false` |
| `confirm` | `true` 才真删；`false` 仅 dry-run 预览 | `false` |
| `vacuum` | 连带删条目后是否 VACUUM 收缩 | `false` |

### 计划与删除口径

- 冷存目录：`paths.cold/<sessionId>/`（zstd 副本 + reasoning.jsonl）。
- 扫描 cold 下每个会话目录：大小（字节）、目录 mtime；关联库内 committed 帧 / 条目数（`frames.sessionId`、`entries.sessionId`，`tombstone=0`）。
- 候选选择：`olderThan` cutoff 之前，或按 `maxBytesMb` 从最旧往上删到总量低于阈值；`session` 指定时只取该会话。两个条件可叠加（取交集）。
- **dry-run**（`confirm` 非 true）：不删任何文件 / 行；出口只列候选与释放预估，附提醒。
- **真删冷存**：移除候选会话的 cold 目录。
- **`withEntries=true`**：级联删库内该会话数据——`entries`（按 `sessionId`）→ `terms` / `entities` / `sidecar` / `recalls` 按 `entryId` / `frameId` 清；`frames` 按 `sessionId` 清；`ingest_batches` 对应会话批次一并清。删完按需 `vacuum`。
- 无候选：回「没有符合条件的冷存可清理。」

### 出口与提醒（不替选）

- dry-run：`预览清理：会话 <id> 冷存 <大小>（库内 <n> 条）；… 合计释放 <MB>。`
- 提醒行（`withEntries=false` 时挂）：`冷存删除后旧条目仍在库内、可被检索；要一并删条目，再次调用 gc 带 withEntries:true。`
- 真删冷存：`已清冷存 <k> 份，释放 <MB>。` + 上述提醒（若仍未连带）。
- 连带删条目：`已清冷存 <k> 份；连带删库条目 <m> 条（不可恢复）。` + 可选 `已 VACUUM 收缩。`
- 跳过项（库内无条目 / 目录缺失）单独列出。

## 二、自动清理（`autoCollect.gc` 子段）

配置落点 `autoCollect.gc`，合并进 `resolveConfig` 的 `autoCollect` 段：

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `autoGcEnabled` | `false` | 自动清理总开关；关则不跑 |
| `gcMaxBytesMb` | `0` | 冷存总量阈值（MB），0 = 不按大小清 |
| `gcOlderDays` | `0` | 保留天数，0 = 不按日期清 |

- 触发点：`runCollect` 收尾后顺带跑一次自动冷存清理（自动钩子回调不传 audience，按主人侧上下文）。
- **自动档只清冷存计划，绝不 `withEntries`**。
- 结果写 `info` / `warn` 日志，不进会话出口。

## 三、`diag` 动作（N4 + N5 合并，主人侧）

- 只读诊断口，外人侧拦。
- 出口字段：
  - **路径**：`fishRoot` / `dshHome` / `root` / `db` / `cold` / `logs`，各标存在与否。
  - **库**：`frames.db` 大小（MB）、frames 数、entries 数（`tombstone=0`）、cold 会话份数、cold 总大小。
  - **开关**：`features` 各键 true/false 逐行列出。
  - **降级原因**：store 打开失败 / schema 版本不符 / Node 版本不足（`process.versions.node` 对照 engines `>=22.5.0`）。
- 不暴露 userId 等隐私字段。

## 四、文件改动预估

- `lib/core/config.js`：`DEFAULTS.autoCollect` 加 `gc` 子段；`resolveConfig` 合并 `autoGcEnabled / gcMaxBytesMb / gcOlderDays`（数值走 clampInt，开关走 boolFlag）。
- 新增 `lib/core/recall/gc.js`：`scanCold(dir)`、`planGc(rows, { olderThanDays, maxBytesMb, session })`、`pruneCold(dir, ids)`、`deleteEntries(db, sessionIds)`、`diagInfo(db, paths)`；纯内核，路径由适配层传入，不绑宿主。
- `lib/core/recall/actions.js`：`gc` / `diag` 分发；复用 `adminBlock`；库条目级联删除 SQL 落在内核。
- `lib/fish/index.js`：parameters 加 gc / diag 参数；execute 分发 `runGc` / `runDiag`；`runCollect` 收尾调自动 gc；diag 拼出口文本。
- `lib/fish/auto-collect.js`：如需，留 gc 回调注入位。

## 五、测试

- `test/gc.test.mjs`：dry-run 不删；真删冷存；`olderThan` / `maxBytes` 选候选；`withEntries` 级联删条目与关联 terms / entities / sidecar / recalls；无候选；vacuum 可选；diag 字段齐全。
- 外人侧 `gc` / `diag` 拦截（补 `test/audience-gate.test.mjs`）。
- `context-cost.test.mjs`：gc / diag 出口字符上限。
- 全量 `npm test` 保持绿。

## 六、文档

- README：动作一览加 `gc` / `diag` 行 + 参数表；出口字符对照补 gc / diag 行；配置表加 `autoCollect.gc`；模块清单补 `gc.js`。
- CHANGELOG `0.3.9` 段回填 N8 / N4 / N5。
- `docs/regression.md` 补 gc / diag 口径。

## 本轮不做（挂起）

- 库内条目按保留期自动淘汰；近重复 Jaccard 聚类；X4 meta 表缓存 N/avgLen；N3 recluster 后台触发；N7 预设；N10 npm 发布。

## 七、版本与文档补全（2026-12-07 追加拍板）

### 版本
- `package.json` 0.3.8 → **0.3.9**；CHANGELOG 段标题同步 0.3.9。

### 默认立场（写进 README，不改任何默认值）
- 出厂全关，逐项由主人显式打开；**不替主人做决定、不擅自行动影响宿主或会话**。宁愿能力不生效，也不默认开启可能带来副作用的动作。
- N6 分歧点拍板：**不**做「recall 默认开、collect 默认关」；维持全关。

### 文档条目（本轮一并补掉，纯文档，不动默认开关）
- **N6**：README 顶部加 quick start（装完三步能用）；「默认全关」放在安装步骤第一行。
- **N9**：README 补一句隐私提示——墓碑采集未接，库内可能含已撤回内容、仍会被检索到。
- **N11**：写清 cwd 经 `normalizeCwd` 归一后是**精确等值**匹配（`f.cwd = ?`，非 LIKE 包含）；白名单数组列为可选增强，本轮不实现。
- **N12**：加一节与原话检索插件的分工——逐字核对用原话检索；模糊回忆 / 跨会话 / 省 token 用心海。
- **N14**：refresh 语义写清——`refresh=true` 强制重扫已归档会话；thinking cold 开关开时每次采集重写该会话 reasoning；墓碑未接，故不存在重采复活已撤回条目。
- **N15**：思考原文调取出口（后续批次已落地）——独立开关 `thinkingReadEnabled`（默认关），`read` 带 `thinking:true` 按 entryId 回捞本条，走 thinking 独立额度截断；`state` 不摊原文，缺副本 / 找不到中性回退。

### 发布（N10）
- **永久立场：不上 npm，不公开发布、不做公开推广**；不打公开 release 承诺，不写 npm 安装命令 / 包名推广。
- 分发仅限本地源码自取：README 只写本地 clone / junction / 手动覆盖升级路径；有人想用自然能找到，不主动对外铺渠道。
