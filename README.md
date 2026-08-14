# dsh-plugin-overview —— 插件全景（DSH 插件清单）

一眼看清 DSH 的插件系统：**哪些插件是装 DSH 就自带的，哪些是你后来装的，每个插件实现什么功能**。

在 设置 → 插件 区并列注册第二个标签页「插件全景」（官方/管理器的「插件列表」tab 不受影响）：

- **折叠组**（参考 dsh-plugin-manager）：顶层按来源分组，默认收起，点开才显示内部列表——
  - `bundle` 自带 · 随 DSH 安装（`dsh-base` / `dsh-web-app` 官方 bundle 层定义的行，约 127 个）
  - `personal` 自装 · 你后来安装的（用户装的 bundle + profile `cordis.patch.yml` insert 的行）
  - `other` 运行时 / 未归类（兜底）
- **每行**：名称 + 功能描述（自动取自各包 `package.json` 的 `description`）+ 版本 + 挂载状态 + **启用/停用开关**
- **开关**（参考 dsh-plugin-manager）：持久化到 profile 的 `cordis.patch.yml`（写入带
  `Managed by dsh-plugin-overview` 标记的 `disabled:` 行，只动自己的行），再由 loader 文件热重载应用；
  受保护条目（API 网关 / Web 管理面 / 传输层等基础设施、插件自身、管理器本身）开关灰置不可操作；
  若热应用未在 8s 内落定，提示「已保存，需重启当前 profile 生效」
- 支持按名称/描述/版本搜索（搜索时自动展开全部组）、手动刷新

## 安装

```sh
# 1. 克隆（或复制）仓库到任意目录并进入
git clone https://github.com/liliuCourier/dsh-plugin-overview.git
cd dsh-plugin-overview

# 2. 一次性：把插件目录的 node_modules 建成指向「dsh 运行时 node_modules」的 junction
#    （关键！见下方「跨实例陷阱」；<DSH-RUNTIME-NODE_MODULES> = 与 dsh web 进程共用依赖的那棵
#      node_modules，桌面版通常是 <deepseek-harness-app 安装目录>\runtime\node_modules）
#    Windows（PowerShell）：
Remove-Item node_modules -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Junction -Path node_modules -Target "<DSH-RUNTIME-NODE_MODULES>"
#    macOS / Linux：
#    rm -rf node_modules && ln -s <DSH-RUNTIME-NODE_MODULES> node_modules

# 3. 装进当前机器的 profile（link 方式，改代码即时生效）：
dsh plugin --profile web add "$PWD"      # PowerShell
# dsh plugin --profile web add "$(pwd)" # bash

# 4. 重启 dsh web（新 bundle 启动时读取；重启会断开当前会话）
```

> 无需手改 `cordis.patch.yml`：本插件在 `package.json` 声明了 `dsh.bundle.patch`，
> `dsh plugin add` 后会自动 reconcile 进 `dsh.profile.bundles`。
> 移除：`dsh plugin --profile web remove dsh-plugin-overview`（同样需要重启）。
> **不要**在插件目录跑 `npm install`——会把 junction 写坏（会把包装进运行时的 node_modules）。

## ⚠️ 跨实例陷阱（为什么必须用 junction）

DSH 插件 link 安装后，插件代码位于运行时 node_modules **之外**（例如 `~/dsh-plugins/dsh-plugin-overview` 这类你自己的目录）。
如果插件自带一份 npm 安装的 `@deepseek-ai/dsh-typert-protocol`，Node ESM 会把它解析成
**另一个模块实例**：`Remote()` 装饰器写入的端点标记进的是这份实例的私有 WeakMap，而
运行时 api-gateway 的 SRC 发现读的是**它自己那份**实例的 WeakMap——于是网关抛出
`invocation-unavailable: no active Remote method exports this endpoint`，浏览器侧表现为
「暂时无法读取插件全景」。

把 `node_modules` 建成指向运行时 node_modules 的 junction 后，插件的所有 `@deepseek-ai/*`
import 都解析到与网关**同一份物理文件**（同一 ESM 实例），标记互通，问题消失。

> 实测：`dsh-note-sidebar` 也是同款 link + 自带 node_modules 布局，存在**同一个隐患**
> （其 `notes/*` Remote 调用同样会 invocation-unavailable；UI 吞错所以不易发现）。
> 修复方式相同：把 `dsh-note-sidebar\node_modules\@deepseek-ai` 建成指向运行时
> `node_modules\@deepseek-ai` 的 junction。
> 复现/验证：`node scripts/repro-gateway.mjs`（用运行时自己的 cordis/registry/gateway
> 忠实复刻跨实例局面，对照 `pluginOverview/list` 与 `notes/list`）。

## 来源判定口径

Loader 的 Entry 不携带来源/分层信息（`EntryOptions` 只有 id/name/config/group/disabled/inject），
因此判定回到配置文件层，全部实时读取、不缓存：

| 类别 | 判定依据 |
|---|---|
| 自带 (bundle) | 行由「不在 profile `dependencies` 里的 bundle 层」的 `cordis.patch.yml` insert 定义（即随 DSH 安装的 shipped bundle） |
| 自装 (user) | 行由「在 profile `dependencies` 里的 bundle 层」或 profile 自己的 `cordis.patch.yml` insert 定义 |
| 其他 (other) | 以上都匹配不到 |

运行状态（启用/挂载阶段）来自 `ctx.loader.entries()`，与官方 plugin-inventory 同一口径。

## 结构

| 文件 | 角色 |
|---|---|
| `lib/core.js` | 零依赖纯逻辑：极简 YAML insert 解析（兼容 `!!js` 表达式）、包解析、来源分类、patch 行切换（可离线测试） |
| `lib/index.js` | host 半边：`ctx.pluginOverview` TypertRemoteService（`pluginOverview/list` + `setEnabled`，每次调用实时读取；保护列表 + patch 持久化 + waitFor 热应用） |
| `lib/client.js` | browser 半边（手写 bundle，无需构建）：`settings.plugins.tab` 槽位并列注册 id=`overview` 的标签页；折叠组 + 每行开关；错误信息直接显示在 UI |
| `scripts/verify-host.mjs` | 离线验证：fixture 断言（含 applyPatchToggle）+ 真实 profile 只读冒烟 |
| `scripts/verify-client.mjs` | 离线验证：client bundle 语法与注册结构 |
| `scripts/repro-gateway.mjs` | 忠实复刻运行时 SRC 网关发现 + setEnabled 端到端（写 fixture，不碰真实 profile） |

host↔browser 走 DSH Typert Remote 原始通道（`connection.rpc.call("/api", "pluginOverview/<method>", …)`），
host 端网关按 SRC 模式从活服务直接寻址（同 `dsh-note-sidebar` 方案，不依赖客户端 descriptor/$mount）。

## 开发验证

```sh
node scripts/verify-host.mjs     # 核心分类逻辑 + patch 切换 + 真实 profile 冒烟
node scripts/verify-client.mjs   # client bundle 解析检查
node scripts/repro-gateway.mjs   # SRC 网关发现 + setEnabled 端到端（应全部 OK）
```

改 `lib/client.js`（UI）→ 在 `~/.dsh/profiles/web/cordis.patch.yml` 末尾加一行注释触发重扫 → 硬刷新页面（无需重启）。
改 `lib/index.js`（host 骨架）→ 需要重启 `dsh web`。
