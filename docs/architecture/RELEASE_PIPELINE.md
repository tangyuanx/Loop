# 桌面发布流水线

`main` 和 PR 通过 Check Desktop Apps 验证日常集成。Release Desktop Apps 固定候选 SHA，执行源码、原生桌面、签名、双平台实际安装包、Windows 升级及任务包互验。双平台构建只把制品和清单留在 Actions Artifacts。

Promote Verified Desktop Release 由维护者从 `main` 派发，默认只读演练。晋升依赖同仓库原候选的运行、门禁和制品 ID。发布检查通过后才创建标签和短时草稿，回读全部资产成功后公开 Latest。原草稿的后续恢复复用相同标签、提交与校验过的资产。

日常操作、历史草稿审计及恢复命令见 [RELEASE.md](../../RELEASE.md)。
