# dsh-fish-xinhai · 心海

fish 旁路长期记忆归档与检索补充层：离线副本隔离采集、SQLite 帧库、词法召回两步式动作面。

## 边界（锁定）

- 归一清洗、日期标注、标签字段化、侧车、指针化、切词 / 打分 / 排序全部心海自身代码实现。
- 不改 fish 本体 recall，不改 trillion / 全痕等任何他方插件的行为、配置与落盘，不回写对方 events / 库。
- 只通过宿主 v4 流水、本体 events 账本、本体派生标签、对方暴露的只读纯函数 / 接口取数，取来在心海侧归一入库。
- 心海报错 / 超时 / 库缺失 / 查不到，静默回退本体原有回忆链路，不向会话抛错、不打断本轮回复。

## 分层结构

中立内核与 fish 适配层分开：`core/` 不依赖任何宿主，可独立复用；`fish/` 只负责把 fish（dsh/cordis）契约、流水格式翻译成内核中立条目模型。换宿主时另写一份适配层即可，内核不动。

```
lib/
  core/                     中立内核（与宿主无关）
    config.js               起步阈值常量 + resolveConfig 覆盖合并（预算 / 衰减 / 相关度）
    db.js                   node:sqlite 连接、schema 版本校验、清库重建 / VACUUM 入口（按需加载 sqlite）
    schema.js               帧库 DDL（frames / entries / sidecar / entities / terms / recalls / query_log / ingest_batches）
    ingest/                 通用归一清洗、切词、实体抽取、日期/哈希等纯函数
    store/                  批次事务落库与写隔离（writer；桥接剥壳经钩子注入）
    recall/                 检索管线（查询归一、同义/人称扩展、BM25 打分、动作面、预算、回声、日志）
  fish/                     fish（dsh/cordis）适配层
    index.js                插件契约 apply(ctx)；只读 recall 口 her_xinhai + 手动采集口 her_xinhai_collect；降级兜底
    config.js               fish 数据目录路径推导（fishRoot / dshHome）
    store.js                落库包装：把 fish 桥接剥壳注入内核 writer
    ingest/                 v4 流水翻译器、身份/场景判定、群聊桥接剥壳、zstd 解压、sessions 采集枚举
test/                       纯函数单测与回归考卷（见 docs/regression.md）
```

## 数据目录（`~/.dsh-fish/xinhai/`）

- `frames.db`：SQLite 帧库（检索主用）。
- `cold/<sessionId>/`：原始 v4 zstd 副本 + 离线解析副本（双份留存）。
- `logs/`：采集批次日志、查询日志。

## 首版范围（已定稿）

- 采集：批次非实时、副本隔离；**手动入口** `her_xinhai_collect`（可全量或按 session 单补）；另接两路自动钩子——压缩落定事件单补、静止轮询兜底，分源开关 `autoCollect.onCompaction` / `autoCollect.onIdleScan`，默认全关，关闭时不挂监听、不起定时器。行→帧映射，注入记 `injections`，不进正文。
- 存储：SQLite；B2 身份字段、B3 侧车占位行、O-14 规则版实体、B6 指针化（未做）、C3 结构化日期；冷热分层，冷存不进首轮索引。
- 检索：BM25 + CJK 切词 + A1–A9；停用功能字（虚词 / 代词 / 高频泛动词）入库侧不进倒排、查询侧不进候选；实体 person 剔角色泛称 / 编号 / 残片。B1 复现回声、B4 受众门（工作区 cwd 默认隔离，群/私离线粗版）、B5 两步动作面；附录 D 的 O-1~O-10、O-14~O-17。
- 索引口径：`toolRefs`、`thinking` 只落帧级 / 条目元信息，不切词进 `terms` 倒排；reasoning 原文按会话落 `cold/<sessionId>/reasoning.jsonl` 冷存，`entries.thinkingRef` 存相对指针，原文不进正文列与倒排；「调取思考原文」的动作面尚未接，read/state 只给 has / 字数 / 时间戳元信息。
- 撤回标记：`tombstone` 列读时自过滤，但宿主撤回事件的采集与标碑写入未接，当前不产生墓碑条目。
- 动作面出口标记：list / find 每条摘录前挂小标记——`思`=带思考块；`↑`=同会话还有上一轮、`↓`=还有下一轮；`轮×N`=同一轮还有其余几条（同帧正文总条数）；`同簇×N`=同一件事的其余完全重复条目。同会话正文一字不差归一簇，检索只显代表一条、其余折叠不占行；不同措辞的近重复暂不归簇。`read` 每轮正文末尾挂一行「本轮工具：工具名（成功/出错，结果 N 字）」，按工具名聚合次数，只留痕迹、不带入参与结果全文；本轮没调工具则不挂。动作返回末尾附一行本次耗时（ms / s），供判断要不要换词再查。
- 暂缓：存量一次性导入（D4）、向量检索（D9）、前台回显（§12）、C 内嵌替换、独立进程桥、附录 E 二期机制。

## 装配

- 装好后把 `her_xinhai`（只读检索）与 `her_xinhai_collect`（手动归档）加进 `~/.dsh-fish/config.json` 的 `tools.allow`，工具面才会出现。
- 插件以 `link:` 挂到 profile 的 `node_modules`；`cordis.patch.yml` 为装配补丁。
- 起步阈值（出口预算、回声衰减、相关度门槛）可在 patch.yml 的 `config.budget / recall / relevance` 覆盖；自动采集开关与阈值走 `config.autoCollect`（`onCompaction` / `onIdleScan` 默认 false，`idleHours` 默认 6、`scanIntervalMs` 默认 30 分钟、`batchSize` 默认 5）；缺项或非法值回退内核默认，模板见 `cordis.patch.yml` 注释示例。
- 各项功能由 `config.features` 下的独立开关控制，**默认全部关闭**；详见下方「功能开关」一节。

## 功能开关（默认全关，由主人选择）

心海把入口、入库管线、召回打分拆成独立布尔开关，**出厂默认一个都不开**。插件与装配者不替主人决定：装到新主人处时，先由主人确认要启用哪几项，再在配置里逐项置 `true`（认 `true` / `'true'`，其余值回退关闭）。配置可平铺，也可包一层 `xinhai`。开关缺省值定义在内核 `lib/core/config.js`（`DEFAULTS.features`），装配注释模板见 `cordis.patch.yml`。

```yaml
# cordis.patch.yml → config（示例：只开检索、实体抽取；采集与自动钩子仍关）
xinhai:
  features:
    recallEnabled: true      # 检索工具 her_xinhai（list / find / state / read）
    collectEnabled: false     # 采集工具 her_xinhai_collect 与自动采集钩子
    entitiesEnabled: true      # 规则实体抽取入 entities 表
  autoCollect:
    onCompaction: false
    onIdleScan: false
```

### A · 入口开关

| 开关 | 对应功能 | 关闭后 |
| --- | --- | --- |
| `recallEnabled` | 检索工具 `her_xinhai`（list / find / state / read） | 不注册检索工具，她手上没有翻记忆入口；帧库仍可被采集写入 |
| `collectEnabled` | 采集工具 `her_xinhai_collect` 与自动采集钩子 | 不注册写库口；自动钩子一并不挂，没有后台采集活动 |

### B · 入库管线开关（只影响之后新采集；存量已落库不变，要回退需 refresh 重采）

| 开关 | 对应功能 | 关闭后 |
| --- | --- | --- |
| `thinkingColdEnabled` | reasoning 原文落 cold 独立 jsonl，库内存回查指针 | 思考元信息（有无 / 字数）仍记，但原文不落冷存、无指针 |
| `toolTraceEnabled` | 工具调用痕迹配对，落帧级 `toolRefs`（工具名 / 是否出错 / 结果字数） | 不记这轮调过什么工具；出口工具痕迹行自然无数据 |
| `entitiesEnabled` | 规则版实体抽取：@提及昵称、书名号作品、桥接说话人，入 `entities` 表 | 不抽实体；召回侧实体命中分量也无候选 |
| `clusterEnabled` | 完全重复条目归簇，出口同簇折叠 +「同簇×N」标记 | 重复条目不归簇、不折叠，各条独立出现 |
| `trivialFilterEnabled` | 短无意义条剔除：嗯 / 哦 / 啊、表情、纯标点等极短应答 | 这类短应答也会落库进候选 |
| `bridgeUnwrapEnabled` | 群聊桥接信封剥壳，拆出说话人昵称、取正文 | 桥接包裹原样保留进正文，不拆说话人 |

### C · 召回打分开关（只影响查询当下重排，不动库）

| 开关 | 对应功能 | 关闭后 |
| --- | --- | --- |
| `entityBoostEnabled` | 实体命中加分分量 | 打分不含实体分量，纯靠词面 |
| `recallBoostEnabled` | 复现回声：同一条被反复调取，窗口内次数压成软抬权 | 不记、不叠加复现权重 |
| `identityBoostEnabled` | 身份类型差异化权重（owner / heard / model / auto / plugin 等） | 各身份平权起步 |

### D · 展示出口开关（只影响返回文本，即时生效，不动库）

| 开关 | 对应功能 | 关闭后 |
| --- | --- | --- |
| `markersEnabled` | 行内小标记：思（带思考块）、↑（有上一轮）、↓（有下一轮）、轮×N（同轮其余几条）、同簇×N | 列表 / 定位结果不带这些提示标记，正文不变 |
| `toolTraceLineEnabled` | read 每轮正文末尾「本轮工具：…」痕迹行 | 出口不显工具行；与 B 档 `toolTraceEnabled` 区分：那是入库记不记，这是出口显不显 |
| `latencyLineEnabled` | 返回末尾一行本次耗时 | 不显耗时行（耗时仍记进查询日志） |

> 底层清洗细则（渠道标签、旧桥包裹拆解、路径占位、引用块占位、think 标签去痕、空白折叠）不外露成开关；要调优先改规则本身。阈值 / 权重（预算、衰减 τ、相关度门槛、BM25 饱和系数、分量融合权重）在样本攒够前不单列开关，走 `budget / recall / relevance` 覆盖链。

## 测试

`npm test`（`node --test test/`）。

## 运行要求与测试钩子

- 依赖 Node 内置 `node:sqlite`，需 **Node ≥ 22.5**；模块在函数内按需加载，版本不够或缺模块时插件走静默降级，不会顶层加载失败。
- `package.json` 的 `engines` 只在 npm 安装时校验，**Electron 宿主不会读它**；装到内嵌 Node < 22.5 的宿主时，`node:sqlite` 加载失败、帧库不可用，插件仍能加载但检索 / 采集口降级，日志 warn 会提示版本原因。
- 帧库带 schema 版本（`PRAGMA user_version`）；版本不符时拒绝打开并提示重建。`resetDatabase(path)` 提供清库重建入口（删 db 及 `-wal`/`-shm` 后重建表）。
- `vacuum(store)` 手动收缩帧库（回收墓碑 / 删除后的空闲页）；VACUUM 整库重写，不自动跑，归档清理后再调用。暂无「按保留期删旧条目 / 清过期冷存」的动作面，冷热淘汰策略未定，入口待策略落地后再接。
- 装配时可经 `config.openStore` 注入自定义建库函数，便于测试模拟「库不可用 / 临时库」；不传则用内核默认 `openDb`。
