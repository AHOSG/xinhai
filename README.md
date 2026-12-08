# dsh-fish-xinhai · 心海

fish 旁路长期记忆归档与检索补充层：离线副本隔离采集、SQLite 帧库、词法召回两步式动作面。检索取向命中优先于速度：先求一次对上、一次多给几条与上下文，不为压耗时砍候选或收紧门槛；想不起事时重试两次不成便放弃（不可逆），一次多给几条成本低于换词重试，速度等库规模上来再按实测调。

## 引路

- **这是什么**：fish 旁路长期记忆归档与检索补充层——离线副本隔离采集，存本机 SQLite 帧库，词法召回；记不清原话、只记得大意时先给短摘录，需要再展开原文。
- **怎么取用**：源码放本地，以 link / junction 挂到 profile 的 `node_modules`，装配示例见 `cordis.patch.yml`；需 Node ≥ 22.5，零第三方依赖。所有功能开关出厂默认全关，逐项显式打开。
- **标定尺子**：`node scripts/recall-benchmark.mjs --cases <文件> --report`，独立命令行跑 Recall@1/@3/@5，只读帧库、可出脱敏报文；正例样例见 `scripts/bench-cases.example.json`。
- **配置面板**：宿主插件配置页有本卡。日常档开关 / 旋钮即时生效，进阶权重折叠收起并挂警示；面板只写本机覆盖层（`~/.dsh/state/dsh-fish-xinhai/settings.json`），不改出厂默认，焊死项写不进来。无 web 服务时静默降级，仍可用 `cordis.patch.yml` 配置。
- **隐私**：记忆只存本机，不联网、不自动上报；导出报文不带原句 / 正文 / 条目 id / 会话 id / 路径 / 昵称；匿名 id 为随机 UUID，对不上真实身份。详见下方「使用数据与隐私」。
- **立场**：不上 npm、不打公开 release，仅源码本地自取；详见下方「装配」。

## 版本更新

当前 **0.5.5**（2026-12-08）：管理动作撤出本体工具面（本体只留 list / find / state / read 四只读检索），写改删动作走面板动作接口 / 命令行主人通道，tool 通道取不到受众先拦、宁错不放过；检索侧按人分主人 / 白名单 / 普通群友 / 黑名单四档，黑名单条目外人侧隐藏，白名单跨群可见本人发言与被 @ 到的条目；@号回挂落库，引用他人号待桥补字段后再接。此前 0.5.4 为弱批不再冒充有结果、没结果时给最接近的叫法、本机可配别名表、同义表补动作词、出口回显本次检索口径，另加昵称反查唯一号兜底（歧义 / 查不到留空不猜）；0.5.3 为多轮上下文回放副本按轮切块剥壳，夹在壳里的对方原话能取回来，模型本轮回复不收、对象化丢失的空壳不落库；0.5.2 为检索链路六段分段计时（慢在哪一段进日志备注）+ 采集时可选回挂桥本地历史发送者号（读不到 / 对不上留空不阻断）；0.5.1 为代码审查 19 条分批收口——场景判定接 channels 权威映射、采集范围边界、受众门检索墙与分页对齐、证据标注独立开关、路径越界校验、索引补全、批次计数拆分等，另含三元组入库预计算与真机桥形态回放夹具；0.5.0 含本地配置面板（回环 web 服务 + 设置卡）、日常档旋钮可配、本机词表两侧贯通、整段子串命中分量；0.4.x 含 gc 冷存清理、diag 诊断口、库统计缓存、受众门、思考原文按需调取、离线存量一次性导入脚本与出口分级收口。逐版详细改动见 [CHANGELOG.md](CHANGELOG.md)。

## 边界（锁定）

- 归一清洗、日期标注、标签字段化、侧车、指针化、切词 / 打分 / 排序全部心海自身代码实现。
- 不改 fish 本体 recall，不改 trillion / 全痕等任何他方插件的行为、配置与落盘，不回写对方 events / 库。
- 只通过宿主 v4 流水、本体 events 账本、本体派生标签、对方暴露的只读纯函数 / 接口取数，取来在心海侧归一入库。
- 心海报错 / 超时 / 库缺失 / 查不到，静默回退本体原有回忆链路，不向会话抛错、不打断本轮回复。

## 快速开始

> **默认全关**：所有入口 / 入库管线 / 召回打分 / 展示出口开关出厂都是关闭的，逐项由你在配置里显式打开；插件不替你决定启用哪些，也不默认开启可能有副作用的动作。

1. 把本包源码放到本地（clone 或手动解压），以 link / junction 挂到 profile 的 `node_modules`；装配补丁示例见 `cordis.patch.yml`。
2. 在配置 `config.features` 里按需置 `true`（先开 `recallEnabled` 才会注册 `her_xinhai` 工具）；自动采集、自动冷存清理默认关，需要时再开 `autoCollect` 对应项。
3. 把 `her_xinhai` 加进 fish 的 `tools.allow`，重启宿主即可。

## 分层结构

中立内核与 fish 适配层分开：`core/` 不依赖任何宿主，可独立复用；`fish/` 只负责把 fish（dsh/cordis）契约、流水格式翻译成内核中立条目模型。换宿主时另写一份适配层即可，内核不动。

```
lib/
  core/                          中立内核（与宿主无关，可独立复用）
    config.js                    起步阈值常量 + resolveConfig 覆盖合并（预算 / 衰减 / 相关度 / features 开关）
    db.js                        node:sqlite 连接、schema 版本校验、清库重建 / VACUUM 入口（按需加载 sqlite）
    schema.js                    帧库 DDL（frames / entries / sidecar / entities / terms / trigrams / recalls / query_log / ingest_batches / meta）
    meta.js                      库统计缓存（N / avgLen）：读缓存、失效回退全表聚合、committed 后回写（X4）
    ingest/                      通用归一清洗、切词、实体、日期 / 哈希等纯函数
      normalize.js               入库前通用归一清洗与派生量（渠道标签 / 旧桥包裹 / 路径 / 引用块、首句 / 长度桶）
      entities.js                规则实体抽取（@昵称、书名号作品、桥接说话人）入 entities 表
      terms.js                   切词与词频派生（CJK 实词单字 + 相邻双字滑窗；拉丁 / 数字整词保留）
      stopwords.js               单字停用集（高频功能字 / 虚字 / 代词），入库切词与查询侧共用
      text.js                    中立解析期共用纯函数（日期拆分、正文块抽取、文本哈希、工具名脱敏）
    store/
      writer.js                  批次事务落库与写隔离、幂等去重；桥接剥壳经 unwrapBridge 钩子注入
    recall/                      检索管线（查询归一、扩展、BM25 打分、动作面、预算、回声、日志、受众门）
      query.js                   查询侧归一与扩展（大小写 / 全半角 / 标点折叠、切词、人称消权、同义与翻转扩展）
      pairs.js                   检索侧纯数据表：同义改述对、人称消权词表、人称翻转对
      search.js                  召回候选投影 SQL 与候选对象拼装
      score.js                   BM25 + 各分量融合打分与排序
      actions.js                 动作面出口拼装（本体工具面 list/find/read/state；orphans/reassign/collect/gc/diag/usage-report 经通道分发到面板 / CLI）、预算截断、规模行、痕迹行
      benchmark.js               Recall@K 基准框架：cases 归一校验、正例匹配、逐条位次、多档 Recall 与位次分布、脱敏报文聚合（纯函数，只读）
      usage.js                   标定样本：匿名 visitor id、骨架记账、换词轨迹归组、read 位次回挂、脱敏报文聚合
      gc.js                      冷存清理候选计划 / 级联删库条目 / 只读诊断信息（N8/N4/N5），路径由适配层传入，不绑宿主
      audience.js                受众门底座：场景二分类、身份可见矩阵、条目可见性、前置门拒由
      recall.js                  复现回声（B1）：滑动窗口内反复调取抬权，持久化 recalls 表
      budget.js                  动作额度与时间窗口记账、剩余额度核算（thinking 独立分账）
      thinking-cold.js           reasoning 冷存读取：按 entryId（回退 sessionId+seq）回查单条，只读不回写
      excerpt.js                 出口摘录卫生（短标签 / 路径占位 / 控制字剥除、空白折叠、按预算截断）
      log.js                     查询日志记录（query / action / 命中数 / 耗时 / note；note 成功记版本+打分分量指纹+六段计时指纹，失败记原因）
  fish/                          fish（dsh/cordis）适配层：把宿主契约与流水格式翻译成内核中立模型
    index.js                    插件契约 apply(ctx)；her_xinhai 工具注册与 execute 分发；受众上下文解析；降级兜底
    config.js                   fish 数据目录路径推导（fishRoot / dshHome）
    panel.js                    面板后端：回环路由（只读快照 / 写设置覆盖层）、白名单校验、两层合并、只读库状态快照
    client.js                   面板前端 bundle：设置卡（日常档 / 进阶折叠区 / 只读快照），IIFE 经宿主 ModuleLoader 挂载
    store.js                    落库包装：把 fish 桥接剥壳注入内核 writer
    auto-collect.js             两路自动钩子（压缩落定单补 / 静止轮询兜底），分源开关与停用回收
    ingest/
      parse.js                   v4 流水翻译为中立条目模型
      text.js                    fish 流水口径的身份 / 场景判定与群聊桥接信封剥壳（绑 v4 结构）
      channels.js                读取 fish 落盘的 channels.json，建 sessionId → scene 权威映射；缺文件 / 坏件静默回空表
      thinking.js                reasoning 原文落 cold 独立 jsonl，库内存相对指针；读取口转发内核 thinking-cold
      collect.js                 采集编排：发现会话文件、拷贝隔离副本、解压、解析（不写帧库）
      import-all.js              离线存量一次性导入编排：跨批循环补缺 / 重扫，复用同一冷存隔离与落库链路，依赖可注入便于单测
      zstd.js                    会话多帧 zstd 解压（按块结构走帧边界，逐帧解压拼接）
scripts/
      import-all.mjs             命令行离线导入入口（不进宿主工具面、不挂自动钩子），重建库 / 大批历史补录用
test/                           纯函数单测与回归考卷（见 docs/regression.md）
```

## 数据目录（`~/.dsh-fish/xinhai/`）

- `frames.db`：SQLite 帧库（检索主用）。
- `cold/<sessionId>/`：原始 v4 zstd 副本 + 离线解析副本（双份留存）。
- `logs/`：采集批次日志、查询日志。

## 首版范围（已定稿）

- 采集：批次非实时、副本隔离；**手动归档**走面板动作接口或 `scripts/import-all.mjs` 命令行（主人通道，可全量或按 session 单补），不从本体工具面下发；另接两路自动钩子——压缩落定事件单补、静止轮询兜底，分源开关 `autoCollect.onCompaction` / `autoCollect.onIdleScan`，默认全关，关闭时不挂监听、不起定时器。行→帧映射，注入记 `injections`，不进正文。`refresh:true` 强制重扫已归档会话；已归档会话默认按文件字节指纹比对，大小未变跳过、文件变大（有新消息）才重采，重采由写入层 seq 级归并幂等不重复入库；thinking cold 开关开时，每次采集重写该会话的 reasoning.jsonl；墓碑采集未接，重采不会复活已撤回条目。**采集边界**：枚举后逐份解首帧取 `session.cwd`，默认只采 `fishRoot` 目录树下的会话；`config.collect.scope` 给了 cwd 前缀白名单则按它过滤，首帧读不到 cwd 的会话保守排除，其他 workspace 的私聊不进冷存 / 帧库。
- 存储：SQLite；B2 身份字段、B3 侧车占位行、O-14 规则版实体、B6 指针化（未做）、C3 结构化日期；冷热分层，冷存不进首轮索引。
- 检索：BM25 + CJK 切词 + A1–A9；停用功能字（虚词 / 代词 / 高频泛动词）入库侧不进倒排、查询侧不进候选；实体 person 剔角色泛称 / 编号 / 残片。B1 复现回声、B4 受众门（工作区 cwd 默认隔离，群/私离线粗版）、B5 两步动作面；附录 D 的 O-1~O-10、O-14~O-17。工作区目录经 `normalizeCwd` 归一（反斜杠转斜杠、去尾斜杠、Windows 小写）后按**精确等值**匹配（`f.cwd = ?`，非 LIKE 包含）；采集侧另有 cwd 前缀白名单 `collect.scope`（见采集边界）。外人侧检索在 SQL 层下推 `f.scene = 'group'`，私聊旧稿对群不可见，条目可见性仍由身份矩阵后滤。库统计 N / avgLen 落 `meta` 表缓存（X4）：检索优先读缓存，缺 / 空 / 失效回退全表聚合；idf 的 df 仍按查询词查 terms，不经缓存。
- 索引口径：`toolRefs`、`thinking` 只落帧级 / 条目元信息，不切词进 `terms` 倒排；reasoning 原文按会话落 `cold/<sessionId>/reasoning.jsonl` 冷存，`entries.thinkingRef` 存相对指针，原文不进正文列与倒排。思考原文调取出口与冷存副本开关独立：副本沿用 `thinkingColdEnabled`，调取口走 `thinkingReadEnabled`（默认关）；开时 `read` 带 `thinking:true` 按本条 entryId 回捞这一条原文（走 thinking 独立额度截断），`state` 不摊开原文；缺副本 / 找不到条目回退中性提示。
- 撤回标记：`tombstone` 列读时自过滤；解析层预留撤回识别口（`deleted/recalled/withdrawn/removed/revoked` 字段或撤回类事件 type 命中即写碑、不进倒排）。当前 v4 流水不带撤回信号、宿主不推撤回源，识别分支空转，不自行产生墓碑条目。**隐私提示**：库内可能仍含已撤回的内容，且会被检索到；需要彻底清掉某条 / 某会话，用 `gc` 显式连带删条目处理。
- 改稿覆盖：`surfaceOp.replace`（`startSeq`/`endSeq` 闭区间）标记新稿覆盖旧 seq 区间；落库时同 seq 改稿归并一行并清旧词项 / 实体 / 侧车，区间内在库旧条目打墓碑清派生，找不到旧条目的 seq 跳过；append 消息不受影响。
- 动作面出口标记：list / find 每条摘录前可挂小标记——`思`=带思考块；`↑`=同会话还有上一轮、`↓`=还有下一轮（`markersEnabled` 开才显示）。同会话正文一字不差归一簇，检索只显代表一条、其余折叠不占行；行内不再挂轮数 / 同簇条数。存量簇键回填（recluster）开库不再同步跑，改装载后延迟异步触发，不挡第一次查询；定时器随插件停用一起收，不留游离后台活动（N3）。`read` 每轮正文末尾挂一行「本轮工具：工具名[ ×次数][，结果 N 字]，出错标（出错）」，按工具名聚合次数，只留痕迹、不带入参与结果全文；本轮没调工具则不挂。动作返回末尾附一行本次耗时（ms / s），供判断要不要换词再查。各字符与动作用法见下方「工具动作一览」「出口字符对照」。
- 暂缓：存量一次性导入（D4）、向量检索（D9）、前台回显（§12）、C 内嵌替换、独立进程桥、附录 E 二期机制；本体档案层（her_archive）作为首选采集源接入——archive 优先、zstd 兜底、来源标记、游标增量，等本体档案库落地与字段格式定稿后再接（见挂起任务）。

## 与原话检索插件的分工

- **逐字核对**（找原句、原话措辞、当时具体怎么说的）：用原话检索插件，它对原始流水做字面匹配。
- **模糊回忆 / 跨会话 / 省 token**：记不清原话、只记得大意，或要跨会话拢同一类事、又不想把长原文铺进上下文，用心海——词法召回先给短摘录，需要再 `read` 展开本条原文。

## 工具动作一览（`her_xinhai`）

心海只注册**一个**工具 `her_xinhai`，靠 `action` 区分动作。检索四动作只读；管理动作为主人侧专用，群聊外人侧被受众门拦住。

### 开关 ↔ 动作对照总览

先看哪项开关管哪个动作 / 出口；各开关详细作用见下方「功能开关」一节。

| 开关 | 一句话作用 | 关联动作 / 出口 |
| --- | --- | --- |
| `recallEnabled` | 注册 `her_xinhai` 工具；不开则工具面根本不出现 | 全部 9 个动作的入口 |
| `collectEnabled` | 闸两路后台自动采集钩子；手动 `collect` 不受此闸 | 后台自动钩子；手动 `collect` 随 `recallEnabled` 出现 |
| `audienceGateEnabled` | 按群 / 私 + 身份过滤，外人侧只露当前群 `heard` | 检索四动作 + 管理动作的可见性 |
| `thinkingColdEnabled` | reasoning 原文落 cold jsonl + 指针 | `read` / `state` 思考元信息 |
| `thinkingReadEnabled` | `read` 按需展开调取本条思考原文；与冷存副本开关独立 | `read` 思考原文块；`state` 只挂回捞提示 |
| `toolTraceEnabled` | 记本轮工具调用痕迹 | `read` 工具痕迹行的数据 |
| `entitiesEnabled` | 抽昵称 / 作品 / 说话人入实体表 | `find` 实体命中 |
| `clusterEnabled` | 一字不差归簇，同簇折叠 | `list` / `find` 出口折叠 |
| `trivialFilterEnabled` | 剔短应答 / 表情 / 纯标点 | 入库候选 |
| `bridgeUnwrapEnabled` | 群聊桥接信封剥壳、拆说话人 | 入库正文 |
| `bridgeIdAttachEnabled` | 采集时回挂桥本地历史里的发送者号；历史缺失 / 对不上留空，不阻断采集 | 条目 `userId` |
| `nicknameIdAttachEnabled` | 桥历史里昵称唯一对应号时，给剥出昵称但缺号的条目反查补号；一个昵称对多个号或查不到留空，不猜；主人条目不反查，已有号不覆盖 | 条目 `userId` |
| `entityBoostEnabled` | 实体命中加分 | `find` 排序 |
| `recallBoostEnabled` | 反复调取软抬权 | `find` 排序 |
| `identityBoostEnabled` | 身份类型差异化权重 | `find` 排序 |
| `coverageDemoteEnabled` | 覆盖率软降权：低覆盖条目排序下沉（只压序，不过滤） | `find` 排序 |
| `phraseBoostEnabled` | 整段子串命中加分：≥3 字连续 CJK 段在正文整段包含（只抬序，不开召回、不进门槛） | `find` 排序 |
| `usageLogEnabled` | 本地记动作骨架样本（词数 / 命中 / 前 3 分数覆盖 / 点开位次），不存原句与正文 | `find` / `read` 记账；`usage-report` 报文数据 |
| `usageExportEnabled` | 导出报文才附双字词项；默认关，保守档只给词数与长度 | `usage-report` 报文 `terms` 字段 |
| `markersEnabled` | 行内挂 `思` / `↑` / `↓`；`read` 的 `model` 行尾挂时效注 | `list` / `find` 行内标记；`read` 时效注 |
| `evidenceTagEnabled` | `find` 弱证据标 `[勉强对]` 与覆盖率来路句 `对上 x%`；与行内小标记独立，结论 verdict 行不挂此闸 | `find` 行内证据标注 |
| `toolTraceLineEnabled` | `read` 末尾挂「本轮工具：…」行 | `read` 出口 |
| `latencyLineEnabled` | 返回末尾挂耗时行 | 全部动作出口 |
| `autoCollect.onCompaction` | 压缩落定后单补该会话 | 后台自动采集 |
| `autoCollect.onIdleScan` | 静止轮询兜底采集 | 后台自动采集 |
| `autoCollect.gc.*` | 采集收尾自动清冷存（**不删库条目**） | 后台自动清理；手动 `gc` 不受此闸 |
| `audience.whitelist` | 白名单号数组；熟人可跨群看本人发言与被 @ 条目；只认 QQ 号 | 外人侧可见性 |
| `audience.blacklist` | 黑名单号数组；其条目外人侧一律隐藏；只认 QQ 号 | 外人侧可见性 |

### 检索动作（只读）

| action | 用途 | 主要入参 | 出口概要 |
| --- | --- | --- | --- |
| `list` | 列当前工作区目录下的归档条目，按日期排 | `since` / `until`（日期范围）、`offset`（分页）、`limit`（条数） | 每条一行摘录，末尾挂规模行 |
| `find` | 按词或一句大意定位相关条目，只给短摘录 | `query`、`detail`（附调试分数）、`limit`、`offset` | 开头一句命中结论，条目位次进括号；低覆盖条目挂覆盖率来路句；整批偏弱直接判无、不摆清单；无结果时主人侧附最接近叫法；有命中时带检索词与扩展口径行；尾行命中 M；候选 K（未列全标显出 N、余 X 与下一偏移）；零命中回换词引导 |
| `state` | 不传 `entry` 回当前作用域总览规模；传 `entry` 回该条侧车与元信息 | `entry`、`session` | 总览规模行，或逐条元信息 |
| `read` | 取某条原文，`around` 翻相邻轮上下文；`thinking:true` 回捞本条思考原文（受 `thinkingReadEnabled` 闸） | `entry`、`session`、`around`、`thinking` | 标题头 + 分轮块 + 翻轮指引 / 截断提示；带 `thinking:true` 才附思考原文块 |

### 管理动作（只走本机面板 / 命令行，本体工具面不开放）

归属 / 采集 / 清理 / 诊断 / 标定这类写改删动作**不从本体 MCP 工具面下发**，本体调不动；只经回环面板动作接口或 `scripts/admin.mjs` 命令行（采集另见 `scripts/import-all.mjs`）调用，属主人显式通道，不挂受众兜底。

| action | 用途 | 主要入参 | 出口概要 |
| --- | --- | --- | --- |
| `orphans` | 列未归类（`cwd` 空）会话，供补归属 | 无必填入参 | 每行 `日期 [sessionId] N 条 · 标题`；空则「没有未归类会话。」 |
| `reassign` | 把指定会话所有 committed 帧归入目标工作区目录 | `session`、`cwd` | 「已把会话 X 归入 cwd（N 帧）。」 |
| `collect` | 手动把 fish 流水归档进帧库（全量或按 session 单补） | `session`、`batchSize`、`offset`、`refresh` | 进度行 + 统计汇总 + 剩余 / 完成行 |
| `gc` | 清冷存副本；默认 dry-run 只出预览，`confirm:true` 才真删；`withEntries:true` 才连带删库条目（不可恢复） | `session`、`olderThan`、`maxBytesMb`、`withEntries`、`confirm`、`vacuum` | 预览候选 + 释放预估 + 旧条目提醒；真删后报份数 / 释放 / 连带条目数 |
| `diag` | 只读诊断：路径存在性、库规模、开关状态、降级原因 | 无必填入参 | 路径行 / 库规模行 / 开关逐行 / 降级原因；不泄 userId |
| `usage-report` | 导出脱敏标定报文（只读聚合，不联网、不写文件）；供阈值 / 降权 / 泛词表校准 | 无必填入参 | JSON 报文：匿名 id、库规模画像、按换词序列归组的骨架轮次；词项是否附出受 `usageExportEnabled` 闸 |

### 通用参数

| 参数 | 适用动作 | 含义 |
| --- | --- | --- |
| `action` | 全部 | 动作名；不给默认 `list` |
| `query` | `find` | 找什么：几个词或一句大意 |
| `session` | `read` / `state` / `reassign` / `collect` / `gc` | 会话 id；`entry` 只给数字 seq 时配合回退；`reassign` 指定归类会话；`collect` / `gc` 限定会话 |
| `entry` | `read` / `state` | 条目整串 id（`session:seq`，取自 list/find 返回括号内）；只给数字 seq 时需配合 `session` |
| `around` | `read` | 翻轮上下文：`0`=只本条（默认）；`1`=上一轮；`-1`=下一轮；`2`=前后两轮 |
| `thinking` | `read` | `true` 才按本条回捞思考原文；未带参只给字数行；受 `thinkingReadEnabled` 开关闸 |
| `detail` | `find` | `true` 才附带相关度 / BM25 调试分数；默认不显 |
| `cwd` | `reassign` | 目标工作区目录；日常检索目录由执行侧自动取，一般不必传 |
| `batchSize` | `collect` | 本批处理份数，默认 5，范围 1~50 |
| `refresh` | `collect` | `true` 强制重扫已归档会话；默认跳过文件大小未变的已 committed 会话，变大才补采 |
| `olderThan` | `gc` | 保留最近 N 天；清早于 cutoff 的冷存纳入候选；0 = 不按日期清 |
| `maxBytesMb` | `gc` | 冷存总量上限（MB），超了从最旧会话开始删到线以下；0 = 不按大小清 |
| `withEntries` | `gc` | 连带删库内对应旧条目；默认 `false`，显式 `true` 才删，不可恢复 |
| `confirm` | `gc` | `true` 才真删；`false`（默认）仅 dry-run 预览，不删文件 / 库行 |
| `vacuum` | `gc` | 连带删条目后是否 VACUUM 收缩；默认 `false` |
| `since` / `until` | `list` | 只看这天及以后 / 以前：`11-08` 或 `2026-11-08` |
| `offset` | `list` / `find` / `collect` | list/find 翻页偏移（续跑取已取条数）；collect 续跑取上次 done 值 |
| `limit` | `list` / `find` | 最多给几条 / 几行 |

## 出口字符对照

出口文本里出现的符号、字段与措辞，逐个对应关系如下（先全列，后续可再精简）。

### 行前缀与字段

| 写法 | 含义 |
| --- | --- |
| 行首日期 | 条目归档日期（`MM-DD` 或 `YYYY-MM-DD`） |
| `[群]` | 群聊场景（`scene=group`） |
| `[私]` | 私聊场景（`scene=private`） |
| `[·]` | 场景判不出 / 缺字段 |
| `[身份]` | 条目说话方，取值见下「身份六档」；缺身份显 `?` |
| `(entryId)` | 条目整串 id，形如 `session:seq`；`read` / `state` / `reassign` 用它指过去 |

### 身份六档（方括号里的词）

| 身份 | 含义 |
| --- | --- |
| `owner` | 主人自己说的 |
| `heard` | 群里其他说话人说的 |
| `model` | 模型回复的 |
| `auto` | 自动钩子 / 主动唤醒产生 |
| `plugin` | 插件来源 |
| `unknown` | 判不出兜底 |

### 行内小标记（`markersEnabled` 开才挂，组合在一个方括号内）

| 标记 | 含义 |
| --- | --- |
| `思` | 该条带思考块 |
| `↑` | 同会话还有上一轮 |
| `↓` | 同会话还有下一轮 |

### 分数前缀（仅 `find` + `detail:true`）

| 写法 | 含义 |
| --- | --- |
| `[总分|bm BM25分]` | 归一融合总分与 BM25 原始分，调试用 |

### `read` 分轮块符号

| 写法 | 含义 |
| --- | --- |
| `【上一轮】/【本轮】/【下一轮】` | 一个分轮块的标题 |
| `▶` | 本条目标；同轮其他条前缀为空格 |
| `（本轮还有 N 条）` | 该轮超出条数，留 entry 二次展开 |
| `本轮工具：工具名[ ×次数][，结果 N 字]；出错标（出错）；…` | 本轮工具痕迹行（`toolTraceLineEnabled` 开），按工具名聚合；成功不写状态词 |
| `【思考原文】` | 本条思考原文块（`thinkingReadEnabled` 开 + `read` 带 `thinking:true` 才出现） |
| `（当时的思考过程，不等于最终判断。）` | 思考原文块标题下的隔离注：这是当时的思考过程，不等于最终判断；只在展开原文时挂，字数提示 / 缺副本回退行不挂 |
| `（当时的回复，不代表仍成立；结论以当前为准。）` | `read` 展开行中 `model` 条目行尾时效注（`markersEnabled` 开）；同一段（一轮）只在第一条 `model` 行挂，后续 `model` 行不重复拼注；只提示当时说法、以当前为准，不断定已改口；owner / heard / auto / plugin 不挂 |

### 规模 / 计数行

| 写法 | 含义 |
| --- | --- |
| `（N 条[，壳 M][ · 日期范围]）` | 有命中时的短规模行；`state` 总览另附隔壁计数 |
| `；隔壁 K 条（正文 a / 壳 b），不参与检索` | 跨工作区墙的归档条数，日常 list/find 不铺，仅总览展开 |
| `没对上大半。` / `只有一条够上，无旁证。` / `首条突出。` / `多条接近，词偏泛。` | `find` 命中分布结论（主判断，一行）：首条覆盖率低于下限先判「没对上大半」，不再夸突出；其余按单条无旁证、首末拉开、首尾挤在一起分档；锚点分数留 `detail` |
| `(entryId · #k)` | `find` 多条命中时位次并进条目括号（从 1 起，含分页 offset）；单条命中不挂 |
| `[勉强对]` | 过了严格门槛但贴线的弱证据条目（`evidenceTagEnabled` 开）；放宽轮召回的弱条目不在此行内重复标，由尾行「已放宽」集合级覆盖 |
| `对上 x%[，靠扩展词对上]` | 条目级覆盖率来路句（`evidenceTagEnabled` 开）：覆盖率（命中原查询双字词 ÷ 查询双字词数）低于下限（起步 0.3）才挂，读数取整百分比；原词零命中、靠同义词扩展对上才补「靠扩展词对上」。只标注不过滤，达标 / 纯单字查询不挂；括号内不重复挂覆盖率 |
| `这批候选最高只对上 x%，低于 y% 的线，等于没有（候选 N）` | 整批弱命中判无：折叠全批最高覆盖率低于覆盖率线时，不摆结果清单，直接点明整批偏弱等于没有；N 为门槛前候选数 |
| `最接近「叫法」N 条` | 0 命中 / 整批偏弱时主人侧的近邻回声：按别名单同组、实体名与查询词双向包含找最接近的叫法，只回叫法与可见条目数，不带正文与会话号；外人侧不扫近邻 |
| `检索词：…[；同义：…][；别名：…][；人称：…]` | 检索口径行：有命中时列出本次实词与走了哪几类扩展（同义 / 别名 / 人称翻转），便于看出这批按什么规则捞、可能漏了什么 |
| `（命中 M；候选 K）` / `（显出 N / 命中 M；候选 K[，余 X（offset 下一偏移）][，已放宽]）` | `find` 尾行三数各管一件事：M=过门槛折叠后命中总数，K=门槛前倒排沾边候选数；列出条数与 M 齐平时不显「显出 N」，未列全（M>N）才标显出 N 并附「余 X」与下一偏移（= 本次 offset + 已显出条数），续跑带上；放宽门槛二次召回时标「已放宽」 |
| `（本目录无归档…）` / `（库内无归档）` | 当前目录无归档 / 全库为空 |

### 提示与附加行

| 写法 | 含义 |
| --- | --- |
| `（已按预算截断：缩小 limit / 换更具体的词，或分两次调用。）` | 本次预算耗尽没给全，提示缩小范围再调 |
| `如需上下文，再调 read 带 around。` | 默认只出本条时，提示方向化展开参数 |
| `思考块：N 字；带 thinking:true 回捞原文。` | 调取开关开、本条带思考但未带 `thinking` 参数时，挂中性回捞提示；不带参不读冷存 |
| `思考副本不可用：无冷存副本或本条缺失。` | 带 `thinking:true` 但缺副本 / 文件缺失 / jsonl 找不到该条时的中性回退，不报错 |
| `（思考原文已按独立额度截断。）` | 取回思考文本超 thinking 独立额度时挂截断提示，不占正文池 |
| `（耗时 xxms / x.xxs）` | 本次返回耗时（`latencyLineEnabled` 开） |
| `无相关记忆，换说法或换词。（候选 K）` | 零命中换词引导，不自动拼近义词；尾行只留候选数，不显 0/0 |

### 管理动作出口

| 动作 | 出口写法 |
| --- | --- |
| `orphans` | `日期 [sessionId] N 条 · 标题`；无未归类会话时回「没有未归类会话。」 |
| `reassign` | `已把会话 sessionId 归入 cwd（N 帧）。`；缺 `session` / `cwd`，或无可归类条目时回拒绝原因 |
| `collect` | 进度行 `采集进度：done/total（枚举 F 份，已归档 K 份）`（单补为 `采集进度：本批 n 份`）；汇总 `帧 x · 正文条目 y · 思考空壳 z · 词项 …`；未完 `剩余 n 份，再次调用 collect（offset: done）继续。`；完成 `采集完成：成功 a / 失败 b（共 total 份）`，失败列前 5 条 |
| `gc` | dry-run：`预览清理：会话 <id> 冷存 <大小>（库内 <n> 条）；… 合计释放 <MB>。` + 提醒「冷存删除后旧条目仍在库内、可被检索；要一并删条目，再次调用 gc 带 withEntries:true。」；真删冷存：`已清冷存 <k> 份，释放 <MB>。`（仍附旧条目提醒）；连带删条目：`已清冷存 <k> 份；连带删库条目 <m> 条（不可恢复）。`，可选 `已 VACUUM 收缩。`；无候选回「没有符合条件的冷存可清理。」；缺失目录单列跳过 |
| `diag` | `路径：fishRoot 存在/缺失；…`；`库：frames.db <MB> MB；frames <n>；entries <n>；cold <k> 份 / <MB> MB`；`开关：` 下逐行 `<key>: true/false`；`降级原因：…`（无则「无」） |

## 装配

- 本包**永久不上 npm、不公开发布或推广**，也不打公开 release 承诺；仅限本地源码自取。需要时把源码 clone 到本地，或手动覆盖旧目录升级，再以 link / junction 挂到 profile 的 `node_modules`；`cordis.patch.yml` 为装配补丁示例。
- 装好后把 `her_xinhai` 加进 `~/.dsh-fish/config.json` 的 `tools.allow`，工具面才会出现；检索与主人侧归档 / 归类 / 清理 / 诊断动作都在这一个工具里。
- 起步阈值（出口预算、回声衰减、相关度门槛）可在 patch.yml 的 `config.budget / recall / relevance` 覆盖；自动采集开关与阈值走 `config.autoCollect`（`onCompaction` / `onIdleScan` 默认 false，`idleHours` 默认 6、`scanIntervalMs` 默认 30 分钟、`batchSize` 默认 5）；自动冷存清理走 `config.autoCollect.gc`（`autoGcEnabled` 默认 false，`gcMaxBytesMb` / `gcOlderDays` 默认 0 = 不按该维度清）；缺项或非法值回退内核默认，模板见 `cordis.patch.yml` 注释示例。
- 可调旋钮分两档：**日常档**（`budget.resultLimit / resultLimitMax / listClip / findClip / refClip / aroundMin / aroundMax / readClip / readPerTurn`、`relevance.minScore / relaxFactor`、`custom.stopSingle / synonyms / aliases`）面向调出口密度与召回松紧；**进阶档**（`relevance.fusion` 六分量权重、`relevance.identity` 六档身份权重、`bm25.k1/b`、`phraseIdfFloor`、`coverageDemoteLambda`）面向懂量纲的人，不知道自己在调什么就别动。本机词表 `custom.stopSingle`（追加停用单字）、`custom.synonyms`（追加同义组 `[基准, ...扩展]`）、`custom.aliases`（追加别名组，格式同同义组）只叠加、不动内置表；别名进召回词（同义只加权打分），群昵称、简称、记事叫法对不上时按表互通。追加停用字只影响之后新采集，存量需 refresh 重采。
- 调参顺序（比推荐数值更可靠）：先看召回够不够（候选数 / 覆盖率 / 漏召位次）→ 进了池却沉底才调排序（权重 / 降权 / 身份压权）→ 最后才动候选池（门槛 / 停用表 / IDF 压制）。数值拿自己库的典型问句跑基准长出来，默认值只是出厂起步值与「宁滥不漏」的立场，不冒充已标定。
- 各项功能由 `config.features` 下的独立开关控制，**默认全部关闭**；详见下方「功能开关」一节。

## 离线导入脚本（方案 A，主人本机维护用）

- 不进宿主工具面、不挂自动钩子；命令行直调，用于重建帧库后补录历史流水、或大批存量一次性灌入。复用采集链路的冷存隔离、离线解析、批次写隔离与幂等去重；默认只补缺采会话，重跑不重复入库；**不自动删旧条目**。
- 用法（源码根目录下）：

```bash
node scripts/import-all.mjs [选项]
```

| 选项 | 说明 |
| --- | --- |
| `--fish-root <dir>` | 心海根目录（默认 `~/.dsh-fish`） |
| `--dsh-home <dir>` | 本体流水目录（默认 `~/.dsh`） |
| `--data-dir <dir>` | 帧库 / 冷存目录（默认 `<fish-root>/xinhai`） |
| `--batch-size <n>` | 每批份数 1~50（默认 10） |
| `--session <id>` | 只补指定会话 |
| `--refresh` | 强制重扫已归档会话（默认跳过） |
| `--features on\|off` | 入库管线档位：`on` 全开 / `off` 全关（默认 `off`，与外发出厂一致） |

- 单份会话失败不中断整轮，错误列在输出末尾；枚举 / 开库失败退出码 1。离线脚本不走宿主 `features` 配置，管线档位由 `--features` 显式指定。

## 存量昵称补号回填脚本（主人本机维护用）

- 不进宿主工具面、不挂自动钩子；命令行直调，只负责把老库里没挂上号、但剥出了昵称的条目按桥历史对照表补号。新采集链路在 `nicknameIdAttachEnabled` 开时自动走同一条反查，本脚本只回填存量。
- 口径：一个昵称唯一对应一个号才补；一对多歧义 / 查表无记录留空不猜；已有号不覆盖；主人（owner）条目不反查；只改 `userId` 列，不动身份档、正文、倒排与实体。
- 用法（源码根目录下）：

```bash
node scripts/backfill-nickname-ids.mjs [选项]
```

| 选项 | 说明 |
| --- | --- |
| `--fish-root <dir>` | 心海根目录（默认 `~/.dsh-fish`） |
| `--dsh-home <dir>` | 本体流水目录（默认 `~/.dsh`） |
| `--data-dir <dir>` | 帧库 / 冷存目录（默认 `<fish-root>/xinhai`） |
| `--session <id>` | 只回填指定会话 |
| `--apply` | 真正写库；缺省只干跑出报告，不改库 |

- 干跑报告分三类：可唯一补号、多号歧义（列出候选号）、查表无记录；`--apply` 在事务内幂等更新，只补 `userId` 为空的条目。

## 召回率基准（Recall@K，标定用尺子）

- 阈值 / 降权系数 / 泛词表标定前，先有一把尺子：查询 + 期望条目逐条标注，看期望条目进没进前 K。**独立命令行跑**，不依赖 FRSH 宿主运行时，只读帧库、不写库、不改本体。
- 正例放外部 cases 文件：复制 `scripts/bench-cases.example.json` 为 `scripts/bench-cases.json`，逐条填 `query`（怎么问）、`match`（期望命中条目：`{ sessionId }` 或 `{ textIncludes: '独特正文片段' }`）、`note`（可选）。也可用 `--cases <file>` 指定别处的文件。

```bash
node scripts/recall-benchmark.mjs [--cases <file.json>] [--report] [--features on|off] [--fish-root <dir>] [--data-dir <dir>]
```

- **填写约束（影响尺子准不准）**：`query` 写成自然问句或近义改写，**不要把条目原文整句照抄**——照抄自召回会虚高；`textIncludes` 取条目独有片段，别用多条都含的泛词；短应答 / 表情 / 纯标点跳过。
- 输出两档：不带 `--report` 在本机打印逐条明细（含查询句，仅供本人回看）；带 `--report` 只出脱敏 JSON 报文——序号 / 位次 / 命中 + Recall@1/@3/@5 + 位次分布，剥查询句、备注、正文片段、会话 id 与路径，报文头部附 privacy 说明。
- 框架逻辑见 `lib/core/recall/benchmark.js`（`normalizeCases` / `runBenchmark` / `summarize` / `buildReport`），夹具自检见 `test/recall-benchmark.test.mjs`。
- **口径局限**：正例来自自己的库，属于自库自证，词面召回偏乐观；换说法 / 真实口语相关性测不到，严格 Recall 仍需真人 query 正例对照。

## 规模预期与倒排边界（观察项）

- 当前切词口径：CJK 实词单字 + 相邻双字滑窗全量入倒排（高频功能字 / 虚词 / 代词已由停用集剔出），拉丁 / 数字整词保留。词项行随条目近似线性增长——千条级库已达十万量级词项行；条目到万条级时倒排行与检索耗时会同步抬升。
- 字符三元组预存：正文三元组入库时算好存 `trigrams` 表，查询读现成集合、不再每条候选现翻正文；每条多存一份三元组行，数量随正文长度线性涨（长文约为字符数−2 个三元组），与 `terms` 词项倒排分开存，不重复计词频。
- 这一项**列为观察，不提前压召回**：万条级库先按实测跑检索性能基线（候选数 / 命中数 / 单查耗时，沿用 Recall 基准框架复测），不在候选池、门槛或切词口径上先行收紧。
- 后续评估方向（库量上来、实测确有压力再动，改动前先看基线）：单字另走一路（不进主倒排、或作低权重旁路）、低频词按 df 截断；现阶段保留「命中优先于速度」的取向。


## 使用数据与隐私（标定样本）

心海可在本地记一份**动作骨架样本**，用来校准检索阈值、降权系数与泛词表。这套口径隐私优先：**只收数字和结构，不碰记忆正文，也不识别本人**。装配 / 分发给他人前，请先把这一节知情说明读给对方。

**本地记什么**（`usageLogEnabled` 开才写，落 `usage_samples` 表，仍在本机帧库内）：

- 一次 `find` 的骨架：查询词数、去重双字词表长度、命中数、候选数、前 3 条的相对位次 / 分数 / 覆盖率、本次耗时；
- 一次 `read` 回挂：点开的是最近一次 `find` 的第几位（相对位次，不带条目身份）；
- 同一次换词序列用 `trace_id` 串起：短时窗（起步 10 分钟）内连续查询归同一组，轮次递增；超时另开新组。

**一律不记、不导出**：

- 查询原句——原句只留在本机 `query_log` 供本人回看，不进样本表、不进报文；
- 记忆正文、条目 `entryId`、会话 `sessionId`、目录路径、昵称 / userId、思考内容；
- 条目身份到位次的映射只放进程内存（`entryId → 位次`），不落库，进程重启即失。

**匿名标识**：

- 报文里的 `visitorId` 是首启时随机生成的 UUID，存在本机 `meta` 表；不用昵称、userId 或目录路径做哈希（短哈希易枚举反推），也不可逆推出是谁；清库、换机即换新 id。
- 同一个人的多次查询靠这个稳定随机 id + 轮次序号对齐换词序列，但对齐不出真实身份。

**导出报文**（`usage-report`，只走面板 / CLI 主人通道，本体工具面调不动）：

- 只读聚合，**不联网、不自动上报、不写文件**；报文在工具结果里以 JSON 给出，由主人自行决定是否发出。
- 报文结构：`schema`、导出时间、匿名 `visitorId`、库规模画像（条目数 / 会话数 / 日期跨度，计数非身份）、按 `traceId` 归组的各轮骨架；头部附 `privacy` 说明段。
- 双字词项默认**不附出**；仅 `usageExportEnabled` 开时，报文轮次里才带双字词（词项仍可能带出话题线索，保守档保持关闭）。
- 动作只是弱标签：点开 ≈ 相关，没点开 ≠ 不相关（可能只是没耐心）；线上动作推不出「正确答案是谁」，严格 Recall@3 正例仍靠离线基准集逐条对照。

**存哪 / 怎么清**：样本与帧库同在本机 `frames.db`；删除帧库（清库重建）即一并清除，没有独立远端副本。两个开关出厂默认全关。

## 功能开关（默认全关，由主人选择）

心海把入口、入库管线、召回打分拆成独立布尔开关，**出厂默认一个都不开**。插件与装配者不替主人决定：装到新主人处时，先由主人确认要启用哪几项，再在配置里逐项置 `true`（认 `true` / `'true'`，其余值回退关闭）。配置可平铺，也可包一层 `xinhai`。开关缺省值定义在内核 `lib/core/config.js`（`DEFAULTS.features`），装配注释模板见 `cordis.patch.yml`。

```yaml
# cordis.patch.yml → config（示例：只开检索、实体抽取；采集与自动钩子仍关）
xinhai:
  features:
    recallEnabled: true      # 检索工具 her_xinhai（list / find / state / read）
    collectEnabled: false     # 自动采集钩子（手动归档并入 her_xinhai 的 collect 动作）
    audienceGateEnabled: false # 受众门：群聊外人侧仅当前群 heard 可见；离线自用可不开
    entitiesEnabled: true      # 规则实体抽取入 entities 表
    usageLogEnabled: false     # 本地记脱敏动作骨架样本（不存原句 / 正文 / 身份）
    usageExportEnabled: false  # usage-report 报文附双字词项；默认关，只给词数与长度
  collect:
    # 采集 cwd 前缀白名单；空数组 = 默认只采 fishRoot 目录树下的会话，其他 workspace 私聊不入库。
    scope: []
  autoCollect:
    onCompaction: false
    onIdleScan: false
    # 自动冷存清理：只清冷存副本，绝不自动删库内条目；库条目连带删除只能 gc 手动显式带参。
    gc:
      autoGcEnabled: false   # 自动清理总开关；关则采集收尾后不跑
      gcMaxBytesMb: 0        # 冷存总量阈值（MB），0 = 不按大小清
      gcOlderDays: 0         # 保留天数，0 = 不按日期清
```

### A · 入口开关

| 开关 | 对应功能 | 关闭后 |
| --- | --- | --- |
| `recallEnabled` | 检索工具 `her_xinhai`（list / find / state / read） | 不注册检索工具，她手上没有翻记忆入口；帧库仍可被采集写入 |
| `collectEnabled` | 自动采集钩子（压缩落定 / 静止兜底）；手动归档并入 `her_xinhai` 的 `collect` 动作 | 不挂后台采集；手动归档动作仍随 `her_xinhai` 出现（受 `recallEnabled` 注册控制） |
| `audienceGateEnabled` | 受众门：场景二分类（群聊＝外人侧，其余兜底主人侧）+ 身份可见矩阵；独立开关，不随 `recallEnabled` 绑死 | 不做侧别 / 身份过滤，检索与写库口不按受众拦（离线自用单机可不开） |

### B · 入库管线开关（只影响之后新采集；存量已落库不变，要回退需 refresh 重采）

| 开关 | 对应功能 | 关闭后 |
| --- | --- | --- |
| `thinkingColdEnabled` | reasoning 原文落 cold 独立 jsonl，库内存回查指针 | 思考元信息（有无 / 字数）仍记，但原文不落冷存、无指针 |
| `toolTraceEnabled` | 工具调用痕迹配对，落帧级 `toolRefs`（工具名 / 是否出错 / 结果字数） | 不记这轮调过什么工具；出口工具痕迹行自然无数据 |
| `entitiesEnabled` | 规则版实体抽取：@提及昵称、书名号作品、桥接说话人，入 `entities` 表 | 不抽实体；召回侧实体命中分量也无候选 |
| `clusterEnabled` | 完全重复条目归簇，出口同簇折叠（只显代表一条） | 重复条目不归簇、不折叠，各条独立出现 |
| `trivialFilterEnabled` | 短无意义条剔除：嗯 / 哦 / 啊、表情、纯标点等极短应答 | 这类短应答也会落库进候选 |
| `bridgeUnwrapEnabled` | 群聊桥接信封剥壳，拆出说话人昵称、取正文 | 桥接包裹原样保留进正文，不拆说话人 |
| `bridgeIdAttachEnabled` | 采集时读桥本地历史，按会话 + 时间 + 原话回挂发送者号；读不到 / 对不上留空 | 不读桥历史，条目发送者号一律留空 |
| `nicknameIdAttachEnabled` | 回挂号之后再按昵称反查补号：桥历史里该昵称唯一对应号才补上；一对多 / 查不到留空，主人条目不反查、已有号不覆盖 | 缺号条目不再按昵称反查，号维持留空 |

### C · 召回打分开关（只影响查询当下重排，不动库）

| 开关 | 对应功能 | 关闭后 |
| --- | --- | --- |
| `entityBoostEnabled` | 实体命中加分分量 | 打分不含实体分量，纯靠词面 |
| `recallBoostEnabled` | 复现回声：同一条被反复调取，窗口内次数压成软抬权 | 不记、不叠加复现权重 |
| `identityBoostEnabled` | 身份类型差异化权重（owner / heard / model / auto / plugin 等） | 各身份平权起步 |
| `coverageDemoteEnabled` | 覆盖率软降权：融合分乘 `1−λ·(1−cover)`，低覆盖条目下沉；cover=1 不打折，纯单字不打折 | 不按覆盖率压序，候选原样排序；只降序不踢池、不进门槛 |
| `phraseBoostEnabled` | 整段子串命中分量：≥3 字连续 CJK 段在正文整段包含；段不含标点，不跨句假连续；泛段可按 `phraseIdfFloor` 压 | 不算整段命中，连续搭配只靠词面 / trigram |

### D · 展示出口开关（只影响返回文本，即时生效，不动库）

| 开关 | 对应功能 | 关闭后 |
| --- | --- | --- |
| `markersEnabled` | 行内小标记：思（带思考块）、↑（有上一轮）、↓（有下一轮）；另在 `read` 的 `model` 行尾挂「当时的回复…」时效注 | 列表 / 定位结果不带这些提示标记，`read` 不显时效注；正文不变 |
| `evidenceTagEnabled` | `find` 行内证据标注：`[勉强对]` 弱证据标 + `对上 x%` 覆盖率来路句；与 `markersEnabled` 解耦，命中结论 verdict 行始终独立显示 | 不显弱证据 / 来路句；结论行与正文不变 |
| `toolTraceLineEnabled` | read 每轮正文末尾「本轮工具：…」痕迹行 | 出口不显工具行；与 B 档 `toolTraceEnabled` 区分：那是入库记不记，这是出口显不显 |
| `latencyLineEnabled` | 返回末尾一行本次耗时 | 不显耗时行（耗时仍记进查询日志） |
| `thinkingReadEnabled` | `read` 带 `thinking:true` 时从该会话冷存回捞本条思考原文，走 thinking 独立额度截断；`state` 只挂回捞提示 | read / state 仍只给字数元信息，不回原文；与 B 档 `thinkingColdEnabled` 区分：那是入库落不落副本，这是出口显不显 |

### E · 标定样本开关（只落脱敏骨架，不存原句 / 正文 / 身份）

| 开关 | 对应功能 | 关闭后 |
| --- | --- | --- |
| `usageLogEnabled` | 本地把 `find` / `read` 的骨架数字写入 `usage_samples`：词数、去重词长、命中 / 候选数、前 3 分数与覆盖率、点开位次、耗时；同序列按时间窗归组 | 不记任何动作样本；`usage-report` 报文为空 |
| `usageExportEnabled` | `usage-report` 报文轮次附双字词项 | 报文只给词数与词表长度，不带具体词项（保守档） |

### 场景识别约定

场景（`group` / `private` / `channel`）决定受众门把会话归到主人侧还是外人侧。现行桥的离线流水事件里不带 `scene` / `channel`，`agentPreset` 多为 `standard`，场景靠下面这条链逐级兜底判定：

1. **channels.json 会话映射（权威）**：fish 落盘的场次表，`sessionId → scene` 直接定档。兼容两种结构——`{ version, list: [{ key, scene, sessionId }] }` 与顶层数组；条目取 `sessionId ?? id`，`scene` 缺失时用 `key` 兜底（`qq-group:` 一类前缀归一到 group，`qq-private:` 归到 private）。文件缺失、JSON 损坏、条目非对象或缺 id 都静默跳过回空表，交后续兜底，不抛错。
2. **事件自带 `source.scene`**：映射未命中时沿用事件字段直给。
3. **标题关键词兜底**：会话标题命中默认关键词「群聊」（可配 `groupKeywords` 覆盖）判 group。
4. **旧桥命名 / preset 约定**：id 前缀 `qqb-g-` → group、`qqb-p-` → private；`source.channel` 含「群」或 `agentPreset` 含 `qq-chat` 判 group。
5. **兜底 `private`**：以上都没命中不替主人猜群，落主人侧。

身份随定稿场景回填：桥接消息 `source.kind` 为 `user`，群场景记 `heard`（群里其他说话人），私场景记 `owner`（主人自己说的）；`qq` / `wechat` 记 `heard`，`model` 记 `model`，自动唤醒记 `auto`，插件来源记 `plugin`，判不出记 `unknown`。正文信封里出现的「群聊」字样不参与场景判定。

### 受众门口径（`audienceGateEnabled` 开启后生效）

门分两层判定，内核中立不绑宿主：

- **场景二分类**：群聊（`scene=group`）＝外人侧；私聊 / 频道 / 判不出＝主人侧。场景判定优先级：fish 落盘的 `channels.json` 会话映射（权威）＞ 事件自带 `source.scene` ＞ 标题关键词兜底（默认「群聊」）＞ 旧桥前缀 / channel / agentPreset 约定 ＞ `private`；映射文件缺失 / 解析失败时静默走兜底规则。
- **身份可见矩阵**：主人侧六档（owner / model / auto / plugin / unknown / heard）全可见；外人侧仅 `heard`（群里其他说话人）可见，owner / model / auto / plugin / unknown 一律隐藏；外人侧 `model` 保守不放开。
- **按人分档（只认稳定 QQ 号，昵称仅显示不参与匹配）**：问话人分主人 / 白名单 / 普通群友 / 黑名单四档。黑名单成员的条目在外人侧一律隐藏；普通群友仅当前群 heard 可见；白名单熟人除当前群 heard 外，可跨群看到 ① 本人发言（条目号＝问话人号）、② 本条 @ 到问话人的条目；取不到问话人号时保守按普通群友，不放开白名单跨群。
- **互动关系落库**：采集时从桥历史回挂本条 @ 到的号数组（`mentionedUserIds`）；引用对象号桥历史当前不落（只标是否引用主人），`quotedUserIds` 列先留空框架，等桥补被引用者号字段后再接。存量条目多未挂号，分档要等回挂号后才对得上，新采集挂上号的条目先生效。
- **跨工作区**：翻全部工作区（allWorkspaces）只主人侧可用，外人侧直接拒。
- **未归类条目**（`frames.cwd` 空）：入库不阻断；日常 list / find 不可见，不混进目录结果；仅主人通道通过管理动作查看。管理动作 `orphans`（列未归类会话）、`reassign`（把某会话帧批量归入指定目录）、`collect`（手动归档）、`gc`（清冷存 / 连带删条目）、`diag`（只读诊断）、`usage-report`（脱敏标定报文）只挂面板动作接口与 `scripts/admin.mjs` 命令行，本体 MCP 工具面不注册、调不动。
- **兜底**：直调 / 测试无任何执行上下文按主人侧兼容放行；运行时有上下文但解析不出会话 id，保守按外人侧收紧（无 sessionId 全隐藏），不默认主人侧放行；宿主侧受众上下文取不到目录时保守拒绝并回具体原因，不退化成全库；主人看未归类走单独管理动作。
- **遗留**：发送者号两层兜底——先按会话 + 时间 + 原话回挂桥本地历史（`bridgeIdAttachEnabled`），对不上且剥出了昵称的再按昵称反查唯一号（`nicknameIdAttachEnabled`）；桥历史缺失、一对多歧义、查不到仍留空不猜。昵称只作补号线索与显示，不作分人依据；反查号属敏感字段，不进导出报文、不进检索出口标注。引用对象号桥历史当前不落，引用跨群可见待桥补字段后再接。

> 底层清洗细则（渠道标签、旧桥包裹拆解、路径占位、引用块占位、think 标签去痕、空白折叠）不外露成开关；要调优先改规则本身。阈值 / 权重按上面两档走 `budget / recall / relevance / custom` 覆盖链：日常档可调出口密度与召回松紧，进阶档权重类不懂别动；样本攒够前默认值只是起步值，不冒充已标定。

## 测试

`npm test`（`node --test test/`）。各模块覆盖与用例口径见 `docs/regression.md`；其中：

- `test/panel.test.mjs`：面板后端——白名单放行 / 焊死项拒收、两层深拼、回环主机校验、覆盖层删键回落、只读快照计数与脱敏、前后端可写路径交叉对齐。
- `test/client.test.mjs`：面板前端契约——IIFE 注册、factory 产物注入与组件、端点路径、zh/en 字典键一致。

## 运行要求与测试钩子

- 依赖 Node 内置 `node:sqlite`，需 **Node ≥ 22.5**；模块在函数内按需加载，版本不够或缺模块时插件走静默降级，不会顶层加载失败。
- `package.json` 的 `engines` 只在包安装环节被读取，**Electron 宿主不会读它**；装到内嵌 Node < 22.5 的宿主时，`node:sqlite` 加载失败、帧库不可用，插件仍能加载但检索 / 采集口降级，日志 warn 会提示版本原因。
- 帧库带 schema 版本（`PRAGMA user_version`）；版本不符时拒绝打开并提示重建。`resetDatabase(path)` 提供清库重建入口（删 db 及 `-wal`/`-shm` 后重建表）。
- `vacuum(store)` 手动收缩帧库（回收墓碑 / 删除后的空闲页）；VACUUM 整库重写，不自动跑，`gc` 连带删条目后按需调用。`gc` 动作可清冷存副本、并在主人显式 `withEntries:true` 时连带删库内旧条目；**按保留期自动淘汰库条目**的策略未定，自动档只清冷存、不删库条目，其余冷热淘汰入口待策略落地后再接。
- 装配时可经 `config.openStore` 注入自定义建库函数，便于测试模拟「库不可用 / 临时库」；不传则用内核默认 `openDb`。
