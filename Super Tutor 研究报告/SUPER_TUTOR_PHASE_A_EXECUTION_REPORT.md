# Super Tutor · Phase A 执行报告

日期 2026-12-06。执行依据为 [Phase A 执行计划](SUPER_TUTOR_PHASE_A_EXECUTION_PLAN.md)。当前构建已在隔离 Obsidian 宿主通过共存验证。真实 Provider 回答和全量测试结果见下。

## 基线与交付

- 独立源码位于 `/Users/mectvoov/Desktop/me/obsidian/super-tutor-plugin`。本地分支 `claudian-2.3.52-baseline` 指向 Claudian 2.3.52 官方提交 `b27094cedd79061309533f7df84b5e035feff21a`。完整文件树与原快照的 1,896 条文件记录一致，Git 树为 `8d9bfd7988dade65e5fee5e08f61cae278b8558d`。派生改动留在本地工作树，无 GitHub 仓库或远端。 [官方发布](https://github.com/YishenTu/claudian/releases/tag/2.3.52)
- 构建产物为源码目录内的 `main.js`、`styles.css`、`manifest.json`，许可证与原版逐字节相同。已安装到独立测试 Vault `_test-vaults/Super Tutor Phase A/.obsidian/plugins/super-tutor`，安装文件与构建输出一致。
- 独立身份为 `super-tutor`、`super-tutor-view`、`super-tutor:*`、`super-tutor` CSS 前缀、`.super-tutor/` 和 `super-tutor.deviceSettingsKey`。移除了派生版启动清理 `.claude/sessions/` 旧侧车文件的路径。
- 七个 Provider、Agent 执行引擎、会话、工具底层和 UI 仍在。Tutor 主聊天和侧聊在调用原生适配器前请求被动工具策略，清除请求级权限提升选项，不注册跨会话工具端口。跨会话工具的原生 wire 名沿用上游，运行时按各自端口和调用身份绑定。这一阶段没有新增学习功能。
- 普通编译只生成派生目录的产物。独立测试安装脚本依据固定测试路径及 manifest ID 验证目标。真实 Vault 994 个可见文件的路径和 SHA-256 摘要在执行前后一致。原始 Claudian 快照作只读核对。
- 改动明细见 [文件变更清单](SUPER_TUTOR_PHASE_A_FILE_CHANGES.md)。

## 验证结果

| 项目 | 结果 |
| --- | --- |
| 依赖 | Node 24.16.0 官方文件校验通过；执行了 npm 锁定安装，临时目录的 Bun frozen 安装及双锁一致性检查通过。 |
| 类型检查、Lint、构建 | 通过。生产 bundle 约 2.66 MiB。启动性能检查通过，冷 Node 代理测量出现超过 50 ms 指标的警告。 |
| 隔离与烟测脚本 | 9 项通过。覆盖普通构建不自行部署、旧会话迁移边界、宿主烟测参数、临时路径、信号清理和原账户 CLI socket 保护。 |
| Obsidian 实机 | Obsidian 1.14.5 的隔离宿主烟测通过。官方 Claudian 2.3.52 构建和 Super Tutor 同时运行。各自视图、命令、DOM 样式类和设备键独立。验证 Super Tutor 视图关闭和重开、内联编辑交互、卸载，以及卸载后原 Claudian 仍加载。旧会话文件哨兵与原账户 socket 均未改动。 |
| 全量自动测试 | `npm run test -- --maxWorkers=4` 退出码 0。Vitest 11,507 项通过、1 项预期失败、71 项跳过，Node 脚本测试 182 项通过。Vitest 输出一条 jsdom 导航能力提示。 [运行日志](/private/tmp/super-tutor-provenance.pSZotv/acceptance-tests.log) |
| Claude 真实 Provider | 已经通过派生的 ClaudeExecutionBackend 启动真实 CLI，仅提交合成短问答，使用隔离工作目录，关闭设置来源、MCP 和自动记忆。原生返回认证类别错误，未获得模型响应。隔离测试配置等待登录。 |

## 待完成与风险

- 真实模型回答尚未通过，实际流式回答、取消和重启恢复等待实测。现有 Claude 登录在隔离测试配置下不可用，等待授权用户完成该配置的登录。 [认证失败记录](/private/tmp/super-tutor-provenance.pSZotv/provider.log)
- `passive` 是交给原生 Provider 的工具策略。各适配器及原生环境对工具、配置与网络的控制语义有差异。宿主烟测使用合成资料及隔离测试 Vault。真实学习 Vault 接入仍属于后续阶段。
- 回滚可从本地基线重建派生分支，或归档测试 Vault 内新插件安装目录。原始源码快照、真实学习 Vault、对照 Claudian 插件无需恢复。
