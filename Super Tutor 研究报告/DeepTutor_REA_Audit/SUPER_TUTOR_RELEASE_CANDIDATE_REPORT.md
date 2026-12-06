# Super Tutor Phase 8 候选交付

**候选构建可安装，发布验收待完成。** 插件 ID 为 `super-tutor`，manifest 版本为 `0.1.0`。本轮没有发布 GitHub Release。

## 构建和安装

1. 使用仓库固定的 Node 24.16.0 与锁定的依赖，在插件源码目录执行 `node scripts/build.mjs production`。
2. 将 `manifest.json`、`main.js`、`styles.css` 三个文件放入测试 Vault 的插件目录 `super-tutor`。
3. 在 Obsidian 中打开该 Vault，启用插件，核对其打开视图命令。隔离宿主安装和启停冒烟已通过。

## 升级和恢复

升级前先保留现有三个安装文件。测试候选保留原 ID。使用新备份窗口可以创建、下载及导入经过校验的备份，授权恢复前核对写入范围与重新授权提示。备份不会为另一台机器自动重建登录。恢复时如显示需要重新授权，应在对应 Provider 或服务里设置凭据。

已打开的真实 Obsidian 合成 Vault 中，完整 UI 升级及恢复工作流仍待验收。若候选造成启动问题，只在测试 Vault 停用该版本并放回保留的安装文件。正式安装未替换。

## 候选产物

- [本地安装包](/Users/mectvoov/Desktop/me/obsidian/ST/super-tutor-plugin/.context/release-candidates/super-tutor-0.1.0-phase8-rc1.zip)
- SHA-256 为 `abf3915b26d6624f855d388e8c059996399c533eeba701fcfd7ba970d8169b84`。
- 两次生产构建的三个文件 SHA-256 一致。ZIP 重新打开后逐一与源产物比对通过。
