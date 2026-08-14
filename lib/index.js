/**
 * dsh-plugin-overview — host 半边。
 *
 * 提供 `ctx.pluginOverview` TypertRemoteService（namespace `pluginOverview`），
 * 浏览器半边通过 `/api` Remote 通道调用：
 *   - `pluginOverview/list`：插件全景（来源/描述/版本/状态/保护信息）
 *   - `pluginOverview/setEnabled`：持久化 + 热切换单个插件启停（参考 dsh-plugin-manager）
 *
 * 每次调用实时读取（不缓存）：来源判定基于配置文件层（bundle patch 行 vs profile
 * patch 行），运行状态基于 ctx.loader.entries()——与官方 plugin-inventory 同一口径。
 *
 * 启停持久化：向 profile 的 cordis.patch.yml 写入/更新带 OWNER_MARKER 标记的
 * `- id: <configId>` / `name:` / `disabled:` 行（纯文本操作，零依赖；只动自己标记的行），
 * 再由 loader 的文件热重载应用；waitFor 轮询等待条目状态落定，超时返回 restart-required。
 *
 * Remote 方法用纯 JS 复刻 TS 装饰器（Remote(name) 的 context.addInitializer 立即执行），
 * 标记表按 prototype 键控且幂等，HMR 重复挂载安全。（同 dsh-note-sidebar 方案）
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { classifySources, projectEntry, applyPatchToggle, PATCH_FILENAME, OWNER_MARKER } from "./core.js";

export const name = "dsh-plugin-overview";
export const inject = [];

/** 本插件自身模块根（保护：不能停掉自己）。 */
const SELF_MODULE = "dsh-plugin-overview";
/** 保护列表：停掉会破坏 profile 热重载 / Web 管理面 / 传输层的基础行（参考 dsh-plugin-manager）。 */
const DEFAULT_PROTECTED_IDS = new Set([
	"api-gateway",
	"api-remotes",
	"connection",
	"client-hmr",
	"client-locale",
	"client-modules",
	"client-runtime",
	"cordis-host-runner",
	"hmr",
	"include",
	"locale",
	"modules",
	"runtime",
	"timer",
	"ui-settings",
	"ui-settings-general",
	"ui-settings-plugins",
	"webserver"
]);
/** 其它同类管理工具的模块也保护，避免互相误停。 */
const CO_PROTECTED_MODULES = new Set(["dsh-plugin-manager"]);

/** 复刻 @Remote(name) 装饰器：在实例上立即执行其 addInitializer。 */
function remoteMethod(instance, method, exportName) {
	const context = {
		kind: "method",
		name: method,
		private: false,
		static: false,
		addInitializer: (fn) => fn.call(instance)
	};
	(exportName === void 0 ? Remote(method) : Remote(exportName))(void 0, context);
}

/** file: URL 或普通路径 → 文件系统路径。 */
function toPath(value) {
	if (typeof value !== "string" || value === "") return null;
	if (value.startsWith("file:") || value.includes("://")) {
		try {
			return fileURLToPath(value);
		} catch {
			return null;
		}
	}
	return value;
}

/** 从模块说明符取根包名（@scope/name 或 name）。 */
function rootOf(moduleName) {
	if (typeof moduleName !== "string" || moduleName === "") return "";
	if (moduleName.startsWith("@")) {
		const parts = moduleName.split("/");
		return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : moduleName;
	}
	return moduleName.split("/")[0];
}

/**
 * 定位当前 profile 目录：
 *   1. ctx.loader.config.baseUrl（loader 的解析基准，即 profile 目录）
 *   2. 第一个 Entry 的 entry.parent.tree.ctx.baseUrl（管理器同款兜底）
 *   3. 启发式：$DSH_HOME/profiles/web（常见默认）
 * 返回 null 表示无法定位。
 */
function profileDirOf(ctx) {
	const loader = ctx.get("loader");
	if (loader !== void 0) {
		const baseUrl = loader?.config?.baseUrl;
		const fromConfig = toPath(baseUrl);
		if (fromConfig !== null) return fromConfig;
		try {
			for (const entry of loader.entries()) {
				const base = entry?.parent?.tree?.ctx?.baseUrl;
				const fromEntry = toPath(base);
				if (fromEntry !== null) return fromEntry;
			}
		} catch {
			// fall through to heuristic
		}
	}
	const home = process.env.DSH_HOME ?? join(homedir(), ".dsh");
	for (const candidate of ["web"]) {
		const dir = join(home, "profiles", candidate);
		if (existsSync(join(dir, "package.json"))) return dir;
	}
	return null;
}

/**
 * `ctx.pluginOverview` 服务。Remote namespace 名与 Cordis key 都是 `pluginOverview`。
 * 方法签名必须是「普通标识符参数」（gateway 的 SRC 模式按源码参数名做 wire 字段）。
 */
class OverviewService extends TypertRemoteService {
	constructor(ctx) {
		super(ctx, "pluginOverview");
		this.profileDir = null;
		this.settleTimeoutMs = 8000;
		this.mutationTail = Promise.resolve();
		this.location = null;
		for (const method of ["list", "setEnabled"]) remoteMethod(this, method);
		this.refreshLocation();
	}

	/** 启动/loader 热重载后重新定位 profile 目录（失败不抛，list 时再报）。 */
	refreshLocation() {
		const dir = profileDirOf(this.ctx);
		this.profileDir = dir;
		this.location = dir === null ? null : { directory: dir, filename: join(dir, PATCH_FILENAME), profileName: dir.split(/[\\/]/).pop() };
	}

	/** 保护判定：返回 reason 字符串表示受保护，null 表示可切换。 */
	protectionOf(entry) {
		const moduleName = typeof entry?.options?.name === "string" ? entry.options.name : "";
		const root = rootOf(moduleName);
		if (root === SELF_MODULE) return "插件全景不能停用自身";
		if (CO_PROTECTED_MODULES.has(root)) return "该条目的生命周期由其它管理工具负责";
		if (DEFAULT_PROTECTED_IDS.has(entry?.options?.id)) return "该条目是 profile 热重载 / Web 管理面 / 传输层必需的基础设施";
		if (this.isSelfAncestor(entry)) return "该条目承载插件全景的生命周期";
		return null;
	}

	/** 当前条目是否是我们插件（或其行）的 Loader 祖先。 */
	isSelfAncestor(candidate) {
		const self = [...this.ctx.loader.entries()].find((entry) => rootOf(entry?.options?.name) === SELF_MODULE);
		if (self === void 0) return false;
		let ancestor = self.parent?.ctx?.fiber?.entry;
		while (ancestor !== void 0) {
			if (ancestor === candidate) return true;
			ancestor = ancestor.parent?.ctx?.fiber?.entry;
		}
		return false;
	}

	/** 全量全景：{ profile, entries }。 */
	list() {
		const loader = this.ctx.get("loader");
		if (this.profileDir === null) this.refreshLocation();
		const profileDir = this.profileDir;
		if (profileDir === null) {
			return {
				profile: null,
				entries: [],
				error: "无法定位当前 profile 目录（loader.config.baseUrl 缺失且 $DSH_HOME/profiles/web 不存在）"
			};
		}
		const sources = classifySources(profileDir);
		const entries = [];
		if (loader !== void 0) {
			for (const entry of loader.entries()) {
				if (entry?.options?.group) continue;
				entries.push(projectEntry(entry, profileDir, sources, (e) => this.protectionOf(e)));
			}
		}
		return {
			profile: {
				dir: profileDir,
				name: sources.name ?? null,
				bundles: sources.bundles.map((b) => ({ name: b.name, origin: b.origin, rowCount: b.rows.length })),
				shippedBundles: sources.shippedBundles,
				userBundles: sources.userBundles
			},
			entries
		};
	}

	/**
	 * 持久化 + 热切换单个条目启停。input: { entryId, enabled }。
	 * @returns { entryId, enabled, status, message } status ∈ changed|unchanged|skipped|failed|restart-required
	 */
	async setEnabled(entryId, enabled) {
		return await this.serialize(async () => {
			if (this.profileDir === null) this.refreshLocation();
			const loader = this.ctx.get("loader");
			if (loader === void 0 || this.profileDir === null) return { entryId, enabled, status: "failed", message: "无法定位 profile 目录" };
			const entry = loader.resolve(entryId);
			if (entry === void 0) return { entryId, enabled, status: "failed", message: `条目 ${JSON.stringify(entryId)} 不存在` };
			const projected = projectEntry(entry, this.profileDir, classifySources(this.profileDir), (e) => this.protectionOf(e));
			if (projected.protected) return { entryId, enabled, status: "skipped", message: projected.protectionReason };
			if (projected.enabled === enabled) return { entryId, enabled, status: "unchanged", message: null };
			if (this.hasAmbiguousConfigId(projected)) return { entryId, enabled, status: "failed", message: `配置 id ${JSON.stringify(projected.configId)} 在当前 Loader 树中不唯一，拒绝操作` };
			// 1) 持久化到 profile patch（带 OWNER_MARKER，只动自己的行）
			try {
				this.writeDesiredState(projected.configId, projected.moduleName, enabled);
			} catch (error) {
				return { entryId, enabled, status: "failed", message: `写入 ${PATCH_FILENAME} 失败：${error instanceof Error ? error.message : String(error)}` };
			}
			// 2) 等待 loader 热应用（文件 watcher → 重载 → 条目状态落定）
			try {
				await this.waitFor(entryId, enabled);
				return { entryId, enabled, status: "changed", message: null };
			} catch (error) {
				return {
					entryId,
					enabled,
					status: "restart-required",
					message: `目标状态已保存但未在运行时落定，重启 ${this.location.profileName} profile 后生效。${error instanceof Error ? error.message : String(error)}`
				};
			}
		});
	}

	/** 写/更新我们拥有的 patch 行（原子写：tmp + rename）。 */
	writeDesiredState(configId, moduleName, enabled) {
		const filename = this.location.filename;
		let text;
		try {
			text = readFileSync(filename, "utf8");
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
			text = "";
		}
		const next = applyPatchToggle(text, configId, moduleName, enabled);
		mkdirSync(this.location.directory, { recursive: true });
		const temporary = join(this.location.directory, `.${PATCH_FILENAME}.${process.pid}.${randomUUID()}.tmp`);
		writeFileSync(temporary, next.endsWith("\n") ? next : `${next}\n`, "utf8");
		renameSync(temporary, filename);
	}

	/** 轮询 loader.resolve(entryId) 直到目标启停状态落定（参考 dsh-plugin-manager）。 */
	async waitFor(entryId, enabled) {
		const deadline = Date.now() + this.settleTimeoutMs;
		while (Date.now() < deadline) {
			const entry = this.ctx.loader.resolve(entryId);
			if (entry !== void 0 && !entry.disabled === enabled && entry._initTask === void 0 && entry._disposing === 0) return;
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
		throw new Error(`等待 ${entryId} 变为 ${enabled ? "启用" : "停用"} 超时（${this.settleTimeoutMs}ms）`);
	}

	hasAmbiguousConfigId(projected) {
		let count = 0;
		for (const entry of this.ctx.loader.entries()) {
			if (entry.options.id === projected.configId) count++;
		}
		return count > 1;
	}

	/** 串行化启停变更，避免并发写 patch 竞态（参考 dsh-plugin-manager）。 */
	async serialize(operation) {
		const previous = this.mutationTail;
		let release;
		this.mutationTail = new Promise((resolve) => {
			release = resolve;
		});
		await previous;
		try {
			return await operation();
		} finally {
			release();
		}
	}
}

export function apply(ctx) {
	// Service 构造器已自动 reflect.provide("pluginOverview", this)，不要再手动 provide。
	new OverviewService(ctx);
}

export { OverviewService };
