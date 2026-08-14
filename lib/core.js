/**
 * dsh-plugin-overview — core (零依赖)。
 *
 * 纯函数逻辑：从 profile 配置文件判定每个插件的「来源」（自带/自装），并解析
 * 包元数据（版本、功能描述）。不 import 任何 @deepseek-ai 包，可被 node 直接
 * 离线测试（scripts/verify-host.mjs），host 半边（lib/index.js）复用同一套逻辑。
 *
 * 来源判定口径（与用户确认）：
 *   - 自带 (bundle)  = 行由「随 DSH 安装的 bundle 层」定义（dsh-base / dsh-web-app
 *                      等不在 profile dependencies 里的 shipped bundle 的
 *                      cordis.patch.yml insert 行）
 *   - 自装 (user)    = 行由「用户安装的 bundle 层」（profile dependencies 里的 bundle）
 *                      或 profile 自己的 cordis.patch.yml insert 定义
 *   - 其他 (other)   = 上面都匹配不到的行（运行时注入、include 等）
 *
 * Loader 的 Entry 没有来源/分层字段（cordis-plugin-loader 的 EntryOptions 只有
 * id/name/config/group/disabled/inject），所以必须回到配置文件层判定。
 */

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { createRequire } from "node:module";

/** 去引号：YAML 标量可能是 'xxx' / "xxx"。 */
function unquote(value) {
	if (typeof value !== "string") return value;
	if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1);
	if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
	return value;
}

/**
 * 极简解析 cordis patch YAML 的 `- insert:` 段，只取 { id, name } 行。
 * 目标文件（dsh-base / dsh-web-app / dsh-plugin-manager / profile 的
 * cordis.patch.yml）都是同一套机器生成格式：
 *
 *   - insert:
 *       - id: timer
 *         name: '@deepseek-ai/cordis-plugin-timer'
 *
 *       - id: hmr
 *         name: '@deepseek-ai/cordis-plugin-hmr'
 *         config:
 *           root: ['.']
 *
 * 顶层还可能混着 disable 操作（`- id: xxx` / `disabled: true`，缩进 0）。
 * config 块里的 `!!js` 表达式、多行标量等一律跳过；这些文件里 config 没有
 * `name:` 键，因此 `- id:` → 紧跟的 `name:` 配对是可靠的。
 *
 * @param {string} text - patch 文件内容。
 * @returns {Array<{id: string, name: string}>}
 */
export function parseInsertRows(text) {
	const rows = [];
	const lines = text.split(/\r?\n/);
	let inInsert = false;
	let insertIndent = -1;
	let pendingId = null;
	for (const raw of lines) {
		const line = raw.replace(/\s+$/, "");
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) continue;
		const indent = line.length - line.trimStart().length;
		if (!inInsert) {
			if (trimmed === "- insert:") {
				inInsert = true;
				insertIndent = indent;
			}
			continue;
		}
		// 在 insert 段内：出现缩进 <= insert 缩进的新顶层项（其它 patch 操作），段结束
		if (trimmed.startsWith("- ") && indent <= insertIndent && !trimmed.startsWith("- id:")) {
			inInsert = false;
			pendingId = null;
			continue;
		}
		if (trimmed.startsWith("- id:")) {
			pendingId = unquote(trimmed.slice("- id:".length).trim());
			continue;
		}
		if (pendingId !== null && trimmed.startsWith("name:") && indent > insertIndent) {
			rows.push({ id: pendingId, name: unquote(trimmed.slice("name:".length).trim()) });
			pendingId = null;
			continue;
		}
		// 其它行（config:、disabled:、多行标量续行等）：忽略
	}
	return rows;
}

/** 从模块说明符提取根包名：@scope/name[/sub] → @scope/name；name[/sub] → name。 */
export function rootOf(moduleName) {
	if (typeof moduleName !== "string" || moduleName === "") return "";
	if (moduleName.startsWith("@")) {
		const parts = moduleName.split("/");
		return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : moduleName;
	}
	return moduleName.split("/")[0];
}

/**
 * 以 profile 目录为锚解析模块名，读取其 package.json。
 * 返回 { pkgPath, version, description, bundlePatch }；解析失败返回全 null。
 * @param {string} profileDir - profile 目录（node_modules 的解析锚）。
 * @param {string} moduleName - 模块说明符（可带子路径）。
 */
export function readPkg(profileDir, moduleName) {
	const root = rootOf(moduleName);
	if (root === "") return { pkgPath: null, version: null, description: null, bundlePatch: null };
	try {
		const req = createRequire(join(profileDir, "package.json"));
		let pkgPath;
		try {
			pkgPath = req.resolve(`${root}/package.json`);
		} catch {
			// 没有 package.json 导出/子路径解析时，退化为 main 入口同目录
			pkgPath = join(dirname(req.resolve(root)), "package.json");
		}
		const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
		const bundlePatch = pkg?.dsh?.bundle?.patch;
		return {
			pkgPath,
			version: typeof pkg.version === "string" ? pkg.version : null,
			description: typeof pkg.description === "string" && pkg.description.trim() !== "" ? pkg.description.trim() : null,
			bundlePatch: typeof bundlePatch === "string" ? bundlePatch : null
		};
	} catch {
		return { pkgPath: null, version: null, description: null, bundlePatch: null };
	}
}

/** 读 profile 的 package.json：dependencies + dsh.profile.bundles。失败返回空结构。 */
export function readProfileManifest(profileDir) {
	try {
		const manifest = JSON.parse(readFileSync(join(profileDir, "package.json"), "utf8"));
		return {
			name: typeof manifest.name === "string" ? manifest.name : null,
			dependencies: Object.keys(manifest.dependencies ?? {}),
			bundles: Array.isArray(manifest.dsh?.profile?.bundles) ? manifest.dsh.profile.bundles : []
		};
	} catch {
		return { name: null, dependencies: [], bundles: [] };
	}
}

/** 读 bundle 层的 patch 文件（相对路径基于该包目录），返回 insert 行。 */
export function readBundleRows(profileDir, bundleName) {
	const pkg = readPkg(profileDir, bundleName);
	if (pkg.pkgPath === null || pkg.bundlePatch === null) return [];
	const patchPath = join(dirname(pkg.pkgPath), pkg.bundlePatch);
	if (!existsSync(patchPath)) return [];
	return parseInsertRows(readFileSync(patchPath, "utf8"));
}

/** 读 profile 自己的 cordis.patch.yml 的 insert 行（不存在则空）。 */
export function readProfilePatchRows(profileDir) {
	const patchPath = join(profileDir, "cordis.patch.yml");
	if (!existsSync(patchPath)) return [];
	return parseInsertRows(readFileSync(patchPath, "utf8"));
}

/**
 * 一次性构建来源集合。
 * @returns {{ shippedBundles: string[], userBundles: string[], builtinNames: Set<string>, userNames: Set<string>, bundles: Array<{name:string, origin:'bundle'|'user', rows:Array<{id:string,name:string}>}> }}
 */
export function classifySources(profileDir) {
	const manifest = readProfileManifest(profileDir);
	const dependencies = new Set(manifest.dependencies);
	const profileName = manifest.name;
	const bundles = manifest.bundles.map((bundleName) => ({
		name: bundleName,
		origin: dependencies.has(bundleName) ? "user" : "bundle",
		rows: readBundleRows(profileDir, bundleName)
	}));
	const builtinNames = new Set();
	const userNames = new Set();
	for (const bundle of bundles) {
		for (const row of bundle.rows) {
			if (bundle.origin === "bundle") builtinNames.add(row.name);
			else userNames.add(row.name);
		}
	}
	for (const row of readProfilePatchRows(profileDir)) {
		if (typeof row.name === "string" && row.name !== "") userNames.add(row.name);
	}
	return {
		name: profileName,
		shippedBundles: bundles.filter((b) => b.origin === "bundle").map((b) => b.name),
		userBundles: bundles.filter((b) => b.origin === "user").map((b) => b.name),
		builtinNames,
		userNames,
		bundles
	};
}

/** 单个运行条目 → 前端展示行（纯 JSON，只保留标量）。 */
export function projectEntry(entry, profileDir, sources, protectionOf) {
	const moduleName = typeof entry?.options?.name === "string" ? entry.options.name : "";
	let origin = "other";
	if (moduleName !== "" && sources.userNames.has(moduleName)) origin = "user";
	else if (moduleName !== "" && sources.builtinNames.has(moduleName)) origin = "bundle";
	const pkg = moduleName === "" ? { version: null, description: null } : readPkg(profileDir, moduleName);
	const protectionReason = typeof protectionOf === "function" ? protectionOf(entry) : null;
	return {
		entryId: entry?.id ?? null,
		configId: entry?.options?.id ?? null,
		moduleName,
		origin,
		description: pkg.description,
		version: pkg.version,
		enabled: entry?.disabled !== true,
		fiberPhase: entry?.fiber === void 0 ? null : FIBER_PHASE[entry.fiber.state] ?? null,
		error: entry?.fiber?.error === void 0 ? null : String(entry.fiber.error),
		protected: protectionReason !== null,
		protectionReason
	};
}

// ── 启用/停用持久化（profile 的 cordis.patch.yml 行管理，纯文本零依赖）────────

/** profile patch 文件名（与 dsh-app-boot 的 PROFILE_PATCH_FILENAME 一致）。 */
export const PATCH_FILENAME = "cordis.patch.yml";
/** 本插件写出的 patch 行标记注释；有该标记的行才由本插件管理（参考 dsh-plugin-manager）。 */
export const OWNER_MARKER = "Managed by dsh-plugin-overview. Remove this row to return control to higher-level configuration.";

/**
 * 在 profile patch 文本中定位「本插件拥有的行块」：
 * 块 = 紧邻的连续注释行（含 OWNER_MARKER）+ 顶层 `- id:` 行及其后续键行。
 * @returns {{ start: number, end: number, disabledLine: number }|null}
 *   start 为注释块首行下标，end 为块末行下标+1，disabledLine 为 disabled 键行下标（-1 无）。
 */
export function findOwnedPatchBlock(text, configId, moduleName) {
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const indent = line.length - line.trimStart().length;
		if (indent !== 0 || !line.trimStart().startsWith("- ")) continue;
		// 收集上方连续注释行
		let j = i - 1;
		const comments = [];
		while (j >= 0) {
			const t = lines[j].trim();
			if (t.startsWith("#")) {
				comments.unshift(lines[j]);
				j--;
			} else break;
		}
		if (!comments.some((c) => c.includes(OWNER_MARKER))) continue;
		// 解析本块：- id: / name: / disabled:
		let id = null;
		let name = null;
		let disabledLine = -1;
		let k = i;
		let end = i;
		while (k < lines.length) {
			const t2 = lines[k].trim();
			if (k > i) {
				const indent2 = lines[k].length - lines[k].trimStart().length;
				if (indent2 === 0 && t2.startsWith("- ")) break; // 下一个顶层 op
			}
			if (id === null && t2.startsWith("- id:")) id = unquote(t2.slice("- id:".length).trim());
			else if (name === null && t2.startsWith("name:")) name = unquote(t2.slice("name:".length).trim());
			else if (t2.startsWith("disabled:")) disabledLine = k;
			end = k + 1;
			k++;
		}
		if (id === configId && name === moduleName) return { start: comments.length > 0 ? j + 1 : i, end, disabledLine };
	}
	return null;
}

/**
 * 应用一次启停到 patch 文本：已有本插件拥有的行 → 更新 disabled；否则追加新行。
 * 纯函数（返回新文本），不碰文件；读取/落盘由 host 半边负责。
 */
export function applyPatchToggle(text, configId, moduleName, enabled) {
	const desired = enabled ? "false" : "true";
	const owned = findOwnedPatchBlock(text, configId, moduleName);
	if (owned !== null) {
		const lines = text.split(/\r?\n/);
		if (owned.disabledLine >= 0) {
			lines[owned.disabledLine] = lines[owned.disabledLine].replace(/disabled:\s*\S+/, `disabled: ${desired}`);
		} else {
			// 在块末（name 行之后、下一个顶层 op 之前）插入 disabled 行
			lines.splice(owned.end, 0, `  disabled: ${desired}`);
		}
		return lines.join("\n");
	}
	const block = `# ${OWNER_MARKER}\n- id: ${configId}\n  name: ${moduleName}\n  disabled: ${desired}\n`;
	const base = text.trimEnd();
	return base === "" ? block : `${base}\n\n${block}`;
}

/** Cordis Fiber state → 可展示 phase（与官方 plugin-inventory 同一映射）。 */
export const FIBER_STATE = {
	PENDING: 0,
	LOADING: 1,
	ACTIVE: 2,
	FAILED: 3,
	DISPOSED: 4,
	UNLOADING: 5
};
export const FIBER_PHASE = {
	[FIBER_STATE.PENDING]: "pending",
	[FIBER_STATE.LOADING]: "loading",
	[FIBER_STATE.ACTIVE]: "active",
	[FIBER_STATE.FAILED]: "failed",
	[FIBER_STATE.DISPOSED]: null,
	[FIBER_STATE.UNLOADING]: "unloading"
};
