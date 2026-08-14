/**
 * dsh-plugin-overview — client 半边离线解析检查（无需浏览器 / 无需 node_modules）。
 *
 * 用法：node scripts/verify-client.mjs
 *
 * 用 vm 模拟 window.__ModuleLoader__ 环境，验证：
 *   1) client.js 是合法 JS 且注册了模块（id = dsh-plugin-overview）；
 *   2) factory 导出的 apply 是函数、inject 是数组。
 */
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "..", "lib", "client.js"), "utf8");

let captured = null;
const reactStub = { createElement: () => ({}), Fragment: Symbol("fragment"), useState: () => [], useEffect: () => {}, useMemo: () => null, useRef: () => ({}) };
const sandbox = {
	window: {
		__ModuleLoader__: {
			load: (def) => {
				captured = def;
			}
		}
	},
	require: (name) => {
		if (name === "react") return reactStub;
		throw new Error("unexpected require: " + name);
	},
	console,
	Symbol,
	Object,
	Promise,
	JSON,
	Math,
	Date,
	setTimeout,
	clearTimeout
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: "client.js" });

assert.ok(captured !== null, "module loader registration captured");
assert.strictEqual(captured.id, "dsh-plugin-overview");
const result = captured.factory(sandbox.require);
assert.strictEqual(typeof result.apply, "function", "apply must be a function");
assert.ok(Array.isArray(result.inject), "inject must be an array");
console.log("✅ client bundle 解析 OK: id =", captured.id, "| inject =", result.inject.join(", "));
