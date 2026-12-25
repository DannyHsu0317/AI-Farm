# GIT_WORKFLOW.md · 分支、版本与多人协作流程

## 1. 仓库与远程

- 默认分支：`main`，始终可运行、测试通过。
- 当前状态：公开仓库 `https://github.com/DannyHsu0317/AI-Farm`，`origin` 已配置，`main` 为默认分支；协作走分支 + Pull Request 复核合并，不直接向 `main` 推送（见 `OPEN_SOURCE_CHECKLIST.md`）。
- 禁止直接向 `main` 强推 (`--force`)；保持 `main` 受保护，所有改动走分支 + Pull Request。

## 2. 分支模型（轻量 GitHub Flow）

| 分支 | 用途 | 规则 |
| --- | --- | --- |
| `main` | 稳定可发布版本 | 只通过合并/PR 更新；合并前测试全过 |
| `feature/<主题>` | 新功能 | 从 `main` 切出，例：`feature/dynamic-agent-fields` |
| `fix/<主题>` | 缺陷修复 | 例：`fix/scheduler-concurrency` |
| `docs/<主题>` | 文档与交接 | 例：`docs/github-readiness` |
| `release/vX.Y.Z`（可选） | 发布准备 | 只改版本号/CHANGELOG/构建修复，验收后合回 `main` 并打 tag |

```powershell
git checkout main
git pull --ff-only
git checkout -b feature/your-topic
# 开发、测试、更新交接文档
git add <明确文件>
git commit -m "feat(scheduler): ..."
git push -u origin feature/your-topic
# 在 GitHub 发起 PR，至少 1 人 review 后合并；删除远端分支
```

## 3. 提交信息规范（Conventional Commits）

- `feat(scope): 新增功能`
- `fix(scope): 修复缺陷`
- `docs(scope): 文档/交接更新`
- `test(scope): 测试`
- `chore(scope): 构建/配置/依赖`
- `refactor(scope): 不改变行为的重构`

一次提交只做一件事；提交前 `git diff --cached` 自查，确保无密钥、无个人数据、无构建产物。

## 4. 版本管理

- 语义化版本 `主版本.次版本.修订号`：不兼容的数据/接口改动升主版本；向后兼容的新功能升次版本；修复升修订号。
- 版本号位置：`ai_dispatch/package.json`、`ai_dispatch/package-lock.json`、`ai_dispatch/docs/CHANGELOG.md`（顶部追加）、`docs/handover/HANDOVER.md`。
- 发布时在 `main` 上打 annotated tag，例：`git tag -a v1.10.0 -m "AI Farm v1.10.0"`（推送 tag 需所有者授权）。
- iOS 与监控 API 的数据契约用 `schemaVersion` / `featureFlags` 兼容演进，不破坏旧客户端。

## 5. 评审清单（PR）

- [ ] 只改必要文件，未重写架构，未动高危区或已论证；
- [ ] 核心测试 / 监控测试 / 回归测试 / 视觉测试 / Swift 静态检查全部通过（记录数字）；
- [ ] 新功能有测试；未实现能力界面如实标注；
- [ ] `docs/handover/` 与 `CHANGELOG.md` 已更新；
- [ ] 无密钥、Token、证书、真实 IP/主机名/个人路径、运行日志、构建产物；
- [ ] 涉及隐私/授权/公开事项已获项目所有者书面确认。

## 6. 自动测试与构建（GitHub Actions）

- `.github/workflows/desktop-ci.yml`（Windows）：push / PR 时运行 Node 测试与 Swift 静态检查；`workflow_dispatch` 可手动执行 `npm run dist` 并上传 Windows 打包产物。
- `.github/workflows/ios-build.yml`（macOS）：push `ios/**` 或手动触发，生成 unsigned IPA；配置 Apple Secrets 后可产出签名 IPA（详见 `ios/AIFarmMonitor/CI.md`）。
- 两个工作流不包含任何真实密钥；CI 实际运行情况见 `KNOWN_ISSUES.md`（iOS 尚未首跑，Windows 运行记录待确认）。

## 7. 禁止事项

- 未经所有者确认：不得更改仓库可见性或仓库设置、不得强推/删除 `main` 或 tag、不得泄露私有配置/内部资料；
- 不得提交 `.workbuddy/` 个人记忆、`%APPDATA%` 数据、`.env*`、`*.p12/*.key/*.cer`、`dist/`、`*.zip`；
- 不得为开源进行不必要的大规模重构；不得删除历史兼容字段。