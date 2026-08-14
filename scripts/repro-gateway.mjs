/**
 * dsh-plugin-overview — 忠实复现运行时的 SRC 网关发现 + setEnabled 端到端（诊断用）。
 *
 * 用法：node scripts/repro-gateway.mjs
 *
 * 复刻真实运行时的跨模块实例局面：
 *   - 运行时自己的 @deepseek-ai/cordis、dsh-typert-registry、dsh-api-gateway、
 *     dsh-typert-protocol（绝对 file:// URL 引用，绕过本插件 node_modules）
 *   - 我们的插件 lib/index.js（内部 import 我们 node_modules 里的 typert-protocol，
 *     node_modules 已是 junction → 与网关单实例）
 *
 * 第一部分：网关 SRC 发现 pluginOverview/list（junction 生效后应 OK）。
 * 第二部分：挂一个假 loader（baseUrl → scripts/fixture），端到端测 setEnabled：
 *   受保护跳过 / 已同状态不变 / 不存在的条目失败 / 真实写入 fixture 的
 *   cordis.patch.yml（带 OWNER_MARKER 的 disabled 行），绝不触碰真实 profile。
 */
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import assert from "node:assert";

const here = dirname(fileURLToPath(import.meta.url));
const runtimeNodeModules = "C:/Users/20112/Documents/Codex/2026-08-13/https-github-com-deepseek-ai-deepseek/outputs/deepseek-harness-app/runtime/node_modules";
const fixtureDir = join(here, "fixture");

// 用运行时自己的包（绝对 URL，确保与网关同实例）
const cordis = await import(pathToFileURL(join(runtimeNodeModules, "@deepseek-ai/cordis/lib/index.js")).href);
const typertRegistryMod = await import(pathToFileURL(join(runtimeNodeModules, "@deepseek-ai/dsh-typert-registry/lib/index.js")).href);
const gatewayMod = await import(pathToFileURL(join(runtimeNodeModules, "@deepseek-ai/dsh-api-gateway/lib/index.js")).href);
await import(pathToFileURL(join(runtimeNodeModules, "@deepseek-ai/dsh-typert-protocol/lib/index.js")).href);

const { Context, Service } = cordis;

/** 假 loader：baseUrl 指向 fixture，条目带最小 Entry 形状。 */
class FakeLoaderService extends Service {
	constructor(ctx) {
		super(ctx, "loader");
		this.config = { baseUrl: pathToFileURL(fixtureDir + "/").href };
		this.entriesList = [
			{ id: "timer", options: { id: "timer", name: "@fake/cordis-plugin-timer" }, disabled: false, fiber: { state: 2 } },
			{ id: "llm", options: { id: "llm", name: "@fake/dsh-llm" }, disabled: false, fiber: { state: 2 } },
			{ id: "user-plain", options: { id: "user-plain", name: "user-plain" }, disabled: false, fiber: { state: 2 } }
		];
	}
	entries() {
		return this.entriesList;
	}
	resolve(entryId) {
		return this.entriesList.find((entry) => entry.id === entryId);
	}
}

const ctx = new Context();
const registry = new typertRegistryMod.TypertRegistry(ctx);
void registry;
new FakeLoaderService(ctx);

// 我们的插件（junction 后与网关同实例）
const plugin = await import(pathToFileURL(join(here, "..", "lib", "index.js")).href);
plugin.apply(ctx);
const overviewService = ctx.get("pluginOverview");
const gateway = new gatewayMod.TypertGatewayService(ctx);
void gateway;

// ── 1) SRC 发现 + list ───────────────────────────────────────────────────────
{
	const result = await gateway.invoke({ namespace: "pluginOverview", method: "list", args: {} });
	assert.ok(result && typeof result.profile === "object", "list 返回 profile");
	assert.ok(Array.isArray(result.entries), "list 返回 entries");
	console.log("✅ pluginOverview/list OK → profile:", result.profile.dir);
	console.log("   entries:", result.entries.map((e) => `${e.entryId}(${e.origin})`).join(", "));
}

// ── 2) setEnabled 守卫路径（不写文件）────────────────────────────────────────
{
	const skipped = await overviewService.setEnabled("timer", false);
	assert.strictEqual(skipped.status, "skipped", "受保护条目 → skipped");
	console.log("✅ setEnabled(timer) →", skipped.status, "|", skipped.message);

	const unchanged = await overviewService.setEnabled("user-plain", true);
	assert.strictEqual(unchanged.status, "unchanged", "已同状态 → unchanged");
	console.log("✅ setEnabled(user-plain,true) →", unchanged.status);

	const missing = await overviewService.setEnabled("nope", false);
	assert.strictEqual(missing.status, "failed", "不存在条目 → failed");
	console.log("✅ setEnabled(nope) →", missing.status);
}

// ── 3) setEnabled 真实写入（fixture 的 cordis.patch.yml）─────────────────────
{
	overviewService.settleTimeoutMs = 300; // 假条目不会落定 → 走 restart-required，但持久化已发生
	const changed = await overviewService.setEnabled("user-plain", false);
	assert.strictEqual(changed.status, "restart-required", "假 loader 不会热应用 → restart-required");
	console.log("✅ setEnabled(user-plain,false) →", changed.status, "|", changed.message.slice(0, 60), "…");
	const patchText = readFileSync(join(fixtureDir, "cordis.patch.yml"), "utf8");
	assert.ok(patchText.includes("Managed by dsh-plugin-overview"), "patch 含 OWNER_MARKER");
	assert.ok(patchText.includes("- id: user-plain\n  name: user-plain\n  disabled: true"), "patch 含正确的 disabled 行");
	console.log("✅ fixture cordis.patch.yml 已写入带标记的 disabled 行：");
	for (const line of patchText.split(/\r?\n/).filter((l) => l.includes("Managed by") || l.includes("user-plain") || l.includes("disabled:"))) console.log("   ", line);
	// 还原：模拟 loader 热应用（把假条目 disabled 置位），再切回启用（更新同一行，不重复追加）
	overviewService.ctx.loader.entriesList[2].disabled = true;
	const back = await overviewService.setEnabled("user-plain", true);
	assert.strictEqual(back.status, "restart-required");
	const patchText2 = readFileSync(join(fixtureDir, "cordis.patch.yml"), "utf8");
	const afterMarker = patchText2.slice(patchText2.indexOf("Managed by dsh-plugin-overview"));
	assert.strictEqual((afterMarker.match(/disabled:/g) || []).length, 1, "更新同一行，不重复追加");
	assert.ok(afterMarker.includes("disabled: false"), "已更新为 disabled: false");
	console.log("✅ 再次切换 → 更新同一行（disabled: false），无重复行");
}

console.log("\n🎉 repro-gateway 全部通过");
