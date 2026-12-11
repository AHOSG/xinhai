# 心海回归考卷（T8 基准）

固定语料 + 固定查询集，锁「该命中的命中、不该命中的不凑数、过滤维生效」这类硬性质。
阈值与权重待真机标定，本卷只守性质不锁分数。跑法：`node --test test/regression.test.mjs`。

## 考卷集

| 编号 | 查询 | 语料锚点 | 预期 |
| --- | --- | --- | --- |
| 1 | 环带 | 星图环带结构 | 命中 s-ring 条目 |
| 2 | 午饭 | 正文含「吃饭」 | 经同义组命中 s-meal 条目 |
| 3 | 你我他 | — | 纯代词，不出候选 |
| 4 | 量子拓扑叠层反应堆 | — | 无关，不硬凑候选 |
| 5 | 星图 环带 天气 | 三条语料 | 结果按 score 降序 |
| 6 | 天气（session=s-weather） | 天气条目 | 只回该会话条目 |

## 模块覆盖（对应单测）

- `smoke`：入口挂载、建表、库缺失静默降级、resolveConfig 阈值与 features 开关合并（默认全关 / 覆盖归一 / xinhai 包裹）、collect 管理动作并入 her_xinhai 跑通且独立写库工具不注册、effect 关停注册走工厂形式（装载后句柄保持打开，停用才关库）、动作返回末尾挂耗时行、默认全关时不注册检索工具、入口单项只开检索、耗时行开关关时出口不显耗时 / 单项开挂耗时行；查询日志指纹带版本号、打分分量按开关出 1/0（14）
- `ingest`：zstd 多帧解析、行→帧映射、身份/场景判定、回执壳判注入、userId 预留取值、reasoning 原文保留（多段拼接 / 空壳带原文 / 无思考留空）、切词停用功能字不入 token 而实词单字与双字保留、缺 seq 事件派生稳定 entryId 后缀（11）
- `writer`：归一落库、派生量、批次写隔离、幂等去重、半成品作废、帧级 toolRefs/injections、清库重建、schema 版本校验、VACUUM 收缩、脏库重入清凭据列、思考-only 空壳保留并单独计数、userId 落库透传、thinkingRef 指针落库且 reasoning 原文不进正文列与倒排、v2→v3 迁移补列、实体 person 泛称 / 编号 / 残片收窄、桥接信封剥图注 / 预算行 / 场景括号与双结尾指令壳只留原话、私聊信封兜底剥抬头与结尾指令、think 闭合标签剥除留原话、会话凭证行与回群协议条款块剥除（凭据不落正文）、工具回显壳行按强特征组合剥离（耗时回执 / 工具名·动作 / JSON 片段 / 结果回执 / 用量 / 孤立时间戳），混排保留原话、归簇键与存量回填（同会话同哈希同簇 / 跨会话分簇 / 思考壳不挂簇 / recluster 幂等补键）、功能开关闸：全关时短应答保留 / 实体不入库 / 簇键留空 / 帧级工具痕迹落空数组，实体 / 短应答剔除 / 归簇 / 工具痕迹单项开各自生效；缺 seq 同文落库不撞主键；入库 text 列为剥壳原话；重采区分新增 / 更新（冲突 UPDATE 不计新增、updated 单列计数、size 回传源文件字节），terms/entities 的 entryId 索引存在；三元组入库预存集合与正文现算一致、重采覆盖旧三元组随派生清理不残留、存量回填幂等二次不重复；高风险标落 tags（external 记 source、入站缺号缺昵称记 attribution、普通条目留空）（39）
- `recall`：实词命中、同义扩展、人称消权、降序、分量分列、实体命中加权、工作区 cwd 隔离、实词单字放行、旧时间戳强匹配不被年龄硬过滤、查询停用单字不进 contentTerms、打分分量全关时实体 / 回声置 0 且身份平权为 1、归簇折叠关闭时相同正文不合并、身份权重覆盖透传改写 owner boost、融合权重覆盖透传检索正常、分量归一 0–1 区间；trigram 查询级缓存与现算一致、权重为 0 时分量跳过回 0、预存缺失回退按正文现算且分量与读预存一致（21）
- `actions`：list / find / read / state 四动作面、预算截断与窗口记账、list offset 翻页、库规模回显（空 / 有命中均挂行）、state 无 entry 回总览、规模行附隔壁归档条数（只按工作区 cwd 墙计，同目录被 session/日期收窄的不算隔壁；隔壁总数双列正文与壳，壳不混进正文；不展开内容，跨区为 0 不显示）、find 摘录取本条正文不串帧首句、read/state 支持 seq+session 回退、read 默认只出本条且 `around:1` 跨帧取前后各一轮整轮正文并标轮边界、list 摘录取本条正文不串帧首句、list/find 行挂相邻轮上下文标记（↑ 上一轮 / ↓ 下一轮）、思考块标记（思）与同轮多条标记（轮×N，同帧正文总条数）、同簇折叠（完全重复只显代表一条，标同簇×N）、read 每轮块尾挂本轮工具痕迹行（按工具名聚合次数 / 出错 / 结果字数，无痕迹不输出，不带入参与结果全文）、展示开关闸：行内标记关时不显 ↑↓ / 思 / 轮× / 同簇×、工具痕迹行关时不显本轮工具，标记单项开恢复；read/state 跨工作区目录读不到隔壁归档；gc/diag 等管理动作撤出本体工具面、经通道门按调用通道拦（tool 拒，panel/cli/direct 主人通道放行）；find 命中分布结论（首条低覆盖前置没对上大半 / 单条无旁证 / 首条突出 / 多条接近）、压线条目挂 `[勉强对]`、位次并进条目括号 `(entryId · #k)`、低覆盖条目挂覆盖率来路句 `对上 x%[，靠扩展词对上]`（只标注不过滤）、覆盖率软降权（开关开时低覆盖条目乘折扣下沉，只压序不踢池不进门槛）、尾行三数「命中 M；候选 K」（未列全才补显出 N）、余条计数并附下一偏移 offset、零命中只留候选数、usage-report 经 panel/cli/direct 主人通道出脱敏报文、tool 通道被通道门拦；read 出口只见剥壳原话不带信封壳；弱证据标 / 覆盖率来路句走独立开关 `evidenceTagEnabled`、与行内小标记 `markersEnabled` 解耦，verdict 结论行不挂标注开关；find 摘录以命中词为锚点居中取片段、锚点找不到退化从头截；state 总览挂同步台账行（最近一批滞后 / 成败、待同步与失败计数、空库分清未同步到 / 确实没有）；review-queue 列未复核高风险条目并滤掉已复核、review-done 回写复核标记不改归属，两动作 tool 通道拦、panel/cli/direct 放行（49）
- `gc`：冷存候选计划（session 单取 / olderThan 日期 / maxBytesMb 大小取交集；大小未超阈值候选为空、释放 0，超阈值才在日期集内从最旧往上剪）、dry-run 不删文件与库行、真删冷存保留库条目并挂旧条目提醒、withEntries 显式级联删 entries→terms/entities/sidecar/recalls→frames/ingest_batches 且其他会话不动、vacuum 可选、无候选兜底、diag 路径 / 库规模 / 开关逐行 / 降级原因字段齐全且不泄 userId、diagInfo 库不可读计数回 0 与 Node 版本降级、autoCollect.gc 默认全关与覆盖归一；pruneCold 拒绝越界 sessionId（`..` / 绝对路径进 rejected）、目录外诱饵不被删（14）
- `meta`：committed 后 meta 回写口径与全表聚合一致、meta 命中不跑全表聚合（探针计数）、meta 数值非数 / 失效回退聚合、meta 表缺失回退聚合（4）
- `recluster-defer`：apply 同步返回时 NULL 行未回填、定时器跑完补键；立即 dispose 后定时器被清、NULL 行保持无游离回填（2）
- `withdraw`：撤回标记字段命中写碑且不进倒排、检索滤掉；deleted/withdrawn/removed/revoked 各字段识别；无标记行为不变全部 tombstone=0（3）
- `replace`：跨 seq 区间替换旧条目打墓碑清派生、区间外不动；同 seq 改稿归并一行且旧词项不残留；区间内找不到旧条目的 seq 跳过不补幽灵行（3）
- `audience-gate`：场景二分类、身份可见矩阵、条目可见性、前置门拒由、外人侧 list/read 过滤、allWorkspaces 跨区拒、未归类条目日常隐藏、orphans/reassign/gc/diag 管理动作 tool 通道拒、panel/cli/direct 主人通道放行、同目录私聊帧对群外人不可见的 scene 墙（list/find 双保险）、find 身份白名单与当前群会话下推 SQL 后分页 total 只数可见条目且 offset 续跑不跳条、list 有条目但全被拦住走中性空态且不报总数、read/state 主人侧显式会话放行未归类条目而外人侧仍拦、按人四档（主人 / 白名单 / 普通群友 / 黑名单，名单只认号）、黑名单成员条目外人侧一律隐藏、白名单跨群见本人发言与被 @ 条目、取不到问话人号保守按普通群友、find 白名单放开会话与目录墙后由后滤判豁免（18）
- `audience`：身份档位枚举与归一、heard 当前群匹配、跨群 heard 不混、问话人四档判定（黑名单 / 白名单 / 普通群友 / 无号兜底）、黑名单条目隐藏、白名单本人发言与被 @ 豁免跨群、非 heard 身份白名单也隐藏（11）
- `scene-identity`：映射优先于标题 / source.scene / 旧前缀、标题关键词兜底、无信号私形态判 private、source.scene 回填会话场景、身份随定稿场景回填 heard、判定优先级链、channels.json 两种结构与 key 前缀兜底、缺文件 / 坏 JSON / 非对象条目静默回空表（8）
- `bridge-replay`：真机桥形态匿名骨架（`session-<hex>` + `standard` + 信封文本）落库后走真实受众门回放——映射判群 inbound=heard / outbound=model，同群外人只见 heard 不见 model；标题兜底判群 heard 可见；兜底私形态 inbound=owner，外人侧看不到；正文壳「群聊」字样不参与场景判定（4）
- `collect-scope`：白名单前缀树下保留、其他 workspace 排除、首帧读不到 cwd 保守排除、前缀等值与目录边界（父目录匹配 / 平级不误纳）、无白名单不做 cwd 过滤全枚举（3）
- `context-cost`：工具 schema 与 list/find/read/state/gc/diag 出口字符上限（2）
- `journal`：复现回声窗口计数、查询日志落库（3）
- `usage`：匿名 visitor id 首启生成且稳定、骨架记账不含原句 / 正文 / entryId、同窗轨迹 round 递增、read 回挂最近 find 位次且不落 entryId、报文聚合轨迹与库画像且剥离原句 / 会话 / 路径、词项默认不带仅 exportTerms 开才附、报文头部 privacy 说明（7）
- `benchmark`：cases 归一兼容裸数组与 `{cases:[]}` 包裹并滤缺查询 / 缺匹配键非法条、多档 Recall@1/3/5 与位次分布（top1–5 / after5 / miss）、报文剥查询句 / 备注 / 正例键只留序号位次与聚合、报文头部 privacy 说明；口语 paraphrase 难例组只跑出位次不硬断言召回、不据此调参（4）
- `collect`：分批编排 planBatch——默认跳过已 committed 会话、offset/batchSize 切片续跑、单补 session 不过滤、refresh 强制重扫、offset 越界空批兜底；Map 指纹口径 size 一致跳过 / 变化重采（6）
- `thinking`：reasoning 原文落 `cold/<session>/reasoning.jsonl`——条目对齐、无思考返回 null 不写文件、重写覆盖不残留旧条目（4）
- `thinking-read`：N15 调取出口——调取开关关带参不回原文；开关开 + `thinking:true` 按 entryId 回捞本条；不带参只给字数提示；冷存缺失 / jsonl 找不到条目中性回退不抛栈；外人侧受众门拦取不到；thinking 独立额度截断且不占正文池；entryId 定位不带出同会话另一条；state 开关开 / 关提示差异且不摊原文（8）
- `auto`：分源开关默认全关、字符串 true 归一、双关零监听、压缩落定 end 无 error 触发 / 带 error 与非 end 不触发、busy 并发重投只采一次、静止轮询跳过 known 与新近、增量指纹下已采但文件变大的静止会话重采、dispose 后事件与 tick 均不再触发（8）
- `regression`：上表 6 条硬性质（6）
- `config`：日常档条数 / 摘录 / 翻轮 / 放宽系数缺省回退 DEFAULTS、合法覆盖生效、非法回落与越界钳制、resultLimitMax 小于 resultLimit 被抬升、aroundMax 小于 aroundMin 纠正、xinhai 包裹层同样解析、collect.scope 默认空数组 / 去空去重 / 非数组回空；archive.provider 默认 unset、大小写归一、非法回退 unset，门面 local/unset 接通、trillion/both 留空未接不双写（9）
- `custom-vocab`：追加停用单字不进入库词频与查询实词、双字词组保留；追加同义组经查询扩展；配置解析只收单字、同义组至少两词并去空去重；缺省 custom 为空表（4）
- `panel`：白名单放行日常 / 进阶档可写字段、焊死项（自动采集段 / 路径 / 注入句柄 / 回填延迟）与未知键拒收；两层深拼覆盖不丢未覆盖段且不改入参；回环主机校验放行 localhost / 127.0.0.1 / [::1] 与带端口、拒收跨源主机；FileStore 串行读写、null 删键回落；只读快照给计数 / 路径布尔 / 生效与默认值且序列化不含 userId / 昵称 / sessionId / 正文；前端会写路径逐条交叉对齐白名单（6）
- `client`：IIFE 注册 id 为包名、factory 为函数；factory 产物注入 slots/locale、返回 apply 与测试面组件、端点路径对齐后端；zh/en 字典键集合一致且非空（3）

合计 264 用例，全绿。

## 代码分层（中立内核 + fish 适配）

- `lib/core/`：中立内核，不 import 任何宿主包，只依赖 node 内置与模块内相对引用。含 schema/db、归一/切词/实体、writer 落库、整条 recall 检索管线、阈值常量。换宿主可整包复用。
- `lib/fish/`：fish（dsh/cordis）适配层。`index.js` 实现插件契约 `apply/inject/name` 与工具注册、cwd 取值、日志转发；`config.js` 推导 fishRoot/dshHome 路径；`ingest/` 是 v4 流水翻译器（事件类型 → 中立帧/条目模型）、身份/场景判定、群聊桥接剥壳、zstd 解压、sessions 枚举；`store.js` 把桥接剥壳作为 `unwrapBridge` 钩子注入内核 writer。
- 解耦边界：内核 writer 只吃中立条目模型，桥接剥壳经 options 钩子注入；身份/场景判定、v4 事件分支、目录约定全部留在 fish 层。`package.json` main 指向 `lib/fish/index.js`，`./client` 指向面板前端 bundle，`./core/*`、`./fish/*` 经 exports 子路径导出。

## 待真机标定（不挡编码，跑通后再议）

- A4 相关度门槛 0.12、饱和 K 1.2；BM25 k1/b；FUSION 各分量权重；IDENTITY_WEIGHT 起步值。以上均已纳入 `relevance` 配置可逐项覆盖，出厂起步值不变；样本不足前不拍新数字，待真机 query 命中 / 无关反馈攒够分布再回调。
- B1 复现回声 τ=14 天、3τ 窗口、封顶 3 次；两套权重分开标定。
- D14 动作面起步字值、10 分钟窗口累计、thinking 独立额度；行内附加 24 / 1。
- 目录块大小、分页阈值、摘录截断长度。

## 隔离边界现状（已落地 / 缺口）

**已落地**
- 批次写隔离（O-16）：pending → 事务内写库 → 校验通过才 committed；候选只查 committed，半成品 / 失败批次不进检索。
- 注入隔离：非 `user` 真消息（system/developer/tool 事件、wake/proactive/carry 投递、inbox 回放副本）不进正文倒排，只记 `injections` / `wake` / `toolRefs` 摘要。
- 思考隔离：reasoning 不进正文，单记 thinking 标记与字数。
- 身份分档（B2）：owner / heard / model / auto / plugin / unknown 打分加权；离线不绑人、不按昵称合并（D12）。
- 场景标记：scene=group/private/channel 落帧；撤回条目墓碑自过滤。
- 工作区隔离（B4-cwd）：条目按 `frames.cwd` 归目录；检索默认只回当前会话所在工作区，`cwd` 可显式指定，`allWorkspaces=true` 才跨区；路径键入库 / 查询同口径归一。取不到 cwd（离线 / 降级）时退化为不过滤。
- 采集范围边界：枚举后逐份解首帧取 `session.cwd`，默认只采 `fishRoot` 目录树下会话；`collect.scope` 给前缀白名单时按它过滤，读不到 cwd 保守排除，其他 workspace 私聊不进冷存 / 帧库。
- 会话粒度：条目带 sessionId，检索可按 `session` 精确过滤；默认跨会话、同工作区内混查。
- 工具凭据：工具调用不存全文，只留工具名 / 出错 / 结果字数；密钥外形工具名被剔除。
- 边界（D1c）：候选只查心海帧库，不改本体 recall、不回写他方库；入库幂等去重。

**核查修复**
- 帧级凭据落库：`toolRefs` / `injections` 移到 `frames` 表各存一份；条目级两列写空数组，不再把帧级数组重复抄到每条 entry（消除 N 倍膨胀与语义错位）。侧车 `refs` 挂帧级 toolRefs。
- schema 版本：`PRAGMA user_version = 3`；启动时版本不符（旧结构 / 降级）拒绝打开并提示重建。`resetDatabase(path)` 清库重建入口（删 db 及 -wal/-shm 后重建）。v3 相对 v2：entries 增 `thinkingRef` 冷存指针列；v2 旧库打开时自动 `ALTER TABLE` 补列迁移，历史条目指针留空，reasoning 原文回捞走 cold zstd 副本。v2 相对 v1：entries 增 `userId` 预留列。
- 可补字段 upsert：frames / entries 改 `ON CONFLICT ... DO UPDATE`，重入原地刷新身份 / 思考 / 凭据等派生字段，不新增行；terms / entities 仍 OR IGNORE 幂等。
- 检索 cwd 归一：`search()` 层进参先 `normalizeCwd`，不再只靠动作面兜底。
- `frames.hash` 去掉唯一约束（改普通列），正文相同的不同帧不再被静默跳过。
- 剔除计数拆分：`skippedEmpty`（空正文）/ `skippedTrivial`（纯应答）分开统计。
- 条目 `speaker` 不再塞 `sourceKind`；昵称只由桥接剥壳填，普通消息留空。
- `node:sqlite` 改函数内按需加载（createRequire），宿主 Node 版本不够 / 模块缺失时插件仍能加载、走降级，不会顶层 import 炸包。
- 阈值可配置：`resolveConfig(overrides)` 深合并 DEFAULTS，budget / recall / relevance 覆盖从 patch.yml config 透传到预算与检索门槛；缺项 / 非法值回退默认。patch.yml 模板附可选阈值注释示例。
- 空间回收：`vacuum(store)` 手动收缩入口（VACUUM 整库重写，不自动跑，`gc` 连带删条目后按需调用）；墓碑删除后的空闲页可回收。`gc` 动作可按日期 / 总量阈值清冷存副本，主人显式 `withEntries:true` 才级联删库内旧条目；自动清理档只清冷存、不删库条目。
- entry 凭据列回填：entry 的 `ON CONFLICT DO UPDATE` 补上 `toolRefs` / `injections` 两列刷新；旧 bug 弄脏的库（entry 里残留帧级注入 / 凭据）用新代码重入后被清回空数组，脏库可被修好的代码就地回填，不必一律重建。
- list 分页：offset 跳过改用已遍历计数（seen），不再用输出行数；offset>0 第二页能正常翻到后续条目。
- 副本隔离兑现：手动采集解析读的是 `copyToCold` 拷进心海 cold 的副本路径，不再回读宿主活文件；全程不占用宿主文件锁。
- 预算记账：`list` / `find` / `read` 出口每行后 `budget.charge()`，与 `state` 对齐；10 分钟滑动窗口兜底对全部动作生效。
- sidecar.refs 归位：首版判断引用链未接，refs 写 `null`；工具凭据只在 `frames.toolRefs`，不在侧车重复存。
- 思考-only 保留：无正文但有 reasoning 的 outbound 保留空正文壳（`hasThinking=1`、`textNorm=''`），不进倒排 / 实体、检索不召回，state 可查思考元信息。
- terms 重入清理：条目命中冲突刷新时先 `DELETE FROM terms WHERE entryId` 再按当前正文重插，避免新旧两套词项残留。
- 实词单字放行：原先 `isContentTerm` 按 `length>1` 把全部单字候选滤掉，实词单字（灯 / 疤 / 流 / 账）查不到。现拆两层——双字 / 拉丁为主命中；单字只挡停用虚字（的 / 是 / 我 …）。多字查询里单字重合不单独成立（防小库 idf 失真误召），纯单字查询才允许非停用单字召回。
- 回执壳判注入：`（刚才那间房…里有人跟你说话，你回过了…）` 纯转述信封在 parse 层直接进 `injections`（shell=`receipt`），不再塞给落库层二次判空；含真实群友原话的投递壳仍由 `unwrapBridge` 剥信封留原话。
- 跳过计数去重：整帧条目全被跳过时，不再按帧二次累加 `skippedEmpty / skipped`；条目层已逐条计入，避免回执 / 短条回执虚高。
- userId 预留列（D12）：entries 增 `userId` 列；parse 层从 `source.userId/senderId/peerId/from` 与 `data.userId/senderId/peerId` 候选取，取不到留空。离线 v4 流水当前不带发言者 id，首版该列全空；不接实时成员表、不按 id 合并身份，以后桥消息能带 id 时列已在、补解析即可，不必重采加列。
- 空结果库规模回显（D.5 memory blindness）：find / list 无命中时回一行当前作用域规模——committed 非空条目数 + 最早 / 最晚日期；空库提示「本目录 / 库内无归档」。让调用方分清「库里没有」还是「没搜对词」，不新增检索能力。
- 有命中同样挂规模行：list / find 无论有无命中，末尾都带同一行库规模（条数 + 日期范围）；避免命中少量条目时误当成库内全部。`state` 不传 entry 时也回这行总览规模（传 entry 仍是单条侧车详情）。规模行不单独记预算。
- 命中强度可见性（P3）：find 出口按轻重分两层。主判断——开头一行结论：首条覆盖率低于下限先判「没对上大半」，其余按只有一条够上·无旁证 / 首条突出 / 多条接近偏泛分档；贴门槛弱条目逐条挂 `[勉强对]`，放宽轮弱条目由尾行「已放宽」集合级覆盖，两档不重叠。背景——位次并进条目括号 `(entryId · #k)`，条目级覆盖率来路句：覆盖率（命中原查询双字词 ÷ 查询双字词数，单字滑窗不进覆盖率）低于 `coverageTagFloor`（起步 0.3）才挂 `对上 x%[，靠扩展词对上]`（读数取整百分比；原词零命中、命中来自同义词扩展才补扩展来路），只标注不过滤、达标 / 纯单字查询不挂，括号不重复挂覆盖率；尾行三数分开：`命中 M；候选 K`（M=过门槛折叠全集，K=倒排沾边候选），未列全才补 `显出 N` 并附「余 X（offset 下一偏移）」（下一偏移 = 本次 offset + 已显出条数）；齐平不显显出数，零命中只留候选数。锚点分数、分差裸值仍只在 `detail:true`；压线带 `weakBand`、分差拉开 `marginGap`、覆盖率来路下限 `coverageTagFloor`、软降权强度 `coverageDemoteLambda` 为起步值，待真机分布标定。覆盖率软降权（`coverageDemoteEnabled` 出厂关）：开时融合分乘 `1−λ·(1−cover)`，低覆盖条目下沉，cover=1 / 纯单字不打折，只压序不踢池、不进门槛。召回率基准 `lib/core/recall/benchmark.js` + `scripts/recall-benchmark.mjs`（Recall@1/3/5，独立命令行只读真机库、不依赖宿主；正例走外部 cases 文件，`--report` 出脱敏报文剥句 / 正文 / 会话 id），夹具自检 `test/recall-benchmark.test.mjs`。整段子串分量（`phraseBoostEnabled` 出厂关）：查询抽 ≥3 字连续 CJK 段，正文整段包含才加分，段不含标点、不跨句假连续；只抬序不开召回不进门槛，归一 `phraseN`，权重 `fusion.phrase` 起步 0.6、泛段下限 `phraseIdfFloor` 起步 0，均待标定。覆盖单字去重（`dropCoveredSingleEnabled` 出厂关）：查询内双字拆字符并集，落在并集里的非停用单字不再单独进召回/打分，独立单字保留；只动查询侧，入库倒排不动，短文本召回分不靠单字重复计兜底，待闲时基线复测不误砍后再议默认档。首句泛词剔除（`tagStopwordFloorEnabled` 出厂关）：首句碰中但 idf 低于 `tagIdfFloor`（起步 0）的泛词不计 tag 位置加成，有区分度的首句命中仍保留；只压序不踢池、不进门槛，floor 待真机分布标定。首句只认双字（`tagMultiCharOnlyEnabled` 出厂关）：首句命中只认双字及以上词项，单字首句浮层不计 tag 加成，对齐召回多字才成立口径；只压序不踢池、不进门槛，待离线基线复测不误砍后再议默认档。
- 隔壁边界计数（D.5 memory blindness 补强）：规模行另按工作区墙附注「隔壁 X 条，不参与检索」；隔壁总数 = 隔壁正文 + 隔壁思考空壳，双列拆开（壳为 0 时只出正文数）。正文口径：全库 committed、tombstone=0、`textNorm!=''` 总数 − 当前 cwd 同口径总数；壳口径：同条件 `textNorm='' AND hasThinking=1` 全库 − 当前 cwd。隔壁只数跨工作区（cwd 不同）的条目，同目录被 session / 日期范围收窄掉的不算隔壁（没跨墙，只是本次没选中）；只计数、不读隔离区内容；当前工作区为空但别处有归档时同样标出隔壁条数，避免把工作区隔离误判成「这事从没发生过」；`allWorkspaces` 跨区时隔壁为 0、不显示附注。
- find 摘录修正（真机 B）：命中条目摘录取本条 `textNorm`，不再误用帧级 `firstSentence`（同 turn 首条多为主人 inbound）；此前 model 条目会带出同帧主人首句，观感成身份标错 / 内容串号。帧首句不再进任何条目摘录（list/find/read 均取本条正文），`firstSentence` 列留在 frames 表供二期轮级分组标题预留。
- 思考空壳单独计数（真机 C）：writer 返回 `thinkingShell`（有 reasoning、无正文的空壳条目数）；采集报告拆「正文条目 / 思考空壳」，规模行在正文条数后附注思考空壳数。落库总数含空壳，检索可见计数只数有正文条目，两者差值即空壳数。
- read / state 回退（真机 A）：entry 用整串 `session:seq` id；只给数字 seq 且带 session 时，按 sessionId + seq 回退查找。工具描述已写明 entry 口径。
- read 窗口改跨轮（真机 D）：默认 `read` 只出本条，不自动铺上下文；新增 `around` 参数，`around:1` 按 turn 帧取同会话上一 / 下一相邻帧，每轮带整轮全部正文，输出标「上一轮 / 本轮 / 下一轮」边界。默认本条返回末尾附回指引（存在相邻轮时提示再传 `around:1`）；单轮会话不附提示。旧同帧条目滑窗口径废弃。
- list 摘录修正（真机 B 残留）：首轮只修了 find 摘录取本条 `textNorm`，`list` 目录行仍取帧级 `firstSentence`；同帧多条共享同一首句，导致 model 条目摘录串成本条之外主人那句（正文层 read 一直是对的）。现 list 摘录同样改取本条 `textNorm`，不再回退帧首句；帧首句不再进任何条目摘录。
- read 查询冗余列清理：`read` 目标条目 SELECT 原先仍回带 `f.firstSentence`，输出实际只用本条 `text`，该字段从未被读取；本轮清掉，actions 层对帧首句零引用。`firstSentence` 列保留在 frames 表（writer 派生落库），仅作二期轮级分组标题预留。
- 衰减软重排钉性质（O-17）：新增 recall 单测，造半年前旧时间戳强匹配条目 + 近期弱沾边条目，`find` 旧强匹配仍召回并排前排。候选 SQL 不按记忆年龄硬过滤，年龄只在同序时作 ts 倒序兜底；不必等大跨度真机库，单测先钉住「旧记忆不被硬砍」这条性质。
- 采集分批 + 进度回写：全量串行采集大会话易撞宿主工具超时（前端报 `tool call aborted`，后台仍跑完）。collect 改分批编排：每次只处理 `batchSize`（默认 5，1~50）份，返回进度 `done/total` 与剩余份数，带 `offset` 再次调用续跑；默认跳过已 committed 会话（重跑只补缺），`refresh=true` 强制重扫增量，`session` 单补不过滤已归档。编排抽纯函数 `planBatch` 单测钉住切片 / 跳过 / 续跑 / 越界兜底。
- 关停 effect 工厂注册（`database is not open` 故障）：cordis `ctx.effect(fn)` 会立即调用 `fn`，并把**返回值**作为停用 disposer 收集；旧写法 `ctx.effect(shutdown, ...)` 把关停函数直接传入，装载当下就执行 `store.close()` 关掉刚打开的句柄，且 `shutdown` 返回 undefined、未注册任何 disposer。之后工具 execute 复用已关闭句柄，报 `database is not open`（`ERR_INVALID_STATE`）；库文件本身健康、无锁、路径无误，重启宿主不缓解。改为 `ctx.effect(() => shutdown, ...)` 工厂形式：装载时只登记关停函数，插件停用 / ctx 回滚时才真正关库。补 smoke 单测模拟 cordis effect 语义，钉住「装载后句柄保持打开、停用才关库」，旧写法该用例即失败。
- 句柄失效自愈兜底：execute / collect 取句柄前先 `PRAGMA user_version` 轻探；句柄已关闭 / 失效时旧句柄兜底关闭、按库路径重开替换 `store`，重开失败置空走原有静默降级，不在调用路径抛错。属故障兜底，不替代上面的根因修复；effect 测试相应改为「停用关库后下次调用自愈重开仍可用」。
- 行内上下文 / 思考标记：list / find 每条摘录前挂小标记——`思`=这条带思考块（hasThinking）；`↑`=同会话还有上一轮、`↓`=还有下一轮（按帧序批量算相邻帧，非逐条查库）。让调用方先挑有上下文 / 有思考的条目，不必盲 read 几千字；无相邻轮、无思考则不占位。
- 同轮多条标记：同一帧（同一 turn）内多条正文，行内挂 `轮×N`（N=该帧当前结果集正文总条数，含同轮回复）。原先一轮连发几句各成独立条目，召回一起上易被当成多件事；现在标明同属一轮，读取时按同轮整体看。输出层标注，不改落库结构、不合并正文。
- 动作返回耗时行：her_xinhai 各动作出口末尾挂一行耗时（<1s 用 ms，否则秒），供判断要不要换词再查一次；耗时同时落 query_log.latencyMs。
- 隔壁思考壳数：隔壁/路过归档计数双列正文与壳（`正文 X / 壳 Y`），壳不混进正文；当前作用域规模行也附本域思考空壳数。旧 bundle 未加载时只显示正文数，重启加载新代码后壳列可见。
- clusterId 聚类（O-7，口径①已落地）：同会话正文 `textHash` 完全相同归一簇，簇键 `c_<sessionId>:<textHash>`；落库时写入条目 `clusterId`，旧库由 `recluster()` 启动 / 自愈重开后幂等补 NULL 行。检索出口（find / list）同簇只保留最高分 / 最新代表一条，代表挂 `同簇×N`（N=本次命中集内同簇条数），其余重复不再占行；思考空壳不参与归簇。近重复（不同措辞复述，Jaccard 高相似）依赖相似度阈值，样本不足、暂缓标定，留待条目分布攒够后再接；当前只归完全相同。
- read 工具痕迹行：`read` 展开的每个帧块正文末尾挂一行「本轮工具：工具名（成功/出错，结果 N 字）」，按工具名聚合次数与出错标记；痕迹只在帧级 `toolRefs`，仍不带入参与结果全文、不进倒排。本轮没调工具的帧不挂该行；行走 read 预算计费，预算不足跳过。
- 功能开关化（默认全关，由主人选择）：入口（检索 / 采集）、入库管线（思考冷存 / 工具痕迹 / 实体 / 归簇 / 短应答剔除 / 桥接剥壳）、召回打分（实体命中 / 复现回声 / 身份权重）拆成 `config.features` 下独立布尔，出厂默认全部 false，插件与装配者不替主人决定；关闭时入口不注册、管线步骤跳过、打分分量不叠加。内核函数 features 缺省视为全开（兼容直调 / 离线脚本），运行时由适配层传入默认全关的 features。自动采集两路仍走独立 `autoCollect` 段。开关只影响之后新采集与查询当下，存量已落库不变，回退需 refresh 重采。
- D 档展示出口开关（同口径默认全关）：行内小标记 `markersEnabled`、find 证据标注 `evidenceTagEnabled`（弱证据标 `[勉强对]` + 覆盖率来路句，与行内标记独立，verdict 结论行不挂此闸）、read 工具痕迹行 `toolTraceLineEnabled`、末尾耗时行 `latencyLineEnabled`、思考原文调取口 `thinkingReadEnabled` 拆成独立布尔；关闭时对应提示 / 行不拼进返回文本，正文与库不变，查询当下即时生效。`markersEnabled` 开时，read 的 model 时效注同段（一轮）只挂第一条 model，后续不重复拼注。工具描述文案随开关条件拼接，关掉的展示项不再提示。耗时仍记进 query_log，只是出口不显。
- 库统计缓存（X4）：`libraryStats` 的 N / avgLen 落 `meta` 表（key/value：`entry_count` / `avg_chars`），检索优先读缓存；缺表 / 缺键 / 非有限正数 / `<1` 回退全表聚合，原聚合函数保留兜底。批次 committed 后重算覆盖写 meta，回写失败不阻断 committed；`gc` 连带删条目后同样刷新。idf 的 df 仍按查询词查 terms，不经缓存。
- 归簇回填延迟化（N3）：开库 / 句柄重开路径不再同步跑 `recluster` 全量回填；改装载后延迟一次性触发（默认 1500ms，可由 `reclusterDelayMs` 覆盖），不挡第一次查询，失败仍 catch 不阻断检索。回填定时器随 dispose 一起 clear，不留游离定时器 / Promise。
- 撤回墓碑识别位（X6-1）：parser 预留识别口——字段候选 `deleted/recalled/withdrawn/removed/revoked` 为真，或事件 type 命中撤回 / 删除类，条目写 `tombstone=1`；墓碑条目不进 terms / entities 倒排，list/find/read 按既有 `tombstone=0` 自过滤。当前 v4 流水不带这些信号，分支空转、不改现有行为；不新增实时撤回事件订阅（宿主没推撤回源）。
- replace 旧稿残留清理（X6-3）：`surfaceOp={op:'replace',startSeq,endSeq}` 按闭端点展开被替换 seq 集合随帧带出；writer 落库时同 `(sessionId, seq)` 先清旧派生（terms / entities / sidecar）再写新稿，entryId 不同的残留旧行删除；区间内在库旧条目清派生并打墓碑，找不到旧条目的 seq 跳过、不补幽灵行、不波及其他会话。append 路径不变。真机口径：27 份 v4 流水里 replace 357 条，345 条单 seq（多为 system/tool 非正文事件），12 条大区间为压缩检查点；区间端点含闭端点，`sourceEventSeqs` 与单 seq 区间一致，大区间以 seq 范围为准。
- README 场景识别约定与出口标注分层（P3-18）：补「场景识别约定」小节，展开 channels.json 权威映射口径（两种结构 / `sessionId ?? id` / `qq-group:`·`qq-private:` key 前缀兜底 / 缺文件坏件非对象条目静默回空表）、`source.scene`、标题关键词兜底、旧桥前缀与 preset 约定、兜底 private，以及身份随定稿场景回填；出口字符对照注明两类标注分层闸——行内小标记挂 `markersEnabled`，弱证据 `[勉强对]` 与覆盖率来路句挂独立 `evidenceTagEnabled`，两者解耦，verdict 结论行不挂标注闸。

**缺口（未做硬隔离）**
- B4 群/私受众门（已落地，`audienceGateEnabled` 独立开关）：`audience.js` 场景二分类——group 判外人侧，私聊 / 频道 / 判不出兜底主人侧；主人侧六档身份全可见，外人侧仅 heard 且只限当前群会话（owner / model / auto / plugin / unknown 隐藏，model 保守不放开）。场景判定优先级：fish 落盘 `channels.json` 会话映射（权威）＞ 事件 `source.scene` ＞ 标题关键词兜底 ＞ 旧桥前缀 / channel / agentPreset 约定 ＞ private；映射缺件静默走兜底。检索门：外人侧在 SQL 层下推 `f.scene='group'`，私聊旧稿对群不可见，另拒跨工作区、缺群目录拦截；主人侧未跨区缺目录拦截防串区。运行时上下文取 `agent.session.header`；有上下文但解析不出会话 id 保守按外人侧收紧（无 sessionId 全隐藏）；直调 / 未传 audience 按主人侧兼容不过滤。写库门：工具面通道拦群外人采集（后台自动钩子不传 audience，按主人侧放行）；gc / diag 等管理动作撤出本体工具面，仅面板 / CLI / 直调主人通道可调。按人分档：问话人按号分主人 / 白名单 / 普通群友 / 黑名单，名单只认 QQ 号；黑名单条目外人侧隐藏，白名单跨群见本人发言与被 @ 条目，取不到号保守按普通群友；互动关系 @ 号落 `mentionedUserIds`，引用对象号桥历史当前不落，`quotedUserIds` 留空框架待桥补字段。残留边界：引用跨群可见待桥补被引用者号；存量条目多未挂号，分档待回挂号后生效。
- 身份不合并：heard 多条来源不挂到同一人；改口 / 删除只按条目墓碑，没有跨条目传播。
- 正文敏感内容未做脱敏（仅挡工具名外形）；本地单用户旁路，首版不设多用户访问权限。

## 装配方式

- 包入口 `main = lib/fish/index.js`，中立内核在 `lib/core/`；永久不上 npm、不公开发布或推广，仅限本地源码自取——clone 源码或手动覆盖旧目录后，以 link / junction 挂到 profile 的 `node_modules`。
- `cordis.patch.yml`：`insert` 一条 `fish-xinhai / dsh-fish-xinhai`，config 传 `fishRoot`、`dshHome`。
- 装好后把 `her_xinhai` 加进 fish 的 `tools.allow`，工具面才出现；检索与归档 / 归类 / 清理 / 诊断管理动作都在这一个工具里。
- 离线核验：包可 resolve + import，导出 `apply/inject/name` 完整；空库静默降级不抛。

## 首版已知缺口（未接，留二期 / 后续迭代）

- 实体（O-14）：规则版已写入 entities 并接入检索命中加权；person 已剔角色泛称（机器人 / 发言人 / 消息 / 提醒…）、英文数字编号、助词代词开头残片与过长短句，首尾引号装饰符归一清除。仍混入少量普通词与 @ 后长句残片，二期用词典 / NLP 收窄。
- 侧车（B3）：每条条目已写占位行（verdict=active，refs=null）；改口 / 定稿 / 否定等语义判断与判断引用链未接。
- 工具凭据 / 思考不进索引：`toolRefs`、`thinking` 只落帧级 / 条目元信息，不切词进 `terms` 倒排；「那天用某工具查过什么」这类词法检索查不到，需走 state / 后续旁路。
- 思考原文冷存（二期已落）：reasoning 原文按会话落 `cold/<sessionId>/reasoning.jsonl` 明文，`entries.thinkingRef` 存相对指针；原文不进正文列 / 倒排 / 实体。调取出口（N15 已落）：`thinkingReadEnabled` 独立开关（默认关），`read` 带 `thinking:true` 按 entryId 回捞本条，走 thinking 独立额度截断，`state` 不摊开；缺副本 / 找不到条目中性回退。历史 v2 条目无指针，回捞自然落空。
- 撤回墓碑：`tombstone` 列有读时自过滤；X6-1 已在 parser/writer 预留识别口（撤回字段 / 事件 type 命中即写碑、不进倒排）。但当前 v4 流水不带撤回信号、宿主也不推撤回源，识别分支空转，库里不会自行产生墓碑条目；库内已撤回内容仍可能被检索到，彻底清理只能走 `gc` 手动连带删条目。
- B4 受众门（已落地）：场景二分类 + 身份可见矩阵 + 检索 / 写库 / 管理三门，由 `audienceGateEnabled` 独立开关控制（详见上「缺口」段受众门条目）；离线脚本 / 内核直调未传 audience 按主人侧放行，群聊外人侧仅回当前群 heard。撤回墓碑已自过滤；工作区 cwd 已隔离。
- B6 长内容指针化：长条目仍整段入库，指针与冷存拆分未做。
- 采集触发链路：**手动归档**走 `her_xinhai` 的 `collect` 动作（主人侧；枚举 zstd → 冷存副本隔离 → 解析落库，幂等，可按 session 单补）；**自动调度钩子**已接两路——压缩落定事件（`compaction/end` 且无 `data.error`）单补该会话、静止轮询兜底（跳过已 committed 会话、静止超 `idleHours`，按 `batchSize` 切一批）。两路各自独立开关 `autoCollect.onCompaction` / `autoCollect.onIdleScan`，默认全 false；开关关闭时不挂监听、不起定时器，停用即零后台；会话级 busy 闸防重入，单份失败不中断。
- **离线一次性导入**（方案 A，0.4.2）：`scripts/import-all.mjs` 命令行直调，不注册进宿主工具面、不挂自动钩子；编排 `lib/fish/ingest/import-all.js` 跨批循环补缺（`--refresh` 重扫已归档、`--session` 单补），复用同一冷存隔离、离线解析、批次写隔离与幂等去重；不自动删旧条目。管线档位不走宿主 `features`，由 `--features on|off` 显式指定，缺省 `off` 与外发出厂一致；单份失败不中断整轮。
- 本体 events 标签挂接、本体计数旁参叠加（B1 第二路）未接。
- 短正文 + 小库 idf 失真，个别无关命中相关度偏高；门槛 / 权重待真机分布标定。
- 预留占位（首版有意留空，二期再填）：`clusterId` 已落「完全重复」归簇键；近重复（不同措辞复述）聚类仍留占位，待阈值有分布依据后再接。sidecar `verdict` 全 `active`，未接改口 / 定稿 / 否定判断。
- terms 倒排膨胀：单字词项占大头；入库侧已不写停用功能字（虚词 / 代词 / 高频泛动词），新采集库倒排随之变小；存量库 terms 残留停用字，检索侧查询时已剔除，物理清理待重跑采集或单独清词脚本。是否继续砍实词单字待真机分布标定后再议；空间回收靠手动 `vacuum()`。
- 归档清理入口（N8 已落地）：`gc` 动作清冷存副本（默认 dry-run，`confirm:true` 才真删），`withEntries:true` 才级联删库内旧条目（不可恢复），`vacuum:true` 按需收缩；自动清理档 `autoCollect.gc` 只清冷存、绝不自动删库条目。**按保留期自动淘汰库条目**的策略未定，其余冷热分层淘汰入口待策略落地后再接。

## 宿主流水留存口径

- compaction 之后事件原地追加同一流水文件，不物理删除早期事件；`compaction/prune` 只是把历史挤出当前上下文窗口的阴影标记，落盘事件不删。
- rotate 换会话时旧文件改名留档、不删；归档只打标记、不清流水。本体当前未见按天数 / 数量自动清旧流水的逻辑。
- 意义：离线回捞历史原文暂时安全；cold 双份留存兜底防手动 reset、日后本体加清理、文件损坏。只有走采集链路（手动归档 / 已开启的自动钩子）的会话才在 cold 留隔离副本；两路自动源默认关闭。
