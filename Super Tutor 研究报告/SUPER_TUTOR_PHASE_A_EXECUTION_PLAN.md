# Super Tutor · Phase A 执行计划

日期 2026-12-06。状态为待确认。Phase A 的交付目标是一个可在 Obsidian 桌面端与 Claudian 共存、能运行既有 AI Agent 框架的独立 Super Tutor 插件。本轮只核查并编写计划。确认后才创建源码目录、测试 Vault 和派生产物。

依据 [基础整合方案](SUPER_TUTOR_FOUNDATION_PLAN.md) · [Claudian 架构分析](CLAUDIAN_ARCHITECTURE_ANALYSIS.md) · [Vault 知识分析](VAULT_KNOWLEDGE_ANALYSIS.md)

## 1. 执行计划与前置检查

### 已核查

| 检查项 | 结果及对执行的影响 |
| --- | --- |
| 上游来源 | 官方仓库 `YishenTu/claudian` 的发布标签为 `2.3.52`，链接指向完整提交 `b27094cedd79061309533f7df84b5e035feff21a`。本地快照无 `.git`。已通过 GitHub 文件接口核对 `manifest.json`、`package.json`、`LICENSE`、`src/main.ts`、`.node-version`、`scripts/build.mjs` 六个文件的 Git blob SHA，全部匹配。全树尚未比对，当前 shell 不能解析下载源码归档的 `codeload.github.com`。 [官方发布](https://github.com/YishenTu/claudian/releases/tag/2.3.52) · [固定提交](https://github.com/YishenTu/claudian/tree/b27094cedd79061309533f7df84b5e035feff21a) |
| 版本与工具链 | `.node-version` 固定 **24.16.0**，`package.json` 接受 `>=24 <25`。当前命令报告 Node **24.21.0**、npm **11.28.5**，且启动时有 Electron 诊断。Bun 当前不在 PATH。执行时为派生目录选择独立的 Node 24.16.0 运行环境，记录真实可执行路径和版本。Bun 用于原有锁文件一致性检查，避免改动系统默认 Node 或全局配置。 [Node 版本](../claudian-upstream/.node-version) · [构建与测试脚本](../claudian-upstream/package.json) |
| 锁文件与许可 | 本地 `package-lock.json` 为格式 3，`bun.lock` 为格式 2，两者存在。保留解析版本、完整性记录、依赖和 overrides，只同步派生包的根身份字段。完整复制原 MIT 许可及 `Copyright (c) 2025 Yishen Tu`，在派生说明中记录来源，随交付产物一同保留。 [npm 锁文件](../claudian-upstream/package-lock.json) · [Bun 锁文件](../claudian-upstream/bun.lock) · [MIT 许可](../claudian-upstream/LICENSE) |
| Obsidian 宿主 | `/Applications/Obsidian.app` 的本地 Info.plist 显示 **1.14.5**，满足快照最低 **1.13.0** 的要求。上游 manifest 标记桌面端。当前真实 Vault 的 `.obsidian/plugins/realclaudian/` 路径存在。以下候选源码目录、测试 Vault 均尚未创建。 [上游 manifest](../claudian-upstream/manifest.json) |
| 自动安装风险 | 上游 dev 和 production 都走 `esbuild.config.mjs`。该脚本可加载 `.env.local`，并在 `OBSIDIAN_VAULT` 存在时向 `.obsidian/plugins/claudian/` 复制 `main.js`、`manifest.json`、`styles.css`。`postinstall` 可从样例生成 `.env.local`。当前快照无该文件，当前 shell 对应环境变量为空，这只是本次检查结果。上游 macOS 烟测还硬编码了插件目录与 ID。 [esbuild 安装逻辑](../claudian-upstream/esbuild.config.mjs) · [postinstall](../claudian-upstream/scripts/postinstall.mjs) · [宿主烟测](../claudian-upstream/scripts/run-obsidian-smoke.mjs) |

### 路径与执行顺序

- **只读输入**为 `/Users/mectvoov/Desktop/me/obsidian/claudian-upstream` 和 `/Users/mectvoov/Desktop/me/obsidian/super tutor protype`。实际学习 Vault 及其隐藏目录均处于本阶段写入范围之外。
- **派生源码**拟放在现有 Vault 外的 `/Users/mectvoov/Desktop/me/obsidian/super-tutor-plugin`。在这里记录上游基线与身份变更，可使用无远端的本地 Git 检查点。
- **隔离测试 Vault**拟用 `/Users/mectvoov/Desktop/me/obsidian/_test-vaults/Super Tutor Phase A`，安装路径为该 Vault 下的 `.obsidian/plugins/super-tutor/`。只使用合成笔记和测试配置。共存对照的官方 Claudian 2.3.52 安装在同一测试 Vault 的 `.obsidian/plugins/realclaudian/`，不复制真实 Vault 的设置或历史。自动烟测仍使用其独立的临时 Vault 和临时 Obsidian profile。
- **顺序**为确认后核对固定提交全树与工作路径 → 记录原样基线、派生源码 → 实施独立身份和安装改动 → 跑自动检查 → 在隔离 Vault 做 Obsidian 共存及 Agent 冒烟。若快照全树仍无法与上游比对，保留已核对的六个文件证据，确认其余差异或从固定提交取得可核验的干净基线后再派生。发现差异时先列路径和内容范围，保留原快照。

## 2. 源码派生变更清单

| 变更 | 具体范围 |
| --- | --- |
| 派生与追溯 | 复制经核实的源码树、测试、脚本、资产、锁文件、仓库指南与许可。对照固定提交建立基线，派生说明记录完整提交、原版本及比对结果。排除生成物、`node_modules`、环境配置、账号状态、个人数据和真实 Vault 的插件安装目录。 |
| 保留框架 | 保留 `src/main.ts` 的组装和卸载结构、七个 Provider、原生协议和进程管理、MCP/工具/权限交互、聊天 UI、会话恢复和测试体系。此次只修改独立运行需要的标识、数据路径、装配和测试引用。 |
| 切断真实 Vault 自动写入 | 修改派生版 `esbuild.config.mjs` 及相关构建路径，解绑普通编译与自动部署。调整 `scripts/postinstall.mjs`、样例和开发说明中指向自动部署的内容。新增或改造单独的测试安装入口，由 manifest ID 决定子目录，仅接收预定测试 Vault。 |
| 保留并调整测试 | 更新指向原插件身份的断言、fixtures、CSS 检查和宿主脚本。保留 CLAUDE、Codex 等 Provider 原有行为的测试，以同一场景断言派生版本。为身份隔离、安装目的地和旧存储不被迁移补针对性验证。 |
| 文档与工作流 | 派生 README 说明项目、上游来源、本地启动与测试方式。保留 CI 测试资产供本地参考。Phase A 不执行 GitHub 发行工作流，不创建 GitHub 仓库，不推送或发布。 |
| 本期边界 | 功能范围止于框架。知识索引、学习界面、Tutor Brain 与真实 Vault 接入留给后续阶段。先在隔离环境保留原有 Agent 能力用于验收。 |

## 3. 独立插件身份修改清单

下列身份值是本计划提出的默认值。实施时从 manifest 与少数已有定义点统一派生可共享值，避免同一标识在脚本与渲染层各写一份。

| 身份面 | 计划值与修改点 |
| --- | --- |
| Manifest、包和安装目录 | `id: super-tutor`、`name: Super Tutor`、初始派生版本 `0.1.0`。同步 `manifest.json`、`package.json` 与双锁文件的根名称和已有版本字段。保持最低 Obsidian 版本与桌面端标记。独立版本与上游 2.3.52 的对应关系记入派生说明。安装目录与 manifest ID 一致。 |
| 视图和工作区 | `claudian-view` 改为 `super-tutor-view`。从 `src/core/types/chat.ts` 的定义追踪到 `src/main.ts`、`ClaudianView`、视图装配、标签/焦点/Zen 与布局恢复。验证两者在同一工作区保存各自的 leaf 和状态。 |
| 命令、Ribbon 与设置 | 使用 Obsidian 的插件 ID 前缀获得 `super-tutor:open-view` 等完整命令 ID。保留 `open-view`、`new-tab`、`new-session`、关闭/重命名/重开标签、焦点、Zen、内联编辑与诊断的短 ID 和行为。更新可见名称、Ribbon、设置页和必要的宿主测试。 |
| CSS 与 DOM | 插件拥有的 `.claudian-*` 与 `--claudian-*` 改为独立 `super-tutor` 前缀。同步 `src/style/`、DOM class 创建与查询、设置/Provider UI、脱离主视图挂载的弹窗与菜单、body 标记、全局变量、动画名及测试。Obsidian 的宿主类名继续用其 API 约定。 |
| Vault 数据与安装状态 | 使用 `.super-tutor/`、`.super-tutor/settings.json`、`.super-tutor/sessions/`、`.super-tutor/sessions/devices/`、`.super-tutor/projects/`。从 `src/core/bootstrap/storagePaths.ts` 追踪到设置、项目记忆、会话、归档和 OpenCode 等派生产物。设备 localStorage 键由 `claudian.deviceSettingsKey` 改为 `super-tutor.deviceSettingsKey`。插件自有 `data.json` 如有使用，归新安装 ID。 |
| 旧数据和迁移 | 独立首装不导入 `.claudian/` 或 `.claude/sessions/`。`src/app/storage/migrateSessionSidecars.ts` 会删除 `.claude/sessions/<id>.meta.json`，派生版启动应隔离或关闭读写旧命名空间的分支，并保留适合新命名空间的会话迁移能力。Provider 原生配置和历史目录按各 CLI 协议使用。严禁在切换前复制旧设置、自动绑定旧会话或改写真实 Vault 的 Provider 数据。 |
| 应用 API、事件与原生桥接 | 插件 API 从 `getPlugin('super-tutor')` 访问，workspace 事件使用 `super-tutor:*`，从 `ClaudianAPI.ts` 检查发送者、订阅者、文档和 tests。检查插件拥有的 MCP server/tool 名、Codex dynamic tool namespace、Pi 扩展、OpenCode 桥、DeepSeek 预设、临时路径和子进程环境键的作用域。对共享进程、profile 或注册表下会冲突的键同步改名，并同时更新生产者、消费者、提示词和测试。进程内私有且已隔离的协议值和 Provider 定义的字段保留原值。 |
| 构建、烟测和工具内标识 | 更新安装目录、启用列表、CDP 查询中的 plugin/view/command ID、CSS 选择器、探针相关断言及说明。内部类名如 `ClaudianView`、许可署名、上游来源、固定的 Provider IDs 可保留。查完余留的 `claudian` 字样后按作用域记录，避免全局字符串替换破坏 Provider 协议。 |

主要定义和风险点见 [View Type](../claudian-upstream/src/core/types/chat.ts) · [主入口](../claudian-upstream/src/main.ts) · [样式变量](../claudian-upstream/src/style/base/variables.css) · [存储路径](../claudian-upstream/src/core/bootstrap/storagePaths.ts) · [设备键](../claudian-upstream/src/core/device/InstallationKey.ts) · [旧会话迁移](../claudian-upstream/src/app/storage/migrateSessionSidecars.ts) · [API 事件](../claudian-upstream/src/features/chat/session-messaging/ClaudianAPI.ts)

## 4. 构建与测试方案

1. **基线与依赖。** 在派生目录记录原源码和真实 Vault 的验证基线并保留原许可校验值。按 Node 24.16.0 执行 `npm ci`，用 `npm run check:lockfile` 验证 Bun/npm 锁文件一致性。检查根身份改名之外的版本、解析结果和完整性是否有意外变更。若工具缺失，补齐后再执行对应检查；报告任何未完成项。
2. **自动质量门。** 按上游要求执行 `npm run typecheck && npm run lint && npm run test && npm run build && npm run check:performance`。这覆盖脚本与架构检查、单元及集成测试、Provider 归一与交互、会话生命周期、UI 和构建。针对改名重跑相关测试并检查 `main.js`、`manifest.json`、`styles.css` 和许可证。宿主以当前 macOS 为实测平台，其他平台按自动测试证据报告。 [上游验证要求](../claudian-upstream/AGENTS.md)
3. **证明构建不会误装。** 让普通构建只输出派生目录。用合成路径模拟环境变量和 `.env.local` 指向其他 Vault，验证编译不会向其写入。测试安装前解析 canonical path，核验预定测试 Vault、manifest ID 和目标路径，拒绝指向外部的符号链接及不匹配的目的地。仅在测试 Vault 内部署三个产物，并保留对应许可。
4. **Obsidian 宿主检查。** 将原 `npm run smoke:obsidian` 改成从派生构建产物显式安装到其自己创建的临时 Vault，保留独立 profile、进程清理、dry-run、沙箱与网络限制。验证视图、Composer、设置、对话工作区恢复、取消入口和卸载。此烟测覆盖真实 Obsidian，Provider 推理走单独的验收。
5. **共存与 Agent 验收。** 在专用测试 Vault 同时启用两插件，分别打开视图、运行命令、改动测试设置并检查主题样式和数据目录。给 Claudian 和旧迁移路径放置合成哨兵，确认启动/卸载 Super Tutor 后原插件设置、会话和哨兵未被读取为 Tutor 会话或改写。逐个核对七个 Provider 注册、可见选项和既有适配器测试。用至少一个已具备授权和凭据的 Provider，在隔离配置中发起合成问答并观察流式响应，再通过一轮取消测试与重启恢复检查实际执行。仅停止 Super Tutor 启动的进程。未实机运行的 Provider 明确标注；若没有可用授权或凭据，Agent 实机验收保留待完成。无需将任何个人学习资料发送到 Provider。

**通过条件**。独立插件在 Obsidian 可启用、打开和卸载；与 Claudian 的视图、命令、设置、样式和数据互相独立；七个 Provider 与原执行框架保留，至少一条真实运行路径已验证；原 Claudian 快照和真实 Vault 前后清单一致。验收记录区分本地校验、自动测试、宿主烟测和真实 Provider 四类证据。

## 5. 回滚方案

1. **源码阶段。** 在派生目录保留原样基线和身份改动的独立检查点。发生回归时使用新分支从基线重建，或回退派生提交；保留有问题分支及日志用于定位。原 Claudian 快照只用于核对。
2. **测试安装阶段。** 在隔离宿主禁用 Super Tutor，再仅卸下或归档测试 Vault 的 `.obsidian/plugins/super-tutor/`。如需验证上一产物，先核验其 manifest ID 并恢复到同一测试安装目录。原 Claudian 对照安装继续留在该测试 Vault。
3. **测试数据与进程。** 如要恢复设置或会话，使用测试前 `.super-tutor/` 与独立插件目录的备份。仅终止此次启动并能确认归属的进程。临时 smoke profile、Vault 和构建目录由脚本清理，保留诊断。持久测试 Vault 可以整体归档以保留复现。已提交给 Provider 的合成请求按各 Provider 的历史规则处理。
4. **回滚核对。** 对比原 Claudian 快照及真实学习 Vault 的前后校验，确认路径和内容未变。若任何步骤发现安装目标指向真实 Vault，立即停止该次操作，记录路径和已完成动作，先核对实际文件变动再处理。

计划确认后从基线核对开始执行。
