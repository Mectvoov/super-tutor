# Super Tutor Phase 8 全量回归

使用仓库声明的 Node 24.16.0。回归在临时 HOME 中运行，不使用正式 Vault 或真实账号数据。

| 运行 | 文件 | 用例 | 通过 | 失败 | 跳过 | 预期失败 | 用时 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Phase 8 早期完整 Vitest | 781 | 11,650 | 11,404 | 174 | 71 | 1 | 108.70 s |
| Phase 8 并行完整 Vitest | 781 | 11,650 | 11,401 | 177 | 71 | 1 | 249.41 s |
| 仓库 Node 脚本检查 | 按仓库清单 | 182 | 182 | 0 | 0 | 0 | 独立执行 |

## 候选与基线对照

以下是候选代码与 Phase 7 之前提交的完整 Vitest 结果。早期运行保留用于分析适配器和夹具故障。

- **Phase 7 前基线 `990a4fa`**：文件 8 failed 、 758 passed 、 11 skipped (777)，用例 162 failed 、 11402 passed 、 1 expected fail 、 71 skipped (11636)。用时 303.54s (tests 68%, import 11%, transform 11%, worker 4%, setup 4%, environment 1%)。
- **本次候选**：文件 5 failed 、 765 passed 、 11 skipped (781)，用例 7 failed 、 11571 passed 、 1 expected fail 、 71 skipped (11650)。用时 88.88s (tests 94%, import 3%, worker 1%, transform 1%, setup 1%)。
- 候选 Node 脚本结果为 ℹ tests 182、ℹ pass 182、ℹ fail 0、ℹ skipped 0。

两次运行共有 7 条相同的具名失败。候选独有 0 条。并行基线有少量计时型失败，差异需结合失败类型解释。

支持运行时为 Node 24.16.0。未切换到此前报告所述的 Node 26，也没有把阶段报告中的 10 项旧失败标成已逐一复现。未删除或屏蔽测试。
