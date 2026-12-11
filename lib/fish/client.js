/**
 * dsh-fish-xinhai —— 浏览器半侧（路线 B：自带本地 web 服务）。
 *
 * 在「设置 → 插件」配置卡里渲染心海面板：只读库状态快照 + 日常档配置 + 进阶档折叠区。
 * 与后端只有两个端点：
 *   GET  /api/dsh-fish-xinhai/state     读整份状态快照（只读）
 *   POST /api/dsh-fish-xinhai/settings  写一个白名单路径（value=null = 删除覆盖，回落部署默认）
 *
 * 写法约定（与仓内其它 DSH 插件一致，务必保留）：
 *   - 整个文件是一个 IIFE，返回模块对象；
 *   - REGISTRATION = { id, factory } 经 window.__ModuleLoader__.load() 注册；
 *   - React 不是依赖，由 factory 收到的 loaderRequire("react") 交进来；
 *   - 同时在 CommonJS 下导出 REGISTRATION，便于 Node 侧测试直接加载。
 *
 * 样式只用宿主主题里真实存在的 --dsw-* 变量；写错变量名整条 CSS 会被判非法、静默失效。
 *
 * @module dsh-fish-xinhai/client
 */
var dsh_fish_xinhai_client = (function () {

	const NS = "dsh-fish-xinhai";
	const STATE_PATH = "/api/" + NS + "/state";
	const SETTINGS_PATH = "/api/" + NS + "/settings";

	/* 保存后订阅：任何一次 /settings 写入成功，把后端回的整份快照并回面板。 */
	let settingsSavedListener = null;
	function broadcastSettingsSaved(payload) {
		if (typeof settingsSavedListener !== "function") return;
		try { settingsSavedListener(payload); } catch { /* 订阅者出错不该影响保存本身 */ }
	}

	/* ------------------------------------------------------------------ */
	/* 文案                                                                */
	/* ------------------------------------------------------------------ */
	const zh = {
		"panel.title": "心海记忆库",
		"panel.subtitle": "fish 旁路长期记忆：离线副本隔离采集、词法召回补充层。",
		"panel.loading": "读取中…",
		"panel.error": "读取失败：{error}",
		"panel.updated": "更新于 {time}",
		"panel.refresh": "刷新",
		"panel.versionHint": "宿主在激活时把客户端 bundle 读进内存；改完 client.js 需重启 DSH 才生效。版本号变了即说明新构建已加载。",

		"section.status": "库状态（只读）",
		"section.daily": "日常档",
		"section.advanced": "进阶档（谨慎）",
		"advanced.warn": "不知道自己在调什么就别动：这些权重 / 阈值只影响检索排序与门槛，调错会漏召回或塞进无关旧记忆。",

		"status.entries": "正文条目",
		"status.frames": "帧",
		"status.sessions": "会话",
		"status.entities": "实体",
		"status.cold": "冷存会话",
		"status.size": "库文件",
		"status.paths": "数据目录",
		"status.tools": "已注册工具",
		"status.reasons": "降级 / 提示",
		"status.noTool": "未注册（检索开关未开）",
		"status.ok": "正常",

		"group.entry": "入口开关",
		"group.ingest": "入库管线",
		"group.score": "召回打分",
		"group.display": "展示出口",
		"group.calib": "标定样本",
		"group.budget": "预算与摘录",
		"group.recall": "时效衰减",
		"group.custom": "本机词表",
		"group.fusion": "融合分量权重",
		"group.identity": "身份类型权重",
		"group.bm25": "BM25 参数",
		"group.threshold": "门槛 / 带",

		"action.saved": "已保存",
		"action.saving": "保存中…",
		"action.save": "保存",
		"action.reset": "恢复默认",
		"action.dirty": "未保存",
		"action.saveError": "保存失败：{error}",

		"switch.on": "开",
		"switch.off": "关",
		"custom.stopSingle.hint": "追加停用单字，逗号分隔；只影响新采集，存量需 refresh 重采。",
		"custom.synonyms.hint": "同义改述组，每行一组：基准词, 扩展词, 扩展词…；只在查询侧扩展召回。",
		"custom.aliases.hint": "同一实体的叫法，每行一组：标准名, 群昵称, 简称…；查询任一叫法都能互通召回。",
		"audience.whitelist.hint": "白名单 QQ 号，逗号分隔；熟人可跨群看本人发言与被 @ 条目。只认号，昵称不参与匹配。",
		"audience.blacklist.hint": "黑名单 QQ 号，逗号分隔；其条目在外人侧一律隐藏。只认号。",
		"idList.placeholder": "123456, 789012",
		"synonyms.placeholder": "电脑, 笔记本, 机器\n开心, 高兴, 快乐",
		"stopSingle.placeholder": "的, 了, 啊",
	};

	const en = {
		"panel.title": "Xinhai Memory",
		"panel.subtitle": "Fish side-channel long-term memory: offline-isolated collection, lexical recall.",
		"panel.loading": "Loading…",
		"panel.error": "Load failed: {error}",
		"panel.updated": "Updated {time}",
		"panel.refresh": "Refresh",
		"panel.versionHint": "The host reads the client bundle into memory at activation; restart DSH after editing client.js. A changed version chip means the new build is loaded.",

		"section.status": "Library status (read-only)",
		"section.daily": "Daily",
		"section.advanced": "Advanced (caution)",
		"advanced.warn": "Do not touch these unless you know what you are doing: weights / thresholds affect ranking and cutoff; wrong values drop recall or pull in irrelevant old memories.",

		"status.entries": "Entries",
		"status.frames": "Frames",
		"status.sessions": "Sessions",
		"status.entities": "Entities",
		"status.cold": "Cold sessions",
		"status.size": "Database file",
		"status.paths": "Data paths",
		"status.tools": "Registered tools",
		"status.reasons": "Degradation / notes",
		"status.noTool": "None (recall switch off)",
		"status.ok": "OK",

		"group.entry": "Entry switches",
		"group.ingest": "Ingest pipeline",
		"group.score": "Recall scoring",
		"group.display": "Display output",
		"group.calib": "Calibration samples",
		"group.budget": "Budget & excerpt",
		"group.recall": "Decay",
		"group.custom": "Local vocab",
		"group.fusion": "Fusion weights",
		"group.identity": "Identity weights",
		"group.bm25": "BM25 params",
		"group.threshold": "Thresholds",

		"action.saved": "Saved",
		"action.saving": "Saving…",
		"action.save": "Save",
		"action.reset": "Reset",
		"action.dirty": "Unsaved",
		"action.saveError": "Save failed: {error}",

		"switch.on": "On",
		"switch.off": "Off",
		"custom.stopSingle.hint": "Extra stop single chars, comma-separated; affects new collection only, existing data needs refresh re-ingest.",
		"custom.synonyms.hint": "Synonym groups, one per line: base, alt, alt…; expands recall on the query side only.",
		"custom.aliases.hint": "Names of the same entity, one per line: canonical, nickname, short…; any variant recalls the same entry.",
		"audience.whitelist.hint": "Whitelist QQ IDs, comma-separated; they can see their own and @-mentioned entries across groups. IDs only, nicknames are not matched.",
		"audience.blacklist.hint": "Blacklist QQ IDs, comma-separated; their entries are hidden on the guest side. IDs only.",
		"idList.placeholder": "123456, 789012",
		"synonyms.placeholder": "computer, laptop\nhappy, glad, joyful",
		"stopSingle.placeholder": "the, of, a",
	};

	/* ------------------------------------------------------------------ */
	/* HTTP                                                                */
	/* ------------------------------------------------------------------ */
	async function getJson(path) {
		const response = await fetch(path, { headers: { accept: "application/json" }, cache: "no-store" });
		const body = await response.json().catch(() => null);
		return { status: response.status, body };
	}
	async function postJsonOrThrow(path, payload) {
		const response = await fetch(path, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json" },
			cache: "no-store",
			body: JSON.stringify(payload),
		});
		const body = await response.json().catch(() => null);
		if (body === null || body.ok !== true) {
			throw new Error(typeof body?.error === "string" ? body.error : "HTTP " + response.status);
		}
		return body;
	}

	/* ------------------------------------------------------------------ */
	/* React（由 loader 注入，不是依赖）                                    */
	/* ------------------------------------------------------------------ */
	let api = null;
	function provideClientReact(value) {
		if (typeof value !== "object" || value === null) {
			throw new Error("client: the loader did not hand over a react module");
		}
		api = value;
	}
	function reactApi() {
		if (api === null) throw new Error("client: react used before clientFactory ran");
		return api;
	}
	const h = (type, props, ...children) => reactApi().createElement(type, props, ...children);
	const useState = (initial) => reactApi().useState(initial);
	const useEffect = (effect, deps) => reactApi().useEffect(effect, deps);
	const useCallback = (callback, deps) => reactApi().useCallback(callback, deps);
	const useRef = (initial) => reactApi().useRef(initial);

	/* ------------------------------------------------------------------ */
	/* 字段标签（缺省回退键名）                                              */
	/* ------------------------------------------------------------------ */
	const LABELS = {
		"features.recallEnabled": "检索工具",
		"features.collectEnabled": "自动采集",
		"features.audienceGateEnabled": "受众门",
		"features.thinkingColdEnabled": "思考冷存",
		"features.toolTraceEnabled": "工具痕迹",
		"features.entitiesEnabled": "实体抽取",
		"features.clusterEnabled": "重复归簇",
		"features.trivialFilterEnabled": "短应答剔除",
		"features.bridgeUnwrapEnabled": "群聊剥壳",
		"features.bridgeIdAttachEnabled": "回挂发送号",
		"features.nicknameIdAttachEnabled": "昵称补号",
		"features.entityBoostEnabled": "实体加分",
		"features.recallBoostEnabled": "回声抬权",
		"features.identityBoostEnabled": "身份权重",
		"features.coverageDemoteEnabled": "覆盖率降权",
		"features.phraseBoostEnabled": "整段加分",
		"features.dropCoveredSingleEnabled": "覆盖单字去重",
		"features.tagStopwordFloorEnabled": "首句泛词剔除",
		"features.tagMultiCharOnlyEnabled": "首句只认双字",
		"features.markersEnabled": "行内标记",
		"features.evidenceTagEnabled": "证据标注",
		"features.toolTraceLineEnabled": "工具痕迹行",
		"features.latencyLineEnabled": "耗时行",
		"features.thinkingReadEnabled": "思考调取",
		"features.usageLogEnabled": "动作记账",
		"features.usageExportEnabled": "标定导词项",

		"budget.resultLimit": "默认返回条数",
		"budget.resultLimitMax": "条数硬顶",
		"budget.listClip": "list 摘录字数",
		"budget.findClip": "find 摘录字数",
		"budget.refClip": "state 摘录字数",
		"budget.readClip": "read 摘录字数",
		"budget.readPerTurn": "read 每轮条数",
		"budget.aroundMin": "read 方向下限",
		"budget.aroundMax": "read 方向上限",
		"budget.list": "list 预算字符",
		"budget.find": "find 预算字符",
		"budget.read": "read 预算字符",
		"budget.state": "state 预算字符",
		"budget.windowMs": "窗口毫秒",
		"budget.windowMaxChars": "窗口累计字符",
		"budget.thinking": "思考分账额度",
		"recall.tauDays": "衰减 τ（天）",
		"recall.windowTau": "3τ 窗口倍数",
		"relevance.minScore": "相关度门槛",
		"relevance.relaxFactor": "放宽轮系数",
		"relevance.phraseIdfFloor": "泛段 idf 下限",
		"relevance.coverageDemoteLambda": "覆盖率降权强度",

		"relevance.weakBand": "压线带倍率",
		"relevance.marginGap": "首末分差阈值",
		"relevance.coverageTagFloor": "来路标注下限",
		"relevance.fusion.trigram": "字符覆盖",
		"relevance.fusion.tag": "首句命中",
		"relevance.fusion.identity": "身份加权",
		"relevance.fusion.recall": "回声抬权",
		"relevance.fusion.entity": "实体命中",
		"relevance.fusion.phrase": "整段子串",
		"relevance.identity.owner": "主人",
		"relevance.identity.heard": "群内听过",
		"relevance.identity.model": "模型",
		"relevance.identity.auto": "自动采集",
		"relevance.identity.plugin": "插件",
		"relevance.identity.external": "外部转述",
		"relevance.identity.unknown": "未知",
		"relevance.bm25.k1": "BM25 k1",
		"relevance.bm25.b": "BM25 b",

		"custom.stopSingle": "停用单字",
		"custom.synonyms": "同义组",
		"custom.aliases": "别名组",
		"audience.whitelist": "白名单号",
		"audience.blacklist": "黑名单号",
	};

	function readPath(obj, path) {
		return path.split(".").reduce((node, seg) => (node === undefined || node === null ? undefined : node[seg]), obj);
	}

	/* ------------------------------------------------------------------ */
	/* 样式（只用真实存在的 --dsw-* token）                                   */
	/* ------------------------------------------------------------------ */
	const CONTROL_HEIGHT = 32;
	const S = {
		page: { flex: "1 1 auto", height: "100%", minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden", color: "var(--dsw-alias-label-primary)", fontSize: 14, lineHeight: "22px" },
		header: { flex: "none", display: "flex", alignItems: "flex-start", gap: 12, padding: "16px 0 12px" },
		titleBlock: { flex: 1, minHeight: 0 },
		title: { margin: 0, fontSize: 20, fontWeight: 600, lineHeight: "28px" },
		subtitle: { margin: "2px 0 0", fontSize: 13, color: "var(--dsw-alias-label-secondary)" },
		updated: { color: "var(--dsw-alias-label-secondary)", fontSize: 12, whiteSpace: "nowrap" },
		versionChip: { display: "inline-block", marginLeft: 8, padding: "0 7px", borderRadius: 999, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-2)", color: "var(--dsw-alias-label-secondary)", fontSize: 12, fontWeight: 400, lineHeight: "19px", verticalAlign: "middle", cursor: "help" },
		scroll: { flex: 1, minHeight: 0, overflowY: "auto", overflowX: "hidden" },
		content: { padding: "6px 0 56px" },

		noticeWarn: { display: "flex", alignItems: "flex-start", gap: 8, margin: "12px 0 0", padding: "10px 14px", borderRadius: "var(--dsw-radius-md, 8px)", fontSize: 13, lineHeight: "20px", border: "1px solid var(--dsw-alias-state-warn-primary)", background: "var(--dsw-alias-bg-layer-2)", color: "var(--dsw-alias-state-warn-label)" },

		sectionCard: { border: "1px solid var(--dsw-alias-border-l1)", borderRadius: "var(--dsw-radius-lg, 12px)", background: "var(--dsw-alias-bg-layer-1)", overflow: "hidden", marginTop: 16 },
		sectionHead: { display: "flex", alignItems: "center", gap: 10, width: "100%", padding: "12px 16px", background: "none", border: "none", cursor: "pointer", textAlign: "left", font: "inherit", color: "inherit" },
		sectionHeadTitle: { flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600 },
		sectionBody: { padding: "4px 16px 16px" },
		groupTitle: { margin: "14px 0 2px", fontSize: 12, fontWeight: 600, color: "var(--dsw-alias-label-secondary)", textTransform: "uppercase", letterSpacing: 0.4 },

		fieldGrid: { display: "grid", gridTemplateColumns: "minmax(110px, 190px) minmax(0, 1fr)", gap: "4px 20px", alignItems: "start", padding: "14px 0", borderTop: "1px solid var(--dsw-alias-border-l1)" },
		fieldGridFirst: { display: "grid", gridTemplateColumns: "minmax(110px, 190px) minmax(0, 1fr)", gap: "4px 20px", alignItems: "start", padding: "6px 0 14px" },
		fieldLabel: { fontSize: 13, fontWeight: 600, lineHeight: "20px", color: "var(--dsw-alias-label-primary)" },
		fieldHint: { marginTop: 3, fontSize: 12, lineHeight: "17px", color: "var(--dsw-alias-label-tertiary)" },
		fieldControl: { minWidth: 0 },
		fieldActions: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 8 },
		value: { fontSize: 13, lineHeight: "20px", overflowWrap: "anywhere", wordBreak: "break-word" },
		valueMuted: { fontSize: 13, lineHeight: "20px", color: "var(--dsw-alias-label-secondary)", overflowWrap: "anywhere", wordBreak: "break-word" },

		input: { width: "100%", minWidth: 0, height: CONTROL_HEIGHT, padding: "0 10px", borderRadius: "var(--dsw-radius-md, 8px)", border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-base)", color: "var(--dsw-alias-label-primary)", fontFamily: "inherit", fontSize: 13, outline: "none", transition: "border-color .12s ease" },
		inputFocus: { borderColor: "var(--dsw-alias-brand-primary)" },
		textarea: { width: "100%", minWidth: 0, minHeight: 64, padding: "8px 10px", borderRadius: "var(--dsw-radius-md, 8px)", border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-base)", color: "var(--dsw-alias-label-primary)", fontFamily: "var(--dsw-font-markdown-code-font-family, ui-monospace, monospace)", fontSize: 13, lineHeight: "20px", outline: "none", resize: "vertical" },

		switchTrack: { boxSizing: "border-box", position: "relative", flex: "0 0 auto", width: 36, height: 20, padding: 2, border: 0, borderRadius: 999, cursor: "pointer", transition: "background .12s ease" },
		switchTrackOn: { background: "var(--dsw-alias-brand-primary)" },
		switchTrackOff: { background: "var(--dsw-alias-border-l3)" },
		switchThumb: { display: "block", width: 16, height: 16, borderRadius: "50%", background: "var(--dsw-alias-label-primary-foreground)", transition: "transform .12s ease, background .12s ease" },
		switchThumbOn: { transform: "translateX(16px)" },
		switchThumbOff: { background: "var(--dsw-alias-switch-thumb)" },
		switchTextOn: { fontSize: 13, color: "var(--dsw-alias-label-primary)" },
		switchTextOff: { fontSize: 13, color: "var(--dsw-alias-label-tertiary)" },

		dirty: { fontSize: 12, color: "var(--dsw-alias-state-warn-label)", whiteSpace: "nowrap" },
		saved: { fontSize: 12, color: "var(--dsw-alias-state-success-primary)", whiteSpace: "nowrap" },
		error: { fontSize: 12, color: "var(--dsw-alias-state-error-primary)", overflowWrap: "anywhere" },
		toolChip: { display: "inline-block", margin: "0 6px 6px 0", padding: "0 8px", borderRadius: 999, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-2)", fontFamily: "var(--dsw-font-markdown-code-font-family, ui-monospace, monospace)", fontSize: 12, lineHeight: "20px" },
		chip: { display: "inline-block", margin: "0 6px 6px 0", padding: "0 8px", borderRadius: 999, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-2)", fontSize: 12, lineHeight: "20px", color: "var(--dsw-alias-label-secondary)" },
	};

	/* ------------------------------------------------------------------ */
	/* 小组件                                                              */
	/* ------------------------------------------------------------------ */
	function Button({ variant = "secondary", disabled, onClick, children, title, label }) {
		const base = variant === "primary" ? S.buttonPrimary : variant === "ghost" ? S.buttonGhost : S.button;
		const off = disabled === true;
		return h("button", {
			type: "button",
			style: off ? { ...base, opacity: 0.45, cursor: "default" } : base,
			disabled: off,
			title,
			"aria-label": label,
			onClick: off ? undefined : onClick,
		}, children);
	}

	function SectionCard({ title, open, onToggle, children, tt }) {
		return h("div", { style: S.sectionCard },
			h("button", { type: "button", style: S.sectionHead, "aria-expanded": open, "aria-label": title, onClick: onToggle },
				h("span", { style: S.sectionHeadTitle }, title),
				h("svg", { viewBox: "0 0 16 16", width: 14, height: 14, fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true", style: { transition: "transform .15s ease", transform: open ? "rotate(180deg)" : "none" } },
					h("path", { d: "M4 6l4 4 4-4" }))
			),
			open ? h("div", { style: S.sectionBody }, children) : null
		);
	}

	function StatusRow({ label, value, first, children }) {
		return h("div", { style: first ? S.fieldGridFirst : S.fieldGrid },
			h("div", { style: S.fieldLabel }, label),
			h("div", { style: S.fieldControl }, children !== undefined ? children : h("div", { style: S.valueMuted }, value))
		);
	}

	/** 布尔开关：切换即提交。 */
	function BoolField({ name, label, hint, value, disabled, tt }) {
		const [busy, setBusy] = useState(false);
		const [error, setError] = useState(null);
		const [notice, setNotice] = useState(null);
		const on = value === true;
		const locked = busy === true || disabled === true;
		const toggle = useCallback(async (next) => {
			if (busy) return;
			setBusy(true); setError(null); setNotice(null);
			try {
				const body = await postJsonOrThrow(SETTINGS_PATH, { path: name, value: next });
				broadcastSettingsSaved(body);
				setNotice({ message: tt("action.saved") });
				setTimeout(() => setNotice(null), 2200);
			} catch (reason) {
				setError(tt("action.saveError").replace("{error}", reason instanceof Error ? reason.message : String(reason)));
			} finally { setBusy(false); }
		}, [name, busy, tt]);
		return h("div", { style: S.fieldGrid },
			h("div", null,
				h("div", { style: S.fieldLabel }, label),
				hint ? h("div", { style: S.fieldHint }, hint) : null
			),
			h("div", { style: S.fieldControl },
				h("div", { style: S.fieldActions },
					h("button", { type: "button", role: "switch", "aria-checked": on, "aria-label": label, disabled: locked, style: { ...S.switchTrack, ...(on ? S.switchTrackOn : S.switchTrackOff), ...(locked ? { opacity: 0.45, cursor: "default" } : null) }, onClick: () => toggle(!on) },
						h("span", { style: { ...S.switchThumb, ...(on ? S.switchThumbOn : S.switchThumbOff) } })),
					h("span", { style: on ? S.switchTextOn : S.switchTextOff }, tt(on ? "switch.on" : "switch.off")),
					busy ? h("span", { style: S.saved }, tt("action.saving")) : null,
					notice ? h("span", { style: S.saved }, notice.message) : null
				),
				error ? h("div", { style: { ...S.error, marginTop: 6 }, role: "alert" }, error) : null
			)
		);
	}

	/** 数值字段：草稿 + 保存 / 恢复默认；空草稿提交 null 回落部署默认。 */
	function NumberField({ name, label, hint, value, disabled, tt }) {
		const asText = (v) => (v === undefined || v === null ? "" : String(v));
		const [draft, setDraft] = useState(asText(value));
		const [busy, setBusy] = useState(false);
		const [error, setError] = useState(null);
		const [notice, setNotice] = useState(null);
		const [focused, setFocused] = useState(false);
		useEffect(() => { setDraft(asText(value)); }, [value]);
		const dirty = draft !== asText(value);
		const commit = useCallback(async (payloadValue) => {
			if (busy) return;
			setBusy(true); setError(null); setNotice(null);
			try {
				const body = await postJsonOrThrow(SETTINGS_PATH, { path: name, value: payloadValue });
				broadcastSettingsSaved(body);
				if (payloadValue === null) setDraft("");
				setNotice({ message: tt("action.saved") });
				setTimeout(() => setNotice(null), 2200);
			} catch (reason) {
				setError(tt("action.saveError").replace("{error}", reason instanceof Error ? reason.message : String(reason)));
			} finally { setBusy(false); }
		}, [name, busy, tt]);
		return h("div", { style: S.fieldGrid },
			h("div", null,
				h("div", { style: S.fieldLabel }, label),
				hint ? h("div", { style: S.fieldHint }, hint) : null
			),
			h("div", { style: S.fieldControl },
				h("input", {
					style: focused && !disabled ? { ...S.input, ...S.inputFocus } : S.input,
					type: "number", value: draft, disabled: disabled || busy, "aria-label": label,
					onChange: (event) => setDraft(event.target.value),
					onFocus: () => setFocused(true), onBlur: () => setFocused(false),
				}),
				h("div", { style: S.fieldActions },
					h(Button, { variant: dirty ? "primary" : "secondary", disabled: busy || !dirty, onClick: () => commit(draft.trim() === "" ? null : Number(draft)) }, busy ? tt("action.saving") : tt("action.save")),
					h(Button, { variant: "ghost", disabled: busy || draft === "", onClick: () => commit(null) }, tt("action.reset")),
					dirty ? h("span", { style: S.dirty }, tt("action.dirty")) : null,
					notice ? h("span", { style: S.saved }, notice.message) : null
				),
				error ? h("div", { style: { ...S.error, marginTop: 6 }, role: "alert" }, error) : null
			)
		);
	}

	/** 词表字段：stopSingle（逗号分隔单字）。 */
	function StopSingleField({ name, label, hint, value, disabled, tt, placeholder }) {
		const arr = Array.isArray(value) ? value : [];
		const asText = (v) => v.join("，");
		const [draft, setDraft] = useState(asText(arr));
		const [busy, setBusy] = useState(false);
		const [error, setError] = useState(null);
		const [notice, setNotice] = useState(null);
		useEffect(() => { setDraft(asText(Array.isArray(value) ? value : [])); }, [JSON.stringify(value)]);
		const dirty = draft !== asText(arr);
		const parse = () => draft.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
		const commit = useCallback(async (payloadValue) => {
			if (busy) return;
			setBusy(true); setError(null); setNotice(null);
			try {
				const body = await postJsonOrThrow(SETTINGS_PATH, { path: name, value: payloadValue });
				broadcastSettingsSaved(body);
				setNotice({ message: tt("action.saved") });
				setTimeout(() => setNotice(null), 2200);
			} catch (reason) {
				setError(tt("action.saveError").replace("{error}", reason instanceof Error ? reason.message : String(reason)));
			} finally { setBusy(false); }
		}, [name, busy, tt]);
		return h("div", { style: S.fieldGrid },
			h("div", null, h("div", { style: S.fieldLabel }, label), hint ? h("div", { style: S.fieldHint }, hint) : null),
			h("div", { style: S.fieldControl },
				h("input", { style: S.input, type: "text", value: draft, placeholder: placeholder || tt("stopSingle.placeholder"), disabled: disabled || busy, "aria-label": label, onChange: (e) => setDraft(e.target.value) }),
				h("div", { style: S.fieldActions },
					h(Button, { variant: dirty ? "primary" : "secondary", disabled: busy || !dirty, onClick: () => commit(parse()) }, busy ? tt("action.saving") : tt("action.save")),
					h(Button, { variant: "ghost", disabled: busy || draft === "", onClick: () => commit([]) }, tt("action.reset")),
					dirty ? h("span", { style: S.dirty }, tt("action.dirty")) : null,
					notice ? h("span", { style: S.saved }, notice.message) : null
				),
				error ? h("div", { style: { ...S.error, marginTop: 6 }, role: "alert" }, error) : null
			)
		);
	}

	/** 词表字段：synonyms（每行一组：基准, 扩展…）。 */
	function SynonymsField({ name, label, hint, value, disabled, tt }) {
		const arr = Array.isArray(value) ? value : [];
		const asText = (v) => v.map((g) => (Array.isArray(g) ? g : [g]).join("，")).join("\n");
		const [draft, setDraft] = useState(asText(arr));
		const [busy, setBusy] = useState(false);
		const [error, setError] = useState(null);
		const [notice, setNotice] = useState(null);
		useEffect(() => { setDraft(asText(Array.isArray(value) ? value : [])); }, [JSON.stringify(value)]);
		const dirty = draft !== asText(arr);
		const parse = () => draft.split(/\r?\n/).map((line) => line.split(/[,，]/).map((s) => s.trim()).filter(Boolean)).filter((g) => g.length > 0);
		const commit = useCallback(async (payloadValue) => {
			if (busy) return;
			setBusy(true); setError(null); setNotice(null);
			try {
				const body = await postJsonOrThrow(SETTINGS_PATH, { path: name, value: payloadValue });
				broadcastSettingsSaved(body);
				setNotice({ message: tt("action.saved") });
				setTimeout(() => setNotice(null), 2200);
			} catch (reason) {
				setError(tt("action.saveError").replace("{error}", reason instanceof Error ? reason.message : String(reason)));
			} finally { setBusy(false); }
		}, [name, busy, tt]);
		return h("div", { style: S.fieldGrid },
			h("div", null, h("div", { style: S.fieldLabel }, label), hint ? h("div", { style: S.fieldHint }, hint) : null),
			h("div", { style: S.fieldControl },
				h("textarea", { style: S.textarea, value: draft, placeholder: tt("synonyms.placeholder"), disabled: disabled || busy, "aria-label": label, onChange: (e) => setDraft(e.target.value) }),
				h("div", { style: S.fieldActions },
					h(Button, { variant: dirty ? "primary" : "secondary", disabled: busy || !dirty, onClick: () => commit(parse()) }, busy ? tt("action.saving") : tt("action.save")),
					h(Button, { variant: "ghost", disabled: busy || draft === "", onClick: () => commit([]) }, tt("action.reset")),
					dirty ? h("span", { style: S.dirty }, tt("action.dirty")) : null,
					notice ? h("span", { style: S.saved }, notice.message) : null
				),
				error ? h("div", { style: { ...S.error, marginTop: 6 }, role: "alert" }, error) : null
			)
		);
	}

	/* ------------------------------------------------------------------ */
	/* 分组配置                                                             */
	/* ------------------------------------------------------------------ */
	const FEATURE_GROUPS = [
		{ key: "entry", title: "group.entry", keys: ["recallEnabled", "collectEnabled", "audienceGateEnabled"] },
		{ key: "ingest", title: "group.ingest", keys: ["thinkingColdEnabled", "toolTraceEnabled", "entitiesEnabled", "clusterEnabled", "trivialFilterEnabled", "bridgeUnwrapEnabled", "bridgeIdAttachEnabled", "nicknameIdAttachEnabled"] },
		{ key: "score", title: "group.score", keys: ["entityBoostEnabled", "recallBoostEnabled", "identityBoostEnabled", "coverageDemoteEnabled", "phraseBoostEnabled", "dropCoveredSingleEnabled", "tagStopwordFloorEnabled", "tagMultiCharOnlyEnabled"] },
		{ key: "display", title: "group.display", keys: ["markersEnabled", "evidenceTagEnabled", "toolTraceLineEnabled", "latencyLineEnabled", "thinkingReadEnabled"] },
		{ key: "calib", title: "group.calib", keys: ["usageLogEnabled", "usageExportEnabled"] },
	];

	const DAILY_NUMBERS = [
		{ group: "group.budget", paths: ["budget.resultLimit", "budget.resultLimitMax", "budget.listClip", "budget.findClip", "budget.refClip", "budget.readClip", "budget.readPerTurn", "budget.aroundMin", "budget.aroundMax", "budget.list", "budget.find", "budget.read", "budget.state", "budget.windowMs", "budget.windowMaxChars", "budget.thinking"] },
		{ group: "group.recall", paths: ["recall.tauDays", "recall.windowTau"] },
		{ group: "group.threshold", paths: ["relevance.minScore", "relevance.relaxFactor", "relevance.phraseIdfFloor", "relevance.coverageDemoteLambda"] },
	];

	const ADVANCED_NUMBERS = [
		{ group: "group.threshold", paths: ["relevance.weakBand", "relevance.marginGap", "relevance.coverageTagFloor"] },
		{ group: "group.fusion", paths: ["relevance.fusion.trigram", "relevance.fusion.tag", "relevance.fusion.identity", "relevance.fusion.recall", "relevance.fusion.entity", "relevance.fusion.phrase"] },
		{ group: "group.identity", paths: ["relevance.identity.owner", "relevance.identity.heard", "relevance.identity.model", "relevance.identity.auto", "relevance.identity.plugin", "relevance.identity.external", "relevance.identity.unknown"] },
		{ group: "group.bm25", paths: ["relevance.bm25.k1", "relevance.bm25.b"] },
	];

	/* ------------------------------------------------------------------ */
	/* 面板主体                                                            */
	/* ------------------------------------------------------------------ */
	function PanelPage({ tt, localeSubscribe }) {
		const [data, setData] = useState(null);
		const [error, setError] = useState(null);
		const [loadedOnce, setLoadedOnce] = useState(false);
		const [updatedAt, setUpdatedAt] = useState(0);
		const [, setLocaleRevision] = useState(0);
		const [openSections, setOpenSections] = useState({ status: true, daily: true, advanced: false });
		const generation = useRef(0);
		const inFlight = useRef(null);

		useEffect(() => {
			if (typeof localeSubscribe !== "function") return undefined;
			return localeSubscribe(() => setLocaleRevision((r) => r + 1));
		}, [localeSubscribe]);

		const load = useCallback(async () => {
			generation.current += 1;
			const mine = generation.current;
			const isCurrent = () => generation.current === mine;
			inFlight.current?.abort?.();
			const controller = typeof AbortController === "function" ? new AbortController() : null;
			inFlight.current = controller;
			try {
				const { status, body } = await getJson(STATE_PATH);
				if (!isCurrent()) return;
				if (body === null || body.ok !== true) {
					setData(null);
					setError(typeof body?.error === "string" ? body.error : "HTTP " + status);
					return;
				}
				setData(body); setError(null); setUpdatedAt(Date.now());
			} catch (reason) {
				if (!isCurrent()) return;
				setError(reason instanceof Error ? reason.message : String(reason));
			} finally {
				if (isCurrent()) setLoadedOnce(true);
				if (inFlight.current === controller) inFlight.current = null;
			}
		}, []);

		const applySaved = useCallback((payload) => {
			generation.current += 1;
			inFlight.current?.abort?.();
			inFlight.current = null;
			setData((current) => (current === null ? current : (payload && typeof payload === "object" ? { ...current, ...payload } : current)));
			setUpdatedAt(Date.now());
		}, []);

		useEffect(() => {
			settingsSavedListener = applySaved;
			return () => { if (settingsSavedListener === applySaved) settingsSavedListener = null; };
		}, [applySaved]);

		useEffect(() => {
			let alive = true;
			let timer = null;
			const run = () => { if (alive) load(); };
			const start = () => { if (timer === null) timer = setInterval(run, 30000); };
			const stop = () => { if (timer !== null) { clearInterval(timer); timer = null; } };
			run(); start();
			const onVisibility = () => { if (!alive) return; if (document.visibilityState === "hidden") stop(); else { run(); start(); } };
			document.addEventListener("visibilitychange", onVisibility);
			return () => { alive = false; stop(); document.removeEventListener("visibilitychange", onVisibility); };
		}, [load]);

		const toggleSection = useCallback((key) => setOpenSections((c) => ({ ...c, [key]: !c[key] })), []);

		const effective = data?.effective ?? {};
		const db = data?.db ?? {};
		const tools = Array.isArray(data?.tools) ? data.tools : [];
		const reasons = Array.isArray(db.reasons) ? db.reasons : [];
		const paths = db.paths ?? {};

		if (loadedOnce === false) {
			return h("div", { style: S.page }, h("div", { style: S.header }, h("span", { style: S.subtitle }, tt("panel.loading"))));
		}

		const renderNumberGroup = (group, pathsList) => h("div", { key: group + pathsList.join(",") },
			h("div", { style: S.groupTitle }, tt(group)),
			pathsList.map((p) => h(NumberField, { key: p, name: p, label: LABELS[p] || p, value: readPath(effective, p), tt }))
		);

		const renderFeatureGroup = (group) => h("div", { key: group.key },
			h("div", { style: S.groupTitle }, tt(group.title)),
			group.keys.map((k) => {
				const p = "features." + k;
				return h(BoolField, { key: p, name: p, label: LABELS[p] || k, value: readPath(effective, p), tt });
			})
		);

		const sizeText = typeof db.fileMb === "number" ? `${db.fileMb} MB` : "—";
		const pathChips = Object.entries(paths).map(([key, exists]) =>
			h("span", { key, style: S.chip, title: key }, `${key}: ${exists ? tt("status.ok") : "—"}`)
		);

		return h("div", { style: S.page },
			h("div", { style: S.header },
				h("div", { style: S.titleBlock },
					h("h2", { style: S.title },
						tt("panel.title"),
						data?.plugin?.version ? h("span", { style: S.versionChip, title: tt("panel.versionHint") }, data.plugin.version) : null
					),
					h("p", { style: S.subtitle }, tt("panel.subtitle"))
				),
				h("div", { style: S.updated }, updatedAt ? tt("panel.updated").replace("{time}", clock(updatedAt)) : "")
			),
			h("div", { style: S.scroll },
				h("div", { style: S.content },
					error ? h("div", { style: S.noticeWarn, role: "alert" }, tt("panel.error").replace("{error}", error)) : null,

					/* 状态（只读） */
					h(SectionCard, { title: tt("section.status"), open: openSections.status, onToggle: () => toggleSection("status"), tt },
						h(StatusRow, { label: tt("status.entries"), value: String(db.entries ?? 0), first: true }),
						h(StatusRow, { label: tt("status.frames"), value: String(db.frames ?? 0) }),
						h(StatusRow, { label: tt("status.sessions"), value: String(db.sessions ?? 0) }),
						h(StatusRow, { label: tt("status.entities"), value: String(db.entities ?? 0) }),
						h(StatusRow, { label: tt("status.cold"), value: String(db.coldSessions ?? 0) }),
						h(StatusRow, { label: tt("status.size"), value: sizeText }),
						h(StatusRow, { label: tt("status.paths") }, h("div", null, pathChips)),
						h(StatusRow, { label: tt("status.tools") }, tools.length === 0
							? h("div", { style: S.valueMuted }, tt("status.noTool"))
							: h("div", null, tools.map((t) => h("span", { key: t.name, style: S.toolChip }, t.name)))
						),
						reasons.length > 0
							? h(StatusRow, { label: tt("status.reasons") }, h("div", null, reasons.map((r, i) => h("div", { key: i, style: S.valueMuted }, r))))
							: null
					),

					/* 日常档 */
					h(SectionCard, { title: tt("section.daily"), open: openSections.daily, onToggle: () => toggleSection("daily"), tt },
						FEATURE_GROUPS.map(renderFeatureGroup),
						DAILY_NUMBERS.map((g) => renderNumberGroup(g.group, g.paths)),
						h("div", { style: S.groupTitle }, tt("group.custom")),
						h(StopSingleField, { name: "custom.stopSingle", label: LABELS["custom.stopSingle"], hint: tt("custom.stopSingle.hint"), value: readPath(effective, "custom.stopSingle"), tt }),
						h(SynonymsField, { name: "custom.synonyms", label: LABELS["custom.synonyms"], hint: tt("custom.synonyms.hint"), value: readPath(effective, "custom.synonyms"), tt }),
						h(SynonymsField, { name: "custom.aliases", label: LABELS["custom.aliases"], hint: tt("custom.aliases.hint"), value: readPath(effective, "custom.aliases"), tt }),
						h(StopSingleField, { name: "audience.whitelist", label: LABELS["audience.whitelist"], hint: tt("audience.whitelist.hint"), placeholder: tt("idList.placeholder"), value: readPath(effective, "audience.whitelist"), tt }),
						h(StopSingleField, { name: "audience.blacklist", label: LABELS["audience.blacklist"], hint: tt("audience.blacklist.hint"), placeholder: tt("idList.placeholder"), value: readPath(effective, "audience.blacklist"), tt })
					),

					/* 进阶档 */
					h(SectionCard, { title: tt("section.advanced"), open: openSections.advanced, onToggle: () => toggleSection("advanced"), tt },
						h("div", { style: S.noticeWarn }, tt("advanced.warn")),
						ADVANCED_NUMBERS.map((g) => renderNumberGroup(g.group, g.paths))
					)
				)
			)
		);
	}

	function clock(ms) {
		if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
		const date = new Date(ms);
		const pad = (n) => String(n).padStart(2, "0");
		return pad(date.getHours()) + ":" + pad(date.getMinutes()) + ":" + pad(date.getSeconds());
	}

	/* ------------------------------------------------------------------ */
	/* 挂载                                                                */
	/* ------------------------------------------------------------------ */
	function apply(ctx) {
		ctx.effect(() => {
			try { return ctx.locale.register(NS, { zh, en }); } catch { return () => {}; }
		}, NS + ": dictionaries");

		let translate = (key) => key;
		try { translate = ctx.locale.bind(NS); } catch { /* locale 不可用时按原文渲染 */ }
		const tt = (key) => { try { return translate(key); } catch { return key; } };

		const disposers = [];
		try {
			disposers.push(ctx.slots.inject("plugins.bundle.config", () => ctx.slots.register({
				name: "plugins.bundle.config",
				key: NS,
				locale: NS,
				inject: () => ({ tt, localeSubscribe: ctx.locale.subscribe.bind(ctx.locale) }),
			}, PanelPage)));
		} catch (error) {
			console.warn("[" + NS + "] config card registration failed:", error);
		}
		ctx.effect(() => () => { for (const d of disposers.splice(0)) try { d(); } catch { /* 宿主可能已拆除 */ } }, NS + ": ui mounts");
	}

	const inject = ["slots", "locale"];

	function clientFactory(loaderRequire) {
		provideClientReact(loaderRequire("react"));
		return {
			inject,
			apply,
			/** Node 侧测试面：宿主只读 inject/apply。 */
			panel: Object.freeze({
				dictionaries: Object.freeze({ zh, en }),
				paths: Object.freeze({ NS, STATE_PATH, SETTINGS_PATH }),
				components: Object.freeze({ PanelPage, SectionCard, StatusRow, BoolField, NumberField, StopSingleField, SynonymsField }),
			}),
		};
	}

	const REGISTRATION = { id: NS, factory: clientFactory };
	if (typeof window !== "undefined") {
		const loader = window.__ModuleLoader__;
		if (loader !== undefined) loader.load(REGISTRATION);
	}
	if (typeof module !== "undefined" && module !== null && module.exports !== undefined) {
		module.exports = REGISTRATION;
	}

	return REGISTRATION;
})();
