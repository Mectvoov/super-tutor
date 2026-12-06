# Super Tutor Phase 8 桌面冒烟

## 通过

- Obsidian 1.15.1 中，生产构建安装到合成 Vault `Super Tutor Native Runtime AHuutb`；CLI 核验精确路径、插件重载与命令注册。
- 仓库自带 macOS 隔离宿主通过生产编译、插件启动、Super Tutor 视图、项目与设置相关控件、组件生命周期、流式 Markdown 渲染、视图重开、插件卸载、renderer 错误检查和原 CLI socket 保护。

## 未通过或未验证

- 扩展合成 Vault 的 UI 测试确认插件已加载，随后 CLI 在首个 Modal 检查后返回失败；无法以该次运行证明各个功能的真实交互结果。
- 本轮没有在桌面端完成真实 Chat、交互 Tutor、题卡生成和判分、19 个 Book 块、8 个 Visualizer、读书与复习、Calendar 与 Task、学习者切换、备份恢复及 URI 的逐项验收。
- 隔离冒烟的流式 Markdown 测试仅验证渲染流程。它没有发送真实模型请求。
