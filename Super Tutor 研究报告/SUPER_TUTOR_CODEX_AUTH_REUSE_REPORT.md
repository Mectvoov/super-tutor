# Super Tutor — Codex 认证复用报告

2026-12-06 · Asia/Tokyo

## 结论

**完整验收未通过，已停止实施。** 本机 Codex CLI 已登录 ChatGPT。在临时 Vault 中，两次独立启动受 Super Tutor Seatbelt 限制的 Codex App Server，都成功使用现有访问令牌完成了真实对话，无需打开浏览器。现有本地登录与独立 Provider 之间的自动刷新仍缺少经过验证的安全交接方式。本次未修改插件源码、正式安装、真实学习 Vault 或原有认证文件，也未启动单独登录流程。

## 认证来源与刷新

- **本机认证来源**为 `/Users/mectvoov/.codex/auth.json`。原生 CLI 0.172.0 的 `login status` 返回 `Logged in using ChatGPT`。只核对了凭证类型和字段是否存在。
- **临时探针**通过官方实验性 `chatgptAuthTokens` 接口，把现有访问令牌和账户标识经 App Server 的标准输入传入。两次启动前后，测试用独立 `CODEX_HOME` 下均无 `auth.json`。探针没有传递刷新令牌，输出只记录验证结果。 [Codex App Server 认证协议](https://learn.chatgpt.com/docs/app-server)
- **已安装插件的既有状态**仍是此前的一次性认证文件副本。核对时，两边的访问令牌与刷新令牌分别相同。两份文件没有刷新同步机制。文件快照相同只能证明核对当时的内容相同。两个独立进程以同一份刷新凭证自行续期，存在一方更新后另一方继续使用旧凭证的风险。 [Codex Auth Manager 源码](https://github.com/openai/codex/blob/main/codex-rs/login/src/auth/manager.rs)
- **刷新状态未共享。** 在实验性接口中，遇到认证失败时，App Server 可以请求宿主提供已经刷新的访问令牌。接口把刷新职责交给宿主。重新读取本地文件只能接收原 Codex 随后自行写入的更新。本次没有找到独立 Provider 可调用、由现有登录方负责续期的官方接口，也没有触发原账户续期。 [Codex App Server 外部令牌协议](https://learn.chatgpt.com/docs/app-server)
- **macOS Keychain 无不同 Home 的真实凭证共享实测。** 本机实际采用文件存储。官方源码以规范化后的 `CODEX_HOME` 派生 Keychain 条目键，不同 Home 会查找不同键。本次没有访问或写入真实 Keychain 凭证。 [Codex 凭证存储源码](https://github.com/openai/codex/blob/main/codex-rs/login/src/auth/storage.rs)

## 验收结果

| 验收项 | 状态 | 实测范围 |
| --- | --- | --- |
| 检测已登录 Codex | 通过 | 原生 CLI 0.172.0 报告已通过 ChatGPT 登录。 |
| 无需再次登录 | 隔离探针通过，正式插件未验收 | 两次 App Server 启动仅使用已有访问令牌，没有打开 OAuth 页面。正式插件未部署此路径。 |
| 真实 AI 请求 | 隔离探针通过 | 两次独立进程均经现有 Super Tutor 启动策略发送 GPT-6.2 Sol 请求，返回指定的合成文本，且 turn 状态为 `completed`。 |
| 不出现 401 | 隔离探针通过 | 两次请求均完成，未观察到 401。验收限于当时有效的访问令牌。 |
| 自动刷新 | 未通过 | 两次调用均未发生续期，缺少不影响原登录的刷新机制。 |
| Obsidian 重启后有效 | 无法验证 | 重启了 Provider 进程并再次完成请求。未重启 Obsidian，也未完成 UI 认证验收。 |
| MCP 隔离 | 隔离探针通过 | 测试的模拟全局配置含 MCP 启动标记。两次冷启动的 MCP 列表均为空，标记未产生，App Server 报告的 Home 均为独立目录。 |
| Seatbelt 文件访问限制 | 隔离探针通过 | 两次均能读取白名单内的合成文件。同 Vault 内的未授权文件和 Vault 外的合成文件均由操作系统拒绝。 |
| Shell 和写入限制 | 隔离探针通过 | `command/exec` 无法启动测试命令，`fs/writeFile` 被拒绝，两个写入标记均不存在。 |
| 原 CLI 和桌面端不受影响 | CLI 状态通过，桌面端未端到端验证 | 原 CLI 仍报告已登录。探针只读访问令牌，没有提交刷新令牌，也没有重启桌面端。 |

## 已知限制与文件变更

真实请求使用临时合成 Vault、独立工作目录和真实原生 Codex。测试需要让子进程在外层任务沙箱之外启动，因为外层沙箱拒绝应用内层 Seatbelt；两次有效测试均由 Super Tutor 的启动策略应用其自身的 Seatbelt 和 `super-tutor-passive` 权限。上述结果属于 Provider 层，尚未覆盖 Obsidian UI、其他存储方式和访问令牌到期后的行为。

工作区本次只新增本报告。正式插件仍处于原有状态，因此本报告不能作为正式界面的 401 已修复或自动续期已完成的依据。
