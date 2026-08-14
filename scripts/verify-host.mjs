/**
 * dsh-plugin-overview — host 核心逻辑离线验证（无需 dsh / 无需 node_modules）。
 *
 * 用法：node scripts/verify-host.mjs
 *
 * 1) 用工作区内的 fixture 仿造真实 profile（shipped bundle / 用户 bundle / 用户 patch 行），
 *    断言 parseInsertRows / readPkg / classifySources / projectEntry 的判定结果；
 * 2) 对真实 profile（~/.dsh/profiles/web）做只读冒烟：统计自带/自装行数并抽样描述，
 *    证明真实配置文件可被正确解析。
 */
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert";
import { homedir } from "node:os";
import {
	parseInsertRows,
	rootOf,
	readPkg,
	classifySources,
	projectEntry
} from "../lib/core.js";

const here = dirname(fileURLToPath(import.meta.url));
const fixtureRoot = join(here, "fixture");

function write(path, content) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
}

function makePkg(dir, { name, version, description, bundlePatch, main }) {
	const manifest = { name, version, description, type: "module", main: main ?? "lib/index.js" };
	if (bundlePatch !== void 0) manifest.dsh = { bundle: { patch: bundlePatch } };
	write(join(dir, "package.json"), JSON.stringify(manifest, null, 2));
	write(join(dir, main ?? "lib/index.js"), "export default {};\n");
}

// ── 1. fixture 构造 ──────────────────────────────────────────────────────────
rmSync(fixtureRoot, { recursive: true, force: true });

const baseDir = join(fixtureRoot, "node_modules", "@fake", "dsh-base");
makePkg(baseDir, { name: "@fake/dsh-base", version: "0.1.0", description: "Fake base bundle", bundlePatch: "./cordis.patch.yml" });
write(join(baseDir, "cordis.patch.yml"), `
- insert:
    - id: timer
      name: '@fake/cordis-plugin-timer'

    - id: llm
      name: '@fake/dsh-llm'
      config:
        !!js process.env.FOO || 'x'
        root: ['.']

    - id: tool-ask
      name: '@fake/dsh-tool-ask/sub'

- id: some-disabled-row
  disabled: true
`);

const webDir = join(fixtureRoot, "node_modules", "@fake", "dsh-web-app");
makePkg(webDir, { name: "@fake/dsh-web-app", version: "0.1.0", description: "Fake web bundle", bundlePatch: "./cordis.patch.yml" });
write(join(webDir, "cordis.patch.yml"), `
- insert:
    - id: webserver
      name: '@fake/dsh-host-webserver'
    - id: ui-settings
      name: '@fake/dsh-client-ui-settings'
`);

makePkg(join(fixtureRoot, "node_modules", "@fake", "dsh-llm"), { name: "@fake/dsh-llm", version: "0.1.0", description: "Fake llm adapter" });

const userBundleDir = join(fixtureRoot, "node_modules", "user-bundle");
makePkg(userBundleDir, { name: "user-bundle", version: "0.2.0", description: "用户装的 bundle 插件", bundlePatch: "./cordis.patch.yml" });
write(join(userBundleDir, "cordis.patch.yml"), `
- insert:
    - id: user-bundle
      name: user-bundle
`);

makePkg(join(fixtureRoot, "node_modules", "user-plain"), { name: "user-plain", version: "1.0.0", description: "用户直接 insert 的普通插件（无 bundle）" });

write(join(fixtureRoot, "package.json"), JSON.stringify({
	name: "fixture-profile",
	private: true,
	dependencies: { "user-bundle": "^0.2.0", "user-plain": "^1.0.0" },
	dsh: { profile: { bundles: ["@fake/dsh-base", "@fake/dsh-web-app", "user-bundle"] } }
}, null, 2));
write(join(fixtureRoot, "cordis.patch.yml"), `
- insert:
    - id: user-plain
      name: user-plain
- id: some-disabled-row
  disabled: true
`);

// ── 2. 断言 ──────────────────────────────────────────────────────────────────
// parseInsertRows：跳过 disable 操作、!!js 表达式、config 块
const rows = parseInsertRows(readFileSync(join(baseDir, "cordis.patch.yml"), "utf8"));
assert.deepStrictEqual(rows.map((r) => r.name), ["@fake/cordis-plugin-timer", "@fake/dsh-llm", "@fake/dsh-tool-ask/sub"], "bundle insert rows");
assert.deepStrictEqual(rows[2].id, "tool-ask");

// rootOf：scoped 子路径 / 普通子路径
assert.strictEqual(rootOf("@fake/dsh-tool-ask/sub"), "@fake/dsh-tool-ask");
assert.strictEqual(rootOf("user-bundle"), "user-bundle");
assert.strictEqual(rootOf("@fake/dsh-llm"), "@fake/dsh-llm");

// readPkg：描述/版本 + bundlePatch
const pkg = readPkg(fixtureRoot, "@fake/dsh-llm");
assert.strictEqual(pkg.version, "0.1.0");
assert.strictEqual(pkg.description, "Fake llm adapter");
assert.strictEqual(pkg.bundlePatch, null);
const basePkg = readPkg(fixtureRoot, "@fake/dsh-base");
assert.strictEqual(basePkg.bundlePatch, "./cordis.patch.yml");

// classifySources：bundle 层=自带；用户 bundle + profile patch=自装
const sources = classifySources(fixtureRoot);
assert.deepStrictEqual(sources.shippedBundles, ["@fake/dsh-base", "@fake/dsh-web-app"]);
assert.deepStrictEqual(sources.userBundles, ["user-bundle"]);
assert.ok(sources.builtinNames.has("@fake/dsh-llm"), "shipped bundle row → builtin");
assert.ok(sources.builtinNames.has("@fake/dsh-host-webserver"), "second shipped bundle row → builtin");
assert.ok(sources.userNames.has("user-bundle"), "user bundle row → user");
assert.ok(sources.userNames.has("user-plain"), "profile patch row → user");
assert.ok(!sources.builtinNames.has("user-plain"), "profile patch row not builtin");

// projectEntry：造一个假 loader entry
const fakeEntry = {
	id: "llm",
	options: { name: "@fake/dsh-llm" },
	disabled: false,
	fiber: { state: 2 }
};
const projected = projectEntry(fakeEntry, fixtureRoot, sources);
assert.strictEqual(projected.origin, "bundle");
assert.strictEqual(projected.fiberPhase, "active");
assert.strictEqual(projected.enabled, true);
assert.strictEqual(projected.description, "Fake llm adapter");
const fakeUserEntry = { id: "user-plain", options: { name: "user-plain" }, disabled: false, fiber: void 0 };
assert.strictEqual(projectEntry(fakeUserEntry, fixtureRoot, sources).origin, "user");
const fakeOtherEntry = { id: "runtime-x", options: { name: "@fake/some-runtime" }, disabled: false, fiber: void 0 };
assert.strictEqual(projectEntry(fakeOtherEntry, fixtureRoot, sources).origin, "other");

// ── applyPatchToggle：新增 / 更新 / 只动带 OWNER_MARKER 的行 ────────────────────
import { applyPatchToggle, findOwnedPatchBlock, OWNER_MARKER } from "../lib/core.js";

const originalPatch = `# 用户注释
- insert:
    - id: user-plain
      name: user-plain
`;
// 1) 新增：追加带标记的行块
const afterAdd = applyPatchToggle(originalPatch, "user-plain", "user-plain", false);
assert.ok(afterAdd.includes(`# ${OWNER_MARKER}`), "新增行带 OWNER_MARKER");
assert.ok(afterAdd.includes("- id: user-plain\n  name: user-plain\n  disabled: true"), "新增行含 disabled: true");
// 2) 更新：找到我们拥有的行改为启用
const afterEnable = applyPatchToggle(afterAdd, "user-plain", "user-plain", true);
assert.ok(afterEnable.includes("disabled: false"), "更新为 disabled: false");
assert.strictEqual(afterEnable.split("disabled:").length - 1, 1, "仅一处 disabled（不重复追加）");
// 3) 只动自己的行：用户手写的同名行（无标记）不受影响
const userOwnedRow = `- id: user-plain
  name: user-plain
  disabled: true
`;
const mixed = `${userOwnedRow}\n# ${OWNER_MARKER}\n- id: user-plain\n  name: user-plain\n  disabled: true\n`;
const afterMixed = applyPatchToggle(mixed, "user-plain", "user-plain", true);
assert.strictEqual((afterMixed.match(/disabled: true/g) || []).length, 1, "用户手写的 disabled: true 行保留");
assert.strictEqual((afterMixed.match(/disabled: false/g) || []).length, 1, "只有我们拥有的行被改为 disabled: false");
// 4) findOwnedPatchBlock 定位正确
const owned = findOwnedPatchBlock(afterAdd, "user-plain", "user-plain");
assert.ok(owned !== null && owned.disabledLine >= 0, "能定位我们拥有的行块");

console.log("✅ fixture 断言全部通过（含 applyPatchToggle）");
console.log("   builtinNames:", sources.builtinNames.size, "| userNames:", sources.userNames.size, "| bundles:", sources.bundles.map((b) => `${b.name}(${b.origin},${b.rows.length}行)`).join(", "));

// ── 3. 真实 profile 只读冒烟 ─────────────────────────────────────────────────
const profileDir = join(process.env.DSH_HOME ?? join(homedir(), ".dsh"), "profiles", "web");
if (!existsSync(join(profileDir, "package.json"))) {
	console.log("⚠️ 真实 profile 不存在，跳过冒烟：", profileDir);
	process.exit(0);
}
const real = classifySources(profileDir);
const realRows = [];
for (const bundle of real.bundles) {
	for (const row of bundle.rows) {
		const p = readPkg(profileDir, row.name);
		realRows.push({ row, origin: bundle.origin, ...p });
	}
}
for (const row of parseInsertRows(readFileSync(join(profileDir, "cordis.patch.yml"), "utf8"))) {
	const p = readPkg(profileDir, row.name);
	realRows.push({ row, origin: "user", ...p });
}
console.log(`\n✅ 真实 profile 冒烟：${profileDir}`);
console.log("   shipped bundles:", real.shippedBundles.join(", "));
console.log("   user bundles:  ", real.userBundles.join(", "));
console.log(`   builtin 行: ${real.builtinNames.size} | user 行: ${real.userNames.size}`);
const byOrigin = { bundle: 0, user: 0, other: 0 };
for (const r of realRows) {
	const origin = r.origin === "user" || real.userNames.has(r.row.name) ? "user" : r.origin === "bundle" || real.builtinNames.has(r.row.name) ? "bundle" : "other";
	byOrigin[origin]++;
}
console.log("   解析到的行分布:", JSON.stringify(byOrigin));
console.log("\n   抽样（自带）：");
for (const r of realRows.filter((x) => real.builtinNames.has(x.row.name)).slice(0, 5)) {
	console.log(`     - ${r.row.name} | ${r.version} | ${r.description}`);
}
console.log("   抽样（自装）：");
for (const r of realRows.filter((x) => real.userNames.has(x.row.name)).slice(0, 10)) {
	console.log(`     - ${r.row.name} | ${r.version} | ${r.description}`);
}
