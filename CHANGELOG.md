# 更新清单（CHANGELOG）

0.x 阶段小步迭代；改动按「新增 / 修复 / 健壮性 / 测试」归类。阈值与权重出厂起步值不变，待真机样本分布攒够后再标定。

## [0.5.2] — 2026-12-07

检索链路六段分段计时 + 可选回挂桥本地历史发送者号；出厂默认开关不变，全量 271 用例绿。

- **检索链路六段分段计时**：一次查询拆成 query（解析 / 扩展）、recall（候选召回）、stats（库统计）、features（实体 / 回声映射）、score（打分）、rank（门槛 / 排序 / 折叠）六段计时，随结果回传 `timings`；动作面透传并并进 `query_log.note` 指纹（`q=…,r=…,s=…,f=…,sc=…,k=…` 毫秒，非有限值落 0），便于事后分清慢在召回还是打分；空候选查询也带齐六段。纯观测口径，不改分数、门槛与排序。
- **可选回挂桥历史发送者号（路线 B）**：新开关 `bridgeIdAttachEnabled`（出厂关）。采集解析之后、落库之前，按会话场次（群 / 私分池）+ ±30s 时间窗 + 归一原话（去 @ / 标点 / 空白，小写，只留字母数字中文）对齐桥本地历史 jsonl，把发送者号回挂到 inbound 条目；完全相等优先，其次互相包含，同分取时间更近；已有号不覆盖，对不上留空。历史目录缺失、读失败、坏行一律返回空池跳过，不抛错、不阻断采集，不构成硬依赖。离线存量导入与在线采集两条链路同构接入；桥历史目录可经 `bridgeHistoryDir` 覆盖，缺省按桥插件约定位置找。面板归采集组，配置模板补露该键。
- **测试**：新增 `test/bridge-history.test.mjs`（分池 / 坏行 / 无号跳过 / 目录缺失空池；时间窗命中与超窗不命中；群私分池不错配 / 已有号不覆盖 / 非 inbound 不动；@标点归一包含兜底；离线编排开关开回挂 / 开关关不读历史）；`test/recall.test.mjs` 补六段非负毫秒、空候选带齐段；`test/smoke.test.mjs` 补分段计时指纹出串 / 落空串 / 非有限落 0。全量 271 用例绿。

## [0.5.1] — 2026-12-07

0.4.4 / 0.5.0 代码审查 19 条分批修复（P0 受众门根因起六批收口），另含三元组入库预计算等性能小项与真机桥形态回放夹具；阈值与权重出厂起步值不变，全量 264 用例绿。

- **场景判定接权威场次映射**：新增 `lib/fish/ingest/channels.js` 读 fish 落盘的 `channels.json`，建 `sessionId → scene` 映射（兼容 `{version,list}` 与顶层数组两种结构，`sessionId ?? id`、`scene` 归一，`qq-group-` / `qq-private-` key 前缀兜底；缺文件 / 坏 JSON / 字段不全静默回空表）。判定优先级：映射 ＞ 事件自带 `source.scene` ＞ 标题关键词兜底（默认「群聊」）＞ 旧桥前缀 / channel / agentPreset 约定 ＞ `private`。离线解析末尾按定稿场景回填 inbound 身份（群=heard，私=owner）。
- **采集范围边界**：`collect.scope` 为 cwd 前缀白名单数组；枚举后逐份解首帧取 `session.cwd`，前缀树下保留、其他 workspace 排除，首帧读不到 cwd 保守排除。白名单为空时默认只采 `fishRoot` 目录树下会话；离线导入脚本同口径贯通。
- **运行时上下文修正**：受众上下文改从 `exec.agent.session.header` 取会话 id / cwd / agentPreset / 标题，不再读 DSH 契约里不存在的 `exec.source`；有执行上下文但解析不出会话 id 时保守按外人侧收紧（无 sessionId 全隐藏），不默认主人侧放行；直调 / 测试无上下文仍按主人侧兼容放行。
- **scene 进检索 WHERE 墙**：外人侧 `list` / `find` / `read` 在 SQL 层下推 `f.scene = 'group'`，私聊旧稿对群不可见（条目可见性仍由身份矩阵后滤）；`read` 相邻轮条目一并过身份可见性。
- **修复 gc 大小阈值交集语义（P2-12）**：`planGc` 在 `maxBytesMb>0` 参与时，日期过滤后的候选总量未超阈值则候选置空、释放 0 字节；仅当超阈值才从最旧往上剪到线以下。此前未超阈值也把整份日期集当清理候选，与规格「两条件取交集、超阈值才按大小清」不符。纯日期档（不设大小阈值）行为不变。
- **entryId 缺 seq 兜底（P1-7）**：`parseSession` 对缺 / 非整数 `seq` 的事件派生稳定后缀（事件行号 + 正文短哈希），`seq` 列落负向占位，避免 entryId 落成 `session:undefined` 撞主键、多条 NULL 互相归并；有正常序号的条目仍沿用原序号键。
- **正文列存剥壳原话（P1-5）**：入库 `entries.text` 列改存桥接剥壳后的 body（此前剥壳结果只进 `textNorm`，`text` 列仍是带抬头 / 说话人前缀 / 结尾指令的原始信封，read 出口带出壳）；read 与 list/find 摘录同源一致。原始信封由 cold zstd 副本整份留存，库内不另设 rawText 列；存量旧条目需 refresh 重采后更新。
- **已采会话增量比对重采（P1-6）**：`ingest_batches` 批次回写文件字节 size；手动采集与静止兜底扫描按 `sessionId → size` 指纹比对，未采或文件变大才重采，指纹一致跳过；写入层 seq 级归并幂等，重采不重复入库。`planBatch` 兼容旧 Set 与新 Map 两种已归档口径。
- **find 受众 / 目录过滤下推（P2-8）**：外人侧身份白名单（仅 `heard`）与当前群会话约束、未归类（cwd 空）排除下推到召回 SQL，先过滤再分页；`total` 只数可见折叠条目，与当前页口径一致，`offset` 续跑不跳条、不虚高全集计数。动作面保留身份矩阵后滤作双保险。
- **证据标注独立开关（P2-9）**：`[勉强对]` 弱证据标与 `对上 x%` 覆盖率来路句从 `markersEnabled` 拆出，改挂新开关 `evidenceTagEnabled`（出厂关）；行内小标记（思 / ↑ / ↓）与 read 时效注仍随 `markersEnabled`，命中结论 verdict 行不挂任何标注开关。面板展示组与配置模板同步补露该键。
- **list 空态区分库空 / 被拦（P2-10）**：范围内有条目但当前身份 / 目录全不可见时，出口走「这一圈没有对你可见的记忆」中性口径，不附报总数的规模行、不泄露存在性；只有范围内真无条目才回「目录为空」。
- **read / state 主人侧放行未归类条目（P2-11）**：主人侧显式传会话（session + 序号回退）时放开工作区等值墙，cwd 空的未归类条目可回读 / 查状态；外人侧仍受 cwd / scene 墙与身份矩阵拦住，未归类条目对群等同于不存在。
- **补 terms / entities 的 entryId 索引（P3-14）**：`schema.js` 幂等补 `idx_terms_entry ON terms(entryId)`、`idx_entities_entry ON entities(entryId)`；旧库开库经 `initSchema` 自动补索引，未升 schema 版本。重采 / refresh 清派生按 entryId 走索引，不再回表全扫。
- **批次计数区分新增 / 更新（P3-16）**：写入层插入前先按 entryId 查存在与否，真 INSERT 计入 `entries`、冲突 `ON CONFLICT DO UPDATE` 计入新返回字段 `updated`；此前用 `changes` 累加把更新也算成新增。批次返回回传 `size`（源会话文件字节，增量指纹口径，非库内写入字节）；`index.js` / `import-all.js` 汇总同步累加 `updated`。
- **pruneCold 路径越界校验（P2-13）**：删除前对 sessionId 归一化，拒绝绝对路径与含 `..` 的越界段，归一后路径必须仍在 coldDir 前缀内；不合规输入进 `rejected` 清单，不删目录外内容。动作面出口附「拒绝越界路径」提示。
- **倒排规模预期（P3-15，观察项）**：README 写明 CJK 实词单字 + 相邻双字滑窗全量入倒排的规模预期（词项行随条目近似线性增长）；万条级库先按实测跑检索性能基线，不在候选池 / 门槛 / 切词口径上提前收紧。后续评估方向（单字旁路、低频截断）挂钩性能基线任务，库量上来实测有压力再动。
- **trigram 打分纯优化（性能项）**：查询侧三元组集合提到 `prepareQuery` 级缓存一次，打分循环复用，不再每条候选重算查询三元组；融合权重 `trigram=0` 时跳过该分量的正文三元组现算。行为不变，只省重复运算；正文三元组仍按候选现算，预存 / 延后精排留待基线复测后再议。
- **三元组入库预计算（性能项）**：正文字符三元组从「每次查询现翻正文现算」挪到「入库时按 `textNorm` 算好存 `trigrams` 表」，查询批量读现成集合，不再每条候选现翻正文。集合与现算同源同口径，分数 / 门槛 / 排序不变，不筛候选、不误伤。新采集自动带；存量老条目由 `backfillTrigrams` 随开库延迟回填幂等补算，预存缺失时打分侧回退按正文现算兜底。重采覆盖 / 冲突更新时旧三元组随 terms / entities / sidecar 一起清重算。另起 `trigrams` 表（`term, entryId`，照 terms 结构），不复用 terms；代价是每条多存一份字符三元组，行量随正文长度增长。先收池到前几十条再精排的方案仍暂缓，留待万条基线复测后再议。
- **查询日志归因指纹（性能项）**：成功查询的 `query_log.note` 记一行插件版本 + 本次参与打分的分量开关（phrase / entity / identity / recall / coverageDemote，1/0）；失败仍记错误信息。便于事后分清变慢是「库长了」还是「加了打分分量」，不检索正文、不带身份信息。
- **场景识别约定文档补齐（P3-18）**：README 补「场景识别约定」小节，展开 channels.json 权威映射口径（两种结构 / `sessionId ?? id` / `qq-group:`·`qq-private:` key 前缀兜底 / 缺文件坏件非对象条目静默回空表）、`source.scene`、标题关键词兜底、旧桥前缀与 preset 约定、兜底 private，以及身份随定稿场景回填；出口字符对照注明两类标注分层闸——行内小标记挂 `markersEnabled`，弱证据 `[勉强对]` 与覆盖率来路句挂独立 `evidenceTagEnabled`，两者解耦，verdict 结论行不挂标注闸。
- **真机桥形态回放夹具（P3-19）**：新增 `test/bridge-replay.test.mjs`，用匿名化事件骨架（`session-<hex>` + `standard` + 信封文本，不写真人名 / 群号 / 路径）回放现行桥形态，落库后断言 scene / identity 定稿并经真实受众门验可见性：映射判群 heard 可见、model 隐藏；标题兜底判群；兜底私形态 owner 外人侧不可见；正文壳「群聊」字样不参与场景判定。
- **测试**：新增 `test/scene-identity.test.mjs`（映射优先 / 标题兜底 / 无信号私形态 / source.scene / 身份回填 / 优先级 / 映射两种结构与坏件兜底）、`test/collect-scope.test.mjs`（前缀内保留 / 外排除 / 读不到 cwd 排除 / 等值与目录边界 / 无白名单全枚举）；`test/audience-gate.test.mjs` 补同目录私聊帧对群外人不可见的 scene 墙用例；`test/config.test.mjs` 补 `collect.scope` 解析（默认空 / 去空去重 / 非数组回空）；`test/gc.test.mjs` 补大小未超阈值候选为空、交集档未超线不清理、交集超阈值只在日期集内剪旧的三条 planGc 用例；`test/ingest.test.mjs` 补缺 seq 条目 entryId 非 undefined 且唯一、有序号沿用原键；`test/writer.test.mjs` 补缺 seq 同文落库不撞主键、入库 text 列为剥壳原话；`test/actions.test.mjs` 补 read 出口只见剥壳原话；`test/collect.test.mjs` 补 Map 指纹一致跳过 / 变化重采；`test/auto.test.mjs` 补已采但文件变大的静止会话重采；`test/audience-gate.test.mjs` 补 P2-8 外人侧 find 分页 total 只数可见 heard、offset 续跑不跳条，P2-10 有条目但全被拦住时走中性文案且不报总数，P2-11 主人侧显式会话回读未归类条目、外人侧仍拦；`test/actions.test.mjs` 补 P2-9 证据标注随 `evidenceTagEnabled` 闸、与 `markersEnabled` 解耦，verdict 结论行不挂标注开关；`test/writer.test.mjs` 补 P3-16 重采更新不计新增、updated 计数与 size 回传，P3-14 两索引存在；`test/gc.test.mjs` 补 P2-13 越界 sessionId（`..` / 绝对路径）进 rejected、目录外诱饵文件不被删；`test/recall.test.mjs` 补 trigram 查询级缓存与逐字现算一致、`fusion.trigram=0` 时分量回 0、预存缺失回退现算且分量与读预存一致；`test/writer.test.mjs` 补三元组入库预存集合与现算一致、重采覆盖旧三元组随派生清理不残留、存量回填幂等二次不重复；`test/smoke.test.mjs` 补日志指纹带版本号且打分分量按开关出 1/0；`test/bridge-replay.test.mjs` 补真机桥形态落库后受众门回放四条（映射判群 heard 露 model 藏 / 标题兜底判群 / 兜底私形态外人侧不可见 / 正文壳字样不参与场景判定）。全量 264 用例绿。

## [0.5.0] — 2026-12-07

- **本地配置面板（路线 B：自带回环 web 服务）**：后端挂两条本机回环路由——`GET /api/dsh-fish-xinhai/state` 只读整份快照、`POST /api/dsh-fish-xinhai/settings` 写一个白名单路径（`value=null` 删除覆盖、回落部署默认）。前端设置卡分两层：日常档（20 个功能开关 + 预算 / 摘录 / 衰减 / 日常阈值 + 本机词表）与进阶档折叠区（融合 / 身份 / BM25 / 压线带权重，挂警示「不知道自己在调什么就别动」）。只读快照给条目 / 帧 / 会话 / 实体 / 冷存计数、路径存在性、已注册工具与降级原因，不带原文 / 昵称 / userId / 会话 id。面板覆盖层落 `$DSH_HOME/state/dsh-fish-xinhai/settings.json`，稀疏叠加在 `cordis.patch.yml` 部署配置之上；写入后重算生效配置、刷新预算、先卸后重挂工具与自动钩子。焊死项（受众门身份矩阵、cwd 精确等值墙、写库门判定、脱敏口径、出厂默认全关）不进白名单，面板写不进来。宿主无 `webServer` 服务时静默降级、不挂路由。`package.json` 经 `./client` 导出前端 bundle、`dsh.client` 声明 web 客户端（立即加载，locale 注入）。
- **整段子串命中分量**：新开关 `phraseBoostEnabled`（出厂关）。查询抽 ≥3 字连续 CJK 段（拉丁 / 数字整词已由 BM25 整词覆盖，不重复收），正文整段包含才记命中；段不含标点，`textNorm` 保留标点换行，includes 不会跨句 / 跨标点假连续。只抬排序，不单独开召回、不进硬门槛；按查询段数归一 0–1，融合权重 `fusion.phrase` 起步 0.6（待标定）。泛段下限 `relevance.phraseIdfFloor`（起步 0 = 不压，待标定）：段内双字最大 idf 低于该值视为到处都有的泛段，不给加成。返回 `phraseRaw` / `phraseN`。与 trigram 口径分开：trigram 是无序字符三元组集合，phrase 是连续字面整段，不重复计分。
- **日常档旋钮转可配**：list / find 条数（`budget.resultLimit` 默认 20、`resultLimitMax` 硬顶 50）、行摘录字数（`listClip` 60 / `findClip` 120 / `refClip` 120）、read 翻轮边界（`aroundMin` -1 / `aroundMax` 2）、首轮空候选放宽系数（`relevance.relaxFactor` 0.6）由硬编码改走配置，缺项 / 非法回退内核默认并带范围钳制。进阶档（融合 / 身份权重、BM25 k1/b、phraseIdfFloor、coverageDemoteLambda）仍走 `relevance` 覆盖链，不懂别动。
- **本机追加词表**：`custom.stopSingle`（追加停用单字，只收单字）、`custom.synonyms`（追加同义组 `[基准, ...扩展]`，至少两词）只叠加、不动内置停用表 / 同义组；查询侧过滤与扩展、入库切词两侧共用。追加停用字只影响之后新采集，存量需 refresh 重采。离线脚本仍走独立 on/off 档，不经 yml 词表。
- **修复**：`relevance.phraseIdfFloor` 此前内核已支持但 `find` 动作面未传入，一直回退内核默认；现补传。
- **配置模板补露**：`cordis.patch.yml` 注释补此前漏列的 `weakBand / marginGap / coverageTagFloor / coverageDemoteLambda / phraseIdfFloor / fusion.phrase` 及新增日常档键。
- **测试**：新增 `test/config.test.mjs`（日常档键回退 / 钳制 / 上限抬升 / 翻轮纠正 / xinhai 包裹层）、`test/custom-vocab.test.mjs`（追加停用字不进频次与实词、追加同义组扩展、解析去空去重 / 单元素组过滤 / 缺省空表）；面板侧 `test/panel.test.mjs`（白名单放行 / 焊死项拒收、两层深拼、回环主机校验、覆盖层删键回落、只读快照计数与脱敏、前后端可写路径交叉对齐）、`test/client.test.mjs`（IIFE 注册、factory 产物、端点路径、zh/en 字典键一致）。全量 226 用例绿。

## [0.4.4] — 2026-12-07

命中强度出口分级（P3）+ 出口句式压缩：`find` 按轻重分两层——主判断给结论句与弱证据标，背景数进括号；不默认铺裸分。全量 192 用例绿。

### 出口标注
- **命中分布结论**：开头一行——首条覆盖率低于下限先判 `没对上大半`（分差再大也不夸突出）；其余按 `只有一条够上，无旁证`（单条，非不可靠、是没旁证）、`首条突出`（首末分差拉开）、`多条接近，词偏泛`（首尾挤在一起）分档。榜首 / 末位锚点分仍只走 `detail:true`。
- **弱证据两档分开**：放宽门槛才召回到的条目沿用尾行集合级「已放宽」（词不在库，换词）；过了严格门槛但贴线的条目逐条挂 `[勉强对]`（库里有但偏，收手）。两档区间不重叠。
- **位次与候选数进括号**：多条命中把位次并进条目括号 `(entryId · #k)`，不顶正文、不另起括号；尾行三数分开——`命中 M；候选 K`，未列全时才补 `显出 N`：M=过门槛折叠后命中总数，K=门槛前倒排沾边候选数；M>N 时附「余 X（offset 下一偏移）」（下一偏移 = 本次 offset + 已显出条数），避免把前几条当成全部。齐平不显显出数，零命中只留候选数。
- **余条翻页偏移**：`offset` 参数描述补 list/find 翻页口径（续跑取已取条数，collect 续跑同用）。
- **规模行压缩**：有归档 `（N 条[，壳 M][ · 日期范围]）`；隔壁行 `；隔壁 K 条（正文 a / 壳 b），不参与检索`；空库两档 `（本目录无归档…）` / `（库内无归档）`。命中 / 候选两个标签保留不省，避免两数混淆。
- **条目覆盖率来路句**：覆盖率（命中原查询双字词 ÷ 查询双字词数，单字滑窗不进覆盖率、仍参与打分）低于 `coverageTagFloor`（起步 0.3）的条目挂 `对上 x%[，靠扩展词对上]`，读数取整百分比；原词零命中、命中来自同义词扩展才补「靠扩展词对上」。只标注不过滤，达标 / 纯单字查询不挂；覆盖率不进条目括号。结论与覆盖率联动：首条也低覆盖时前置「没对上大半」。高频泛词压制另立停用表 / IDF，不走覆盖率。
- **覆盖率软降权**：新开关 `coverageDemoteEnabled`（出厂关）。开时融合分乘 `1−λ·(1−cover)`，低覆盖条目排序下沉；`cover=1` 不打折，纯单字查询不打折。只压排序，不踢候选池、不进门槛；λ 走 `relevance.coverageDemoteLambda`（起步 0.3，待标定）。换说法的真答案 cover 也可能偏低，系数留轻，真机再调。
- **召回率基准框架（Recall@K）**：`lib/core/recall/benchmark.js` 纯函数跑一批「查询 + 期望条目」用例，返回逐条位次与命中率；`scripts/recall-benchmark.mjs` 独立命令行只读真机库、不写库、不依赖宿主。正例改走外部 cases 文件（`--cases` 指定，缺省 `scripts/bench-cases.json`；样例与填写约束见 `scripts/bench-cases.example.json`），框架侧 `normalizeCases` 兼容裸数组 / `{cases:[]}` 并滤掉缺查询或缺匹配键的非法条。聚合出 Recall@1/@3/@5 与位次分布；`--report` 出脱敏 JSON 报文，剥查询句 / 备注 / 正文片段 / 会话 id，只留序号位次与统计，头部附 privacy 说明。默认本机明细含查询句供回看。夹具自检 `test/recall-benchmark.test.mjs`。阈值 / 降权 / 泛词表标定前先有尺子。
- **脱敏标定样本（动作记账 + 报文）**：新开关 `usageLogEnabled`（出厂关）开时，本地 `find` / `read` 只落骨架数字（词数、去重词长、命中 / 候选数、前 3 分数与覆盖率、点开位次、耗时），同一次换词序列按 10 分钟时间窗归组轮次；新增主人侧动作 `usage-report` 只读聚合出 JSON 报文，不联网、不写文件。`visitorId` 为首启随机 UUID，不用昵称 / userId / 路径哈希；报文不带原句、正文、entryId、sessionId、cwd、昵称；原句只留本机 `query_log`。双字词项默认不附出，`usageExportEnabled`（出厂关）开才随报文带。动作是弱标签（点开 ≈ 相关，没点开 ≠ 不相关），严格正例仍靠离线基准集。详见 README「使用数据与隐私」一节。
- **阈值起步待标定**：压线带 `minScore × weakBand`（起步 1.2）、首末分差拉开阈值 `marginGap`（起步 0.25）、覆盖率来路下限 `coverageTagFloor`（起步 0.3）、软降权强度 `coverageDemoteLambda`（起步 0.3），样本攒够再回调。

### 测试
- 新增用例：三档结论判定（无旁证 / 突出 / 接近）、首条低覆盖前置「没对上大半」、压线弱标区间（窄带内标、高出不带、放宽轮行内不重复）、出口分级（位次进括号、三数分开、单条无旁证、零命中带 0、余条翻页提示）、覆盖率来路句（达标不挂 / 低覆盖百分比 / 零命中靠扩展标扩展 / 边界比例 / 无查询词）、覆盖率软降权（低覆盖开后下沉、高覆盖降幅更小、候选不踢池）、基准框架夹具自检（正例全进前 3，Recall@3=1）；新增 usage 单测：匿名 id 稳定、骨架不含原句 / 正文 / entryId、同窗轨迹 round 递增、read 回挂位次、报文剥离原句 / 会话 / 路径、词项默认不带、主人侧出报文外人侧被拦；基准新增用例：cases 归一兼容两种包裹并滤非法条、多档 Recall 与位次分布、报文剥查询句 / 备注 / 正例键。断言同步压缩后句式，余条用例补下一偏移断言。全量 205 用例绿。

## [0.4.3] — 2026-12-07

出口修正：model 旧回复时效注同段去重。全量 189 用例绿。

### 出口标注
- **时效注同段去重**：`read` 同一段（一轮）内多条 `model` 条目，时效注只挂第一条 `model` 行尾，后续 `model` 行不再重复拼同一句注，避免同屏多条同句注占正文池；仍走 `markersEnabled` 闸，owner / heard / auto / plugin 不挂，判断细分仍留侧车。预算截断未写出的行不占位，下一条 `model` 仍可挂。

### 测试
- 新增用例：同轮两条 `model`，只第一条挂注、第二条不挂，整段注仅出现 1 次。全量 189 用例绿（基线 188 + 1）。

## [0.4.2] — 2026-12-07

离线存量一次性导入入口（方案 A）：命令行直调，不进宿主工具面、不挂自动钩子。全量 188 用例绿。

### 离线导入编排
- 新增 `lib/fish/ingest/import-all.js`：跨批循环把待补存量一次性灌完；枚举本体 zstd → 冷存隔离副本 → 离线解析 → 落库，复用手动归档同一套链路与幂等去重；不绕批次写隔离、不自动删旧条目。
- 新增 `scripts/import-all.mjs`：命令行入口。选项 `--fish-root / --dsh-home / --data-dir / --batch-size / --session / --refresh / --features on|off`；默认只补缺采会话，`--refresh` 强制重扫已归档；`--features` 缺省 `off`（与外发出厂一致），`on` 才按全开管线入库。单份失败不中断整轮，错误列输出末尾；枚举 / 开库失败退出码 1。
- 编排依赖（枚举 / 拷贝 / 解析 / 思考冷存 / 落库）全部可注入，便于单测用假依赖覆盖；不引入新运行时依赖。

### 测试
- 新增 `test/import-all.test.mjs` 6 例：跳过已归档、跨批循环分批、单份失败不中断、refresh 重扫、单会话过滤、思考冷存开关闸。全量 188 用例绿（基线 182 + 6）。

## [0.4.1] — 2026-12-07

出口隔离 / 时效标注：思考原文展开挂过程隔离提示；model 旧回复 read 行尾挂时效注。全量 182 用例绿。

### 出口标注（对照 FRSH 作者记忆系统材料分诊 F1）
- **思考原文隔离标注**：`read` 带 `thinking:true` 回捞思考原文时，标题行下独立一行挂「（当时的思考过程，不等于最终判断。）」；只在展开原文时挂，字数提示行 / 冷存不可用回退行不挂；标注与原文同走 thinking 独立额度，不混正文池。
- **model 旧回复时效注**：`read` 展开行中，身份为 `model` 的条目行尾挂「（当时的回复，不代表仍成立；结论以当前为准。）」；只提示当时 / 不代表仍成立 / 以当前为准，不断定已改口或被推翻；owner / heard / auto / plugin 不挂；随 `markersEnabled` 开关，混 read 正文池。list / find 目录行、state 元信息行不挂。
- 判断状态细分（仍成立 / 已改口 / 被取代）仍留侧车 verdict 占位，待近重复 / 聚类比对能力到位后再接；本轮只做笼统时效提示，不替本体判状态。

### 测试
- thinking-read 原有用例补隔离标注断言：开关关 / 不带参 / 冷存缺失不挂；展开原文与独立额度截断用例挂。
- 新增 read 时效注用例：`markersEnabled` 开仅 model 行挂注、owner 行不挂；开关关不挂。全量 182 用例绿。

## [0.4.0] — 2026-12-07

发布到公开仓库 main 分支；**永久不上 npm**，仅限本地源码自取，见下「发布口径」。全量 181 用例绿。

### GC 清理（N8，主人侧 `gc` 动作）
- `her_xinhai` 新增 `gc` 动作：扫描 `cold/<sessionId>/` 冷存副本，按 `session` / `olderThan`（保留天数）/ `maxBytesMb`（总量阈值，从最旧往上删）选候选。
- 默认 **dry-run**：`confirm` 非 true 不删任何文件 / 库行，只出候选与释放预估，并提醒旧条目仍在库内可被检索。
- `withEntries` 默认 `false`：连带删库内对应旧条目（entries → terms / entities / sidecar / recalls → frames → ingest_batches）必须显式带 `withEntries:true`，出口标明不可恢复；`vacuum:true` 删完按需收缩。
- 自动清理档 `autoCollect.gc`：`autoGcEnabled` 默认关；`gcMaxBytesMb` / `gcOlderDays` 阈值 0 = 不按该维度清。采集收尾顺带跑一档，**只清冷存副本，绝不自动删库条目**；结果写 info / warn 日志，不进会话出口。

### 诊断口（N4 + N5，主人侧 `diag` 动作，只读）
- 出口分四块：路径（fishRoot / dshHome / root / db / cold / logs 存在与否）、库规模（frames.db 大小、frames 数、entries 数、cold 份数与总大小）、`features` 各键 true/false 逐行、降级原因（库打开失败 / schema 版本不符 / Node 版本不足）。
- 不暴露 userId 等隐私字段；外人侧同管理动作一并拦住。

### 库统计缓存（X4，meta 表）
- 新增 `meta` 表（key/value）缓存库统计 `entry_count`（N）与 `avg_chars`（avgLen）；检索 `libraryStats` 优先读缓存，缺表 / 缺键 / 非有限正数回退全表聚合（原聚合函数保留作兜底）。
- 批次标 committed 后回写 meta（重算 N / avgLen 覆盖写），回写失败不阻断 committed；`gc` 连带删条目后同样刷新 meta。idf 的 df 仍按查询词查 terms，不经缓存。

### 归簇回填延迟化（N3）
- 开库 / 句柄重开路径不再同步跑 `recluster` 全量回填（库大后挡首查）；改装载后延迟异步触发，不挡第一次查询，失败仍不阻断检索。
- 回填定时器随插件 dispose 一起清除，不留游离定时器 / Promise；延迟可由 `reclusterDelayMs`（毫秒，配置链合并，clamp 100–60000，默认 1500）覆盖。

### 撤回墓碑识别位（X6-1，预留口）
- parser 预留识别口：消息带 `deleted/recalled/withdrawn/removed/revoked` 为真，或事件 type 命中撤回 / 删除类，条目写 `tombstone=1`；墓碑条目不进 terms / entities 倒排，list / find / read 按既有 `tombstone=0` 自过滤。
- 当前 v4 流水不带这些字段、宿主不推撤回源，识别分支空转、不改现有行为；不新增实时撤回事件订阅。库内已撤回内容仍可能被检索到，彻底清理走 `gc` 手动连带删条目。

### replace 旧稿残留清理（X6-3）
- 识别 `surfaceOp={op:'replace',startSeq,endSeq}`，按闭端点展开被替换 seq 集合随帧带出；writer 同 `(sessionId, seq)` 先清旧派生（terms / entities / sidecar）再写新稿，entryId 不同的残留旧行删除，不再因 hash 变化另插新行留旧词项。
- 区间内在库旧条目清派生并打墓碑；区间内找不到旧条目的 seq 跳过、不补幽灵行、不波及其他会话；append 路径不变。

### 思考原文调取出口（N15，D 档独立开关 `thinkingReadEnabled`，默认关）
- 两道开关独立：副本沿用已有 `thinkingColdEnabled`；新增调取口 `thinkingReadEnabled`，只控制能否把思考原文取回出口，关时 read / state 仍只给字数元信息。
- 默认出口不摊开：read / state 默认只回字数行；调取开关开且条目带思考时，字数行挂中性回捞提示（不带引导语）；`read` 带 `thinking:true` 才按本条 entryId 从该会话 `reasoning.jsonl` 筛回这一条，不整份塞回；不带参不读 cold 文件。`state` 不摊开原文，展开只走 read。
- 独立额度截断：取回文本走 thinking 独立分账（`chargeThinking` / `budget.thinking`），不混 read 正文池；超额度截断并附「思考原文已按独立额度截断」提示；单条上限沿用既有起步值，不新拍硬数字。
- 隔离与容错：先过 cwd 墙与 entryVisible 受众门，外人侧取不到思考（不可见等同不存在）；无副本 / 文件缺失 / jsonl 找不到该条回退中性提示，不报错、不抛栈；只读 cold，不回写本体。读取口落中立内核 `lib/core/recall/thinking-cold.js`（按 entryId 精确优先，回退 sessionId+seq，不存行号），fish 层 `thinking.js` 转发复用。
- 存量老库条目缺 `thinkingRef` 自然落空回退，不补幽灵行。

### 文档补全（N6 / N9 / N11 / N12 / N14 / N15）
- N6：README 顶部 quick start（装完三步能用），「默认全关」放第一行；维持出厂全关，不做 recall 默认开 / collect 默认关，不改任何现有默认开关值。
- N9：隐私提示——墓碑采集未接，库内可能含已撤回内容、仍会被检索到。
- N11：cwd 经 `normalizeCwd` 归一后为**精确等值**匹配（`f.cwd = ?`，非 LIKE 包含）；目录白名单数组列为可选增强，本轮不实现。
- N12：与原话检索插件分工——逐字核对用原话检索；模糊回忆 / 跨会话 / 省 token 用心海。
- N14：`refresh=true` 强制重扫已归档会话；thinking cold 开时每次采集重写该会话 reasoning；墓碑未接，重采不复活已撤回条目。
- N15：思考原文调取出口落地——与冷存副本开关独立，新增 `thinkingReadEnabled`（D 展示出口组，默认关）；`read` 带 `thinking:true` 才按本条 entryId 从该会话 reasoning.jsonl 回捞这一条，走 thinking 独立额度截断；`state` 不摊开原文；缺副本 / 找不到条目中性回退不抛栈。

### 发布口径（N10）
- **永久不上 npm，不公开发布、不做公开推广**；不打公开 release 承诺，不写 npm 安装命令 / 包名推广 / 公开发布流程。
- 分发仅限本地源码自取：装配 / 升级只写本地 clone、junction、手动覆盖路径；有人想用自取，不主动对外铺渠道。

### 可配置化
- 检索打分参数纳入 `config.relevance` 覆盖链，可在 patch.yml 逐项调整；缺项 / 非法值回退出厂默认：
  - BM25：`bm25.k1`（词频饱和，起步 1.5）、`bm25.b`（长度归一，起步 0.75）；
  - 融合分量权重：`fusion.trigram` / `tag` / `recall` / `entity` / `phrase`；
  - 身份类型权重：`identity.owner` / `heard` / `model` / `auto` / `plugin` / `unknown`。
- 装配模板 `cordis.patch.yml` 补上述参数的注释示例。

### 健壮性 / 边界补漏
- 开库设 `busy_timeout=3000`：采集写库与查询读库撞 `SQLITE_BUSY` 时等待重试，不再直接崩断。
- `read` / `state` 直查补上工作区目录墙：传错 cwd 时隔壁归档条目读不到，不串库；同目录或未指定目录（离线降级）仍可正常读取。

### 打分修正
- 各融合分量先归一到 0–1 再加权：BM25 走饱和值，首句命中、实体命中封顶归一；返回新增 `tagN` / `entityN` / `phraseN` 归一分量。
- 门槛过滤与排序统一到同一套归一融合分 `score`，不再用 relevance 单分量卡门槛；靠实体 / 首句抬分的条目不会在 BM25 门槛被误刷掉。
- 同义词权重提到饱和曲线之外：`weight × 词项分`，0.6 同义权重不再被饱和函数非线性变形。

### 工具面裁剪
- 检索工具描述瘦身到一句话（四动作 + 只读边界），标记 / 痕迹行 / 耗时行等开关细则不再随描述拼接；细则见 README 功能开关表。
- 模型参数表撤掉 `cwd` / `allWorkspaces`：工作区目录由执行侧自动取；直调 / 脚本仍可传这两个参数覆盖。跨区入口收紧随受众门检索门另落。
- **Y1**：撤下独立写库工具 `her_xinhai_collect`；手动归档并入 `her_xinhai` 的 `collect` 主人侧动作（与 `orphans` / `reassign` 同类），外人侧由写库门拦截。`collectEnabled` 现在只闸自动采集钩子；工具面不再出现第二个写库工具。
- **Y10-a**：`her_xinhai` 说明与参数注释再压短，细则不随工具描述堆叠。

### 上下文成本守护
- **Y10-b**：新增 `test/context-cost.test.mjs` 体积秤——度量工具 schema（名 / 说明 / 参数表）字符数与 list / find / read / state 样例返回字符数，各设起步上限，加功能撑超即测试失败，防止工具面与返回悄悄膨胀。

### 输出层收紧
- `read` 的 `around` 方向化：`1` 只带上一轮、`-1` 只带下一轮、`2` 前后两轮都带、`0` 只出本条；单条摘录 260 → 160 字；每轮先给 2 条，超出标「本轮还有 N 条」，留 entry 二次展开。
- `find` 默认不挂相关度 / BM25 分数行；新增 `detail:true` 才附带调试分数。
- 规模行按有无命中压缩：有命中只留「库内 N 条 · 日期范围」，隔壁正文 / 思考空壳计数挪到零命中或 `state` 总览展开。
- 行内标记收窄：`markersEnabled` 开启时只挂「思 / ↑ / ↓」；同轮条数、同簇条数不再拼进行内（同簇折叠行为保留）。
- 预算截断出口提示：`list` / `find` / `read` / `state` 按预算截断时，末尾附一行「已按预算截断：缩小 limit / 换更具体的词，或分两次调用」。
- 零命中换词引导：检索无结果时回一行「无相关记忆，换说法或换词。」，不自动拼近义词。

### 出口文案收口与检索链路优化
- 回退 / 异常出口统一精简：`read` / `state` 不存在合并为「这条不在心海里（或已撤回）。」；群聊拦截去掉「（外人侧）」括号；内部词（committed 帧 / cold 目录 / 本次预算）换成白话；库不可用统一「心海暂不可用，回退本体回忆。」；不可恢复、默认值、预览未删、连带删条目等硬信息保留。
- 出口标识精简：删掉重复的「（entry 用本条 id）」；翻轮回指引压成「如需上下文，再调 read 带 around。」；思考块提示压成「思考块：N 字；带 thinking:true 回捞原文。」；分轮 / 思考标题装饰线改方括号【本轮】/【上一轮】/【下一轮】/【思考原文】；余条行去掉「用 entry 指过去」；工具痕迹行成功态不写「成功」、仅出错标（出错）；`find` 尾行去候选数、「已放宽门槛」压「已放宽」；`state` 标签统一中文；`list` 未知场景不再挂 `·` 占位。
- 检索链路：放宽召回复用同一批分数，不重复打分；回声权重改一条 `GROUP BY` 批量取回，去掉逐条 COUNT 的 N+1；同簇折叠抽 `core/recall/cluster.js` 共用（search / actions 两处去重）；`read` 相邻轮三帧条目合并一条 `IN` 查询。
- 测试断言同步，全量仍 181 用例绿。

### 受众门（独立开关 `audienceGateEnabled`，默认关）
- 判定底座（中立内核 `lib/core/recall/audience.js`，不绑宿主）：场景二分类（群聊＝外人侧，私聊 / 频道 / 判不出 / 缺字段兜底主人侧）；身份六档可见矩阵——主人侧全可见，外人侧仅当前群 `heard` 可见，其余身份隐藏；跨工作区外人侧直拒；目录缺失按侧别回具体原因，不退化成全库。
- 检索门：`list` / `find` / `read` / `state` 过门拒由；候选 JS 层按条目受众过滤，未归类（cwd 空）日常隐藏；外人侧读到 model / owner 条目等同于不存在，不泄露存在性。
- 写库门 + 补归属口：群聊（外人侧）调采集被拒；自动钩子后台回调不传上下文，按主人侧放行。管理动作 `orphans`（列未归类会话）/ `reassign`（按 session 批量归入指定目录）并入现有 `her_xinhai`，主人侧可用、外人侧拦截。

### 文档
- README 补「工具动作一览」：`her_xinhai` 七动作（list / find / state / read / orphans / reassign / collect）用途、入参、出口概要，附通用参数表。
- README 补「出口字符对照」：场景符、身份六档、行内标记、分数前缀、read 块符号、规模 / 计数行、提示附加行、管理动作出口逐个列清。
- 分层结构段补全 `core/` 与 `fish/` 下各源文件职责；更正 markers 收窄后的旧标记口径（行内不再挂轮数 / 同簇条数）。

### 测试
- 新增：跨工作区目录 `read` / `state` 落空用例；分量归一 0–1 区间断言；`around` 方向化（上 / 下 / 前后）、`detail` 分数开关、同帧超条数剩余标注、规模行挪 `state` 总览用例。
- 新增：markers 行内收窄断言；零命中换词引导、极小预算截断提示用例；受众门二分类 / 身份矩阵 / 条目可见性 / 门控拒由底座用例；外人侧 list 过滤、跨区 / 缺目录拒绝、read 隐藏、未归类隐藏与 orphans / reassign 全流程、管理动作外人侧拦截、collect 群聊拦截用例。
- 新增：collect 并入 her_xinhai 后独立写库工具不注册断言；上下文成本体积秤（schema 与四动作返回字符上限）用例。
- 新增：gc 清理单测——dry-run 不删、真删冷存保留库条目、olderThan / maxBytesMb 候选选择、withEntries 级联删条目与关联 terms / entities / sidecar / recalls / frames / batches、无候选、vacuum 可选、diag 字段齐全与不泄 userId；audience-gate 补 gc / diag 外人侧拦截；context-cost 纳入 gc / diag 出口字符上限。
- 新增：meta 缓存 4 例（committed 回写口径、命中不跑聚合、非数 / 缺表失效回退）；recluster 延迟触发 2 例（同步不回填、dispose 清定时器）；撤回墓碑 3 例（字段命中写碑滤出、四类字段识别、无标记不变）；replace 清理 3 例（跨区间打墓碑清派生、同 seq 改稿归并无残留、缺 seq 跳过不补幽灵行）。
- 新增：thinking-read 8 例（调取开关关带参不回原文；开关开 + `thinking:true` 回捞本条；不带参只给字数提示；冷存缺失 / 找不到条目中性回退不抛栈；外人侧受众门拦取不到；thinking 独立额度截断且不占正文池；jsonl 按 entryId 定位不带出同会话另一条；state 开关开 / 关提示差异且不摊原文）。
- 测试入口改目录级自动发现（`node --test`），新增测试文件无需再登记 `package.json` script。
- 全量 181 用例绿。

## [0.3.6] — 基线（initial commit）

首版归档与检索补充层，细节见 `docs/regression.md`。

- **采集**：离线副本隔离；手动入口 `her_xinhai_collect`；两路自动钩子（压缩落定单补 / 静止轮询兜底）分源开关，默认全关。
- **存储**：SQLite 帧库；批次写隔离（pending → committed）、注入 / 思考 / 工具凭据隔离；身份六档、场景标记、工作区 cwd 隔离、会话粒度过滤；入库幂等去重。
- **检索**：BM25 + CJK 切词、同义扩展、人称消权、实体命中加权、复现回声软抬权、同簇折叠；两步动作面 `her_xinhai`（list / find / read / state），预算截断与滑动窗口记账。
- **开关**：入口 / 入库管线 / 召回打分 / 展示出口拆成独立 features 布尔，出厂默认全关。
- **已知缺口**：群 / 私受众门细分、近重复聚类、侧车 verdict 判断、长条目指针化、思考原文调取动作面、撤回墓碑写库、冷热淘汰策略等，详见 `docs/regression.md`。
