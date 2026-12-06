# DeepTutor 源码交接

2026-12-06 · Asia/Tokyo

## 目标

把 HKUDS/DeepTutor 官方源码下载到本机 `ST`，供后续工作使用。当前任务已完成。

## 已核实

- 源码路径为 `/Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor`。 [源码目录](/Users/mectvoov/Desktop/me/obsidian/ST/DeepTutor)
- `origin` 指向官方仓库。 [HKUDS/DeepTutor](https://github.com/HKUDS/DeepTutor)
- 当前分支为 `main`，提交为 `a3bbcc70b34bd19d603fd1c702cc40c5936105a7`。提交说明为 “chore: reconcile cherry-picked main CI commits into dev”。
- 交接时工作区干净。

## 文件与范围

- 新增 `ST/DeepTutor/`，保留独立 Git 仓库和官方远端。
- 本次新增 `ST/DEEPTUTOR_HANDOFF.md`。
- 此次工作到下载和版本核对为止。未安装依赖、启动服务、修改 DeepTutor 源码或改动 Super Tutor 插件和 Vault。

## 待确认

当前下载任务无阻塞。DeepTutor 的本地运行和架构尚未验证，后续任务的分析范围、运行目标或是否与 Super Tutor 对接仍待确认。

需要复核源码版本时，可在源码目录运行 `git status --short --branch` 和 `git log -1 --oneline`。
