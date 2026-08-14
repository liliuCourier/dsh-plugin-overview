/**
 * dsh-plugin-overview — browser 半边（手写 bundle，无需构建）。
 *
 * 在 设置 → 插件 区并列注册第二个标签页「插件全景」：
 *   - 顶层按来源折叠组（bundle / personal / other，默认收起，点开才显示内部长列表，
 *     参考 dsh-plugin-manager 的折叠组）
 *   - 组内每行：名称 + 功能描述 + 版本 + 挂载状态 + 启用/停用开关（参考管理器的开关）
 *
 * host↔browser 通信：走与官方 api-gateway 相同的原始 RPC 通道
 * （connection.rpc.call("/api", "pluginOverview/<method>", { args })），host 端
 * OverviewService 的 @Remote 方法由网关按 SRC 模式从活服务直接寻址，无需客户端
 * typert descriptors / $mount。（同 dsh-note-sidebar 方案）
 */
window.__ModuleLoader__.load({
	id: "dsh-plugin-overview",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");

		// ── 文案 ────────────────────────────────────────────────────────────────
		const NS = "pluginOverview";
		const zh = {
			tab: "插件全景",
			loading: "正在读取插件全景…",
			error: "暂时无法读取插件全景。",
			retry: "重试",
			refresh: "刷新",
			search: "搜索插件名称或描述",
			empty: "暂无插件。",
			emptySearch: "没有匹配的插件。",
			profile: "当前配置",
			sectionBundle: "bundle",
			sectionBundleDesc: "自带 · 随 DSH 安装",
			sectionUser: "personal",
			sectionUserDesc: "自装 · 你后来安装的",
			sectionOther: "other",
			sectionOtherDesc: "运行时 / 未归类",
			enabled: "已启用",
			disabled: "已停用",
			version: "版本",
			phasePending: "等待依赖",
			phaseLoading: "加载中",
			phaseActive: "已挂载",
			phaseFailed: "挂载失败",
			phaseUnloading: "卸载中",
			phaseUnobserved: "未挂载",
			noDescription: "（无描述）",
			toggleOn: "启用",
			toggleOff: "停用",
			togglePending: "切换中…",
			toggleChanged: "已切换",
			toggleRestartRequired: "已保存，需重启当前 profile 生效",
			toggleFailed: "切换失败",
			toggleSkipped: "受保护，未操作",
			protectedTitle: "受保护：",
			errorTitle: "挂载错误："
		};
		const en = {
			tab: "Plugin Overview",
			loading: "Reading plugin overview…",
			error: "Plugin overview is temporarily unavailable.",
			retry: "Retry",
			refresh: "Refresh",
			search: "Search plugins by name or description",
			empty: "No plugins are available.",
			emptySearch: "No matching plugins.",
			profile: "Profile",
			sectionBundle: "bundle",
			sectionBundleDesc: "Built-in · shipped with DSH",
			sectionUser: "personal",
			sectionUserDesc: "User-installed",
			sectionOther: "other",
			sectionOtherDesc: "Runtime / unclassified",
			enabled: "Enabled",
			disabled: "Disabled",
			version: "Version",
			phasePending: "Waiting for dependencies",
			phaseLoading: "Loading",
			phaseActive: "Mounted",
			phaseFailed: "Mount failed",
			phaseUnloading: "Unloading",
			phaseUnobserved: "Not mounted",
			noDescription: "(no description)",
			toggleOn: "Enable",
			toggleOff: "Disable",
			togglePending: "Switching…",
			toggleChanged: "Changed",
			toggleRestartRequired: "Saved; restart the profile to apply",
			toggleFailed: "Switch failed",
			toggleSkipped: "Protected; not changed",
			protectedTitle: "Protected: ",
			errorTitle: "Mount error: "
		};

		// ── 小工具 ──────────────────────────────────────────────────────────────
		/** 兼容两种响应形状：{ok,value|error} 或 {result:{ok,value|error}}。 */
		function foldResult(response) {
			const r = response && response.result !== void 0 ? response.result : response;
			return r && r.ok === true && r.value !== void 0
				? { ok: true, value: r.value }
				: { ok: false, error: r && r.error ? r.error : { message: String(r) } };
		}
		/** 与 api-gateway 客户端内部相同的原始 RPC 通道；wireArgs 直接作为 args 字段。 */
		async function overviewRpc(connection, method, wireArgs) {
			try {
				const res = await connection.rpc.call(
					"/api",
					`pluginOverview/${method}`,
					{ args: wireArgs === void 0 ? {} : wireArgs }
				);
				return foldResult(res);
			} catch (e) {
				return { ok: false, error: { message: String(e && e.message ? e.message : e) } };
			}
		}
		/** 短名：@scope/name → name；name/sub → name。 */
		function shortName(moduleName) {
			if (typeof moduleName !== "string" || moduleName === "") return "";
			const parts = moduleName.split("/");
			return moduleName.startsWith("@") && parts.length >= 2 ? parts[1] : parts[0];
		}
		/** 状态文案。 */
		function phaseLabel(phase, t) {
			if (phase === null) return t("phaseUnobserved");
			return t("phase" + phase.charAt(0).toUpperCase() + phase.slice(1));
		}

		// ── 样式（内联 + dsw 主题变量）──────────────────────────────────────────
		const s = {
			section: { width: "100%", maxWidth: 760, color: "var(--dsw-alias-label-primary)", display: "flex", flexDirection: "column", gap: 12 },
			status: { margin: 0, color: "var(--dsw-alias-label-tertiary)", fontSize: 13, lineHeight: "20px" },
			failure: { margin: 0, color: "var(--dsw-alias-state-error-primary)", fontSize: 13, lineHeight: "20px", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" },
			failureButton: { border: "1px solid var(--dsw-alias-border-l2)", color: "var(--dsw-alias-label-primary)", font: "inherit", cursor: "pointer", background: "none", borderRadius: 6, padding: "4px 10px" },
			toolbar: { display: "flex", alignItems: "center", gap: 10 },
			search: { flex: 1, position: "relative", display: "flex", alignItems: "center" },
			searchInput: { boxSizing: "border-box", width: "100%", height: 36, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-1)", color: "var(--dsw-alias-label-primary)", font: "inherit", borderRadius: 8, outline: "none", padding: "0 12px", fontSize: 13 },
			iconButton: { border: "1px solid var(--dsw-alias-border-l2)", background: "none", color: "var(--dsw-alias-label-secondary)", font: "inherit", fontSize: 13, cursor: "pointer", borderRadius: 8, height: 36, padding: "0 12px", whiteSpace: "nowrap" },
			meta: { fontSize: 12, color: "var(--dsw-alias-label-tertiary)", fontVariantNumeric: "tabular-nums", lineHeight: "18px", padding: "0 2px" },
			group: { border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-bg-layer-3)", borderRadius: 10, overflow: "hidden" },
			groupHeader: { display: "flex", alignItems: "center", gap: 10, width: "100%", border: "none", background: "none", color: "inherit", font: "inherit", textAlign: "left", cursor: "pointer", padding: "12px 14px" },
			groupTitle: { fontWeight: 600, fontSize: 13, lineHeight: "20px", whiteSpace: "nowrap" },
			groupDesc: { color: "var(--dsw-alias-label-tertiary)", fontSize: 12, lineHeight: "18px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1, minWidth: 0 },
			groupCount: { color: "var(--dsw-alias-label-tertiary)", fontVariantNumeric: "tabular-nums", fontSize: 12, lineHeight: "18px", whiteSpace: "nowrap" },
			chevron: { color: "var(--dsw-alias-label-tertiary)", fontSize: 10, transition: "transform .15s ease", flexShrink: 0 },
			groupBody: { borderTop: "1px solid var(--dsw-alias-border-l2)", padding: "6px 10px 10px", display: "flex", flexDirection: "column", gap: 6 },
			row: { display: "flex", alignItems: "flex-start", gap: 10, padding: "8px 4px", minWidth: 0, borderBottom: "1px solid var(--dsw-alias-border-l2)" },
			rowLast: { borderBottom: "none" },
			rowMain: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 },
			rowTitleRow: { display: "flex", alignItems: "center", gap: 8, minWidth: 0 },
			rowName: { margin: 0, fontSize: 13, fontWeight: 600, lineHeight: "20px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
			rowDesc: { margin: 0, fontSize: 12, lineHeight: "18px", color: "var(--dsw-alias-label-secondary)", overflowWrap: "anywhere" },
			rowFeedback: { margin: 0, fontSize: 11, lineHeight: "16px", overflowWrap: "anywhere" },
			rowTrailing: { display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4, flexShrink: 0, minWidth: 84 },
			version: { fontSize: 11, color: "var(--dsw-alias-label-tertiary)", fontVariantNumeric: "tabular-nums", lineHeight: "16px" },
			phase: { fontSize: 11, lineHeight: "16px", display: "flex", alignItems: "center", gap: 5, whiteSpace: "nowrap" },
			phaseDot: { width: 6, height: 6, borderRadius: "50%", display: "inline-block", flexShrink: 0 },
			switchTrack: { boxSizing: "border-box", width: 34, height: 20, borderRadius: 10, border: "1px solid var(--dsw-alias-border-l2)", background: "var(--dsw-alias-interactive-bg-hover-solid, rgba(128,128,128,.25))", position: "relative", cursor: "pointer", padding: 0, transition: "background .15s ease, border-color .15s ease", flexShrink: 0 },
			switchTrackOn: { background: "var(--dsw-specific-strong-accent, #4d6bfe)", borderColor: "var(--dsw-specific-strong-accent, #4d6bfe)" },
			switchTrackDisabled: { opacity: 0.45, cursor: "not-allowed" },
			switchKnob: { position: "absolute", top: 2, left: 2, width: 14, height: 14, borderRadius: "50%", background: "#fff", transition: "transform .15s ease" },
			switchKnobOn: { transform: "translateX(14px)" }
		};
		const phaseColor = {
			active: "var(--dsw-alias-state-success-primary, #2a9d5f)",
			failed: "var(--dsw-alias-state-error-primary, #d33)",
			loading: "var(--dsw-specific-strong-accent, #4d6bfe)",
			pending: "var(--dsw-alias-label-tertiary)",
			unloading: "var(--dsw-alias-label-tertiary)",
			unobserved: "var(--dsw-alias-label-caption, #999)"
		};

		// ── 开关 ────────────────────────────────────────────────────────────────
		function Toggle({ checked, disabled, pending, onToggle, title }) {
			return react.createElement(
				"button",
				{
					type: "button",
					role: "switch",
					"aria-checked": checked,
					"aria-label": title,
					title,
					disabled: disabled || pending,
					onClick: (e) => {
						e.stopPropagation();
						if (!disabled && !pending) onToggle(!checked);
					},
					style: { ...s.switchTrack, ...(checked ? s.switchTrackOn : {}), ...(disabled || pending ? s.switchTrackDisabled : {}) }
				},
				react.createElement("span", { style: { ...s.switchKnob, ...(checked ? s.switchKnobOn : {}) } })
			);
		}

		// ── 行 ──────────────────────────────────────────────────────────────────
		function EntryRow({ entry, t, setEnabledCall, onDone, last }) {
			const t2 = typeof t === "function" ? t : (k) => zh[k] ?? k;
			const [enabled, setEnabled] = react.useState(entry.enabled);
			const [pending, setPending] = react.useState(false);
			const [feedback, setFeedback] = react.useState(null);
			const [feedbackKind, setFeedbackKind] = react.useState("info");
			react.useEffect(() => {
				setEnabled(entry.enabled);
			}, [entry.enabled]);
			const toggle = async (next) => {
				if (pending || entry.protected) return;
				setPending(true);
				setFeedback(null);
				const previous = enabled;
				setEnabled(next); // 乐观更新
				try {
					const res = await setEnabledCall(entry.entryId, next);
					if (!res.ok) throw new Error(res.error && res.error.message ? res.error.message : "setEnabled failed");
					const result = res.value || {};
					if (result.status === "changed" || result.status === "unchanged") {
						setFeedbackKind("ok");
						setFeedback(t2(result.status === "changed" ? "toggleChanged" : "enabled"));
						if (typeof onDone === "function") onDone();
					} else if (result.status === "restart-required") {
						setEnabled(previous);
						setFeedbackKind("warn");
						setFeedback(`${t2("toggleRestartRequired")}：${result.message || ""}`);
						if (typeof onDone === "function") onDone();
					} else {
						setEnabled(previous);
						setFeedbackKind("error");
						setFeedback(`${t2(result.status === "skipped" ? "toggleSkipped" : "toggleFailed")}：${result.message || result.status || ""}`);
					}
				} catch (e) {
					setEnabled(previous);
					setFeedbackKind("error");
					setFeedback(`${t2("toggleFailed")}：${String(e && e.message ? e.message : e)}`);
				} finally {
					setPending(false);
				}
			};
			const phase = entry.fiberPhase ?? "unobserved";
			const phaseText = phaseLabel(phase, t2);
			const feedbackColor = feedbackKind === "error"
				? "var(--dsw-alias-state-error-primary, #d33)"
				: feedbackKind === "warn"
					? "var(--dsw-alias-label-tertiary)"
					: "var(--dsw-specific-strong-accent, #4d6bfe)";
			return react.createElement(
				"div",
				{ style: { ...s.row, ...(last ? s.rowLast : {}) }, "data-plugin-entry": entry.entryId, "data-origin": entry.origin },
				react.createElement(
					"div",
					{ style: s.rowMain },
					react.createElement(
						"div",
						{ style: s.rowTitleRow },
						react.createElement("p", { style: s.rowName, title: entry.moduleName }, shortName(entry.moduleName))
					),
					react.createElement("p", { style: s.rowDesc, title: entry.moduleName }, entry.description || t2("noDescription")),
					entry.error
						? react.createElement("p", { style: { ...s.rowFeedback, color: "var(--dsw-alias-state-error-primary, #d33)" } }, `${t2("errorTitle")}${entry.error}`)
						: null,
					feedback
						? react.createElement("p", { style: { ...s.rowFeedback, color: feedbackColor } }, feedback)
						: null,
					entry.protected && entry.protectionReason
						? react.createElement("p", { style: { ...s.rowFeedback, color: "var(--dsw-alias-label-tertiary)" } }, `${t2("protectedTitle")}${entry.protectionReason}`)
						: null
				),
				react.createElement(
					"div",
					{ style: s.rowTrailing },
					react.createElement("span", { style: s.version }, entry.version ? `v${entry.version}` : "—"),
					react.createElement(
						"span",
						{ style: s.phase, "data-phase": phase },
						react.createElement("span", { style: { ...s.phaseDot, background: phaseColor[phase] || phaseColor.unobserved } }),
						phaseText
					),
					react.createElement(Toggle, {
						checked: enabled,
						disabled: entry.protected,
						pending,
						title: entry.protected && entry.protectionReason
							? `${t2("protectedTitle")}${entry.protectionReason}`
							: `${enabled ? t2("toggleOff") : t2("toggleOn")} ${shortName(entry.moduleName)}`,
						onToggle: toggle
					})
				)
			);
		}

		// ── 插件全景标签页 ──────────────────────────────────────────────────────
		function OverviewTab({ list, setEnabled: setEnabledCall, t: tProp }) {
			const t = typeof tProp === "function" ? tProp : (key) => zh[key] ?? key;
			const [request, setRequest] = react.useState(0);
			const [query, setQuery] = react.useState("");
			const [state, setState] = react.useState({ status: "loading" });
			const [expanded, setExpanded] = react.useState({ bundle: false, user: false, other: false });
			react.useEffect(() => {
				let current = true;
				Promise.resolve().then(() => list()).then((snapshot) => {
					if (current) setState({ status: "ready", snapshot });
				}, (error) => {
					const message = error && error.message ? error.message : String(error);
					console.error("[dsh-plugin-overview] list failed:", error);
					if (current) setState({ status: "error", message });
				});
				return () => {
					current = false;
				};
			}, [list, request]);
			const normalizedQuery = query.trim().toLocaleLowerCase();
			const searching = normalizedQuery !== "";
			const groups = react.useMemo(() => {
				const result = { bundle: [], user: [], other: [] };
				if (state.status !== "ready") return result;
				for (const entry of state.snapshot.entries) {
					const haystack = `${entry.moduleName} ${entry.description ?? ""} ${entry.version ?? ""}`.toLocaleLowerCase();
					if (searching && !haystack.includes(normalizedQuery)) continue;
					const bucket = result[entry.origin] !== void 0 ? result[entry.origin] : result.other;
					bucket.push(entry);
				}
				return result;
			}, [state, normalizedQuery, searching]);
			const total = state.status === "ready" ? groups.bundle.length + groups.user.length + groups.other.length : 0;
			const retry = () => {
				setState({ status: "loading" });
				setRequest((value) => value + 1);
			};
			const refresh = () => setRequest((value) => value + 1);
			const toggleGroup = (origin) => setExpanded((prev) => ({ ...prev, [origin]: !prev[origin] }));
			const groupMeta = {
				bundle: { title: t("sectionBundle"), desc: t("sectionBundleDesc") },
				user: { title: t("sectionUser"), desc: t("sectionUserDesc") },
				other: { title: t("sectionOther"), desc: t("sectionOtherDesc") }
			};
			const renderGroup = (origin) => {
				const rows = groups[origin];
				if (rows.length === 0) return null;
				const enabledCount = rows.filter((entry) => entry.enabled).length;
				const open = expanded[origin] || searching;
				return react.createElement(
					"div",
					{ key: origin, style: s.group, "data-origin-group": origin },
					react.createElement(
						"button",
						{ type: "button", style: s.groupHeader, "aria-expanded": open, onClick: () => toggleGroup(origin) },
						react.createElement("span", { style: { ...s.chevron, ...(open ? { transform: "rotate(90deg)" } : {}) } }, "▶"),
						react.createElement("span", { style: s.groupTitle }, groupMeta[origin].title),
						react.createElement("span", { style: s.groupDesc }, groupMeta[origin].desc),
						react.createElement("span", { style: s.groupCount, "data-count": rows.length }, `${enabledCount}/${rows.length}`)
					),
					open
						? react.createElement(
								"div",
								{ style: s.groupBody },
								rows.map((entry, index) =>
									react.createElement(EntryRow, {
										key: entry.entryId ?? entry.moduleName,
										entry,
										t,
										setEnabledCall,
										onDone: refresh,
										last: index === rows.length - 1
									})
								)
							)
						: null
				);
			};
			return react.createElement(
				"div",
				{ style: s.section, "aria-busy": state.status === "loading" },
				state.status === "loading"
					? react.createElement("p", { style: s.status }, t("loading"))
					: null,
				state.status === "error"
					? react.createElement(
							"div",
							{ style: s.failure },
							react.createElement("p", { role: "alert", style: s.failure }, t("error")),
							state.message
								? react.createElement("p", { style: { ...s.status, color: "var(--dsw-alias-label-secondary)", overflowWrap: "anywhere", whiteSpace: "pre-wrap" } }, state.message)
								: null,
							react.createElement("button", { type: "button", style: s.failureButton, onClick: retry }, t("retry"))
						)
					: null,
				state.status === "ready"
					? react.createElement(
							react.Fragment,
							null,
							react.createElement(
								"div",
								{ style: s.toolbar },
								react.createElement(
									"label",
									{ style: s.search },
									react.createElement("input", {
										type: "search",
										style: s.searchInput,
										value: query,
										placeholder: t("search"),
										"aria-label": t("search"),
										onChange: (e) => setQuery(e.currentTarget.value)
									})
								),
								react.createElement("button", { type: "button", style: s.iconButton, onClick: refresh }, t("refresh"))
							),
							state.snapshot.profile
								? react.createElement("p", { style: s.meta }, `${t("profile")}: ${state.snapshot.profile.dir}`)
								: null,
							state.snapshot.entries.length === 0
								? react.createElement("p", { style: s.status }, t("empty"))
								: total === 0
									? react.createElement("p", { style: s.status }, t("emptySearch"))
									: react.createElement(
											react.Fragment,
											null,
											renderGroup("bundle"),
											renderGroup("user"),
											renderGroup("other")
										)
						)
					: null
			);
		}

		// ── 客户端插件体 ────────────────────────────────────────────────────────
		const inject = ["slots", "connection", "locale"];

		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-plugin-overview: dictionaries");
			const t = ctx.locale.bind(NS);
			const connection = ctx.get("connection");
			const list = async () => {
				const result = await overviewRpc(connection, "list");
				if (!result.ok) throw new Error(result.error && result.error.message ? result.error.message : "pluginOverview.list failed");
				return result.value;
			};
			const setEnabled = async (entryId, enabled) => {
				const result = await overviewRpc(connection, "setEnabled", { entryId, enabled });
				return result;
			};
			ctx.slots.inject("settings.plugins.tab", () =>
				ctx.slots.register({
					name: "settings.plugins.tab",
					id: "overview",
					order: 20,
					label: () => t("tab"),
					locale: NS,
					inject: () => ({ list, setEnabled })
				}, OverviewTab)
			);
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
