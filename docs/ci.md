# 持续集成设计

## 目标

Cairn 使用 GitHub Actions 对所有指向 `main` 的 Pull Request 和每次推送到
`main` 执行与本地相同的完整门禁：`pnpm verify`。

CI 只验证代码，不发布制品、不部署环境，也不需要仓库 Secret。

## 触发与并发

工作流由以下事件触发：

- `pull_request`，目标分支为 `main`；
- `push`，分支为 `main`。

同一个 Pull Request 的新提交取消尚未完成的旧运行。每次 `main` 推送使用唯一并发组，
因此主分支运行不会互相取消。

并发组使用工作流名与 Pull Request 编号；非 Pull Request 事件回退到唯一的 run ID。
`cancel-in-progress` 只在 `pull_request` 事件上启用。

## 执行环境与权限

Linux 侧工作流使用固定的 `ubuntu-24.04` GitHub-hosted runner，轻量 Windows 安装脚本测试使用 `windows-latest` runner；所有 job 均设置不超过 30 分钟的硬超时（`changes` / `verify` 为 5 分钟、`windows` 为 10 分钟、`checks` 为 15 分钟、`integration` / `e2e` 为 20 分钟）。
`GITHUB_TOKEN` 仅在工作流顶层授予 `contents: read`，禁止 job 级权限覆盖，所有 checkout 均设置 `persist-credentials: false`。

Node.js 与 Python 工具链和锁定依赖安装抽取到本地复合 Action（`.github/actions/setup-env/action.yml`），供 `checks`、`integration` 和 `e2e` 复用，与仓库声明保持一致：

- Node.js 22；
- pnpm 10.34.5，由根 `package.json` 的 `packageManager` 字段约束；
- Python 3.12；
- uv 与仓库根 `uv.lock`；
- Docker Compose、OpenSSL（`integration` 与 `e2e`）和 Playwright Chromium（仅 `e2e`）；
- Windows PowerShell（仅 `windows`，无需安装 Python、Node.js 或 Docker）。

第三方及 GitHub 官方 Action（包括本地复合 Action 内引用的 Action）均固定到审核过的完整提交 SHA，并在行尾标注对应版本，避免可变标签在不修改仓库的情况下改变 CI 行为。版本升级应作为独立依赖维护提交处理。

## 变更范围检测、并行验证与汇总门禁

工作流通过前置 `changes` 门禁结合 4 个并行验证 job 覆盖完整门禁范围，并由最终汇总 job `verify`（`CI / Full verification`）统一把关：

1. `changes`（`Detect changed scopes`）：以 `fetch-depth: 2` 拉取提交历史并输出 `integration`、`e2e`、`windows` 三个布尔范围。对 `push` 到 `main`、无法解析 `HEAD^1` 或空 diff 的场景默认全部输出 `true`；对 `pull_request`，检查 `HEAD^1..HEAD` 变更路径：
   - 纯文档/Markdown/License/`.gitignore`（`^(docs/.*|.*\.md|LICENSE|\.gitignore)$`）：不触发 `integration`、`e2e` 或 `windows`，但仍完整运行 `checks`（含文档与治理契约测试）；
   - CI 自身改动（`^\.github/(workflows/ci\.yml|actions/.*)$`）：同时启用 `integration=true`、`e2e=true`、`windows=true`；
   - 仅桌面端源码/脚本改动（`^apps/desktop/.*`）：仅启用 `windows=true`（跳过 Docker 集成与浏览器 E2E，`checks` 仍运行 Desktop lint、Pyright 与非集成单元测试）；
   - 纯 Web 前端改动（`^apps/web/(src|styles|public|tests/react)/.*`）：启用 `e2e=true`（跳过后端 `integration`）；
   - 其他任意改动：同时启用 `integration=true` 与 `e2e=true`；
2. `checks`（`Fast checks & unit tests`）：复用 `.github/actions/setup-env` 完成一次工具链安装后顺序执行：
   - 静态检查与打包：`node scripts/run-tasks.mjs test:sdk typecheck:sdk check:sdk typecheck:web lint:api typecheck:api lint:worker typecheck:worker lint:desktop typecheck:desktop build:api`；
   - Web 测试：`CAIRN_VERIFY_SKIP_SDK=1 pnpm test:web`（跳过已在上一步覆盖的 Python OpenAPI 漂移子测试，完整覆盖 Node 契约/治理测试与 Vitest React 组件测试）；
   - Python 单元测试：`python3 scripts/run-python-tests.py`（为 API、Worker、Desktop 非集成与 `scripts/tests` 四个套件分配隔离的临时 `cache_dir` 与 `--basetemp` 并行执行）；
3. `integration`（`Backend & worker integration`）：依赖 `changes`，仅在 `needs.changes.outputs.integration == 'true'` 时执行；无需安装 Playwright Chromium，通过 `CAIRN_VERIFY_CORE_MODE=integration pnpm verify:core` 运行迁移、对象存储/Embedding Profile 初始化、复用同一验证容器的 MinIO 签名对象冒烟以及 API/Worker PostgreSQL 集成测试；
4. `e2e`（`Browser E2E & auth proxy`）：依赖 `changes`，仅在 `needs.changes.outputs.e2e == 'true'` 时执行；安装 Playwright Chromium 后通过 `CAIRN_VERIFY_CORE_MODE=e2e CAIRN_VERIFY_SKIP_SDK=1 pnpm verify:core` 运行迁移、种子、假 Embedding、API、Worker、Web 生产构建、Chromium 浏览器 E2E 与 HTTPS 认证代理验证；
5. `windows`（`Windows installer scripts`）：依赖 `changes`，仅在 `needs.changes.outputs.windows == 'true'` 时在 `windows-latest` 上直接运行 `apps/desktop/tests/windows_owned_files.ps1` 与 `apps/desktop/tests/windows_prerequisites.ps1`；
6. `verify`（`Full verification`）：配置 `needs: [changes, checks, integration, e2e, windows]` 与 `if: always()`，显式断言 `changes`、`checks` 为 `success`，且 `integration`、`e2e`、`windows` 要么为 `success`、要么在其对应 `changes` 输出为 `false` 时合法 `skipped`；任何失败、取消或异常跳过都会使汇总门禁失败，继续作为 `main` 分支唯一的 required status check。

缓存只保存包管理器下载内容，不缓存 `node_modules`、`.venv`、构建产物、数据库卷或浏览器结果。
锁文件变化自然使相应缓存失效。

本地日常开发可使用无需 Docker 与浏览器的快速门禁 `pnpm verify:fast`（并行执行全部静态检查、SDK 校验、API 构建与 Web/Python 单元测试）；本地执行完整 `pnpm verify` 时，`scripts/run-tasks.mjs` 按静态检查、单元测试/打包、`verify:core`（默认 `all` 模式）分阶段并行调度，保持与 CI 相同的完整验证范围；本地 `pnpm verify:core` 默认仍执行 `check:sdk` 并复用当前验证栈的 MinIO 容器，而独立运行 `node scripts/minio-smoke.mjs` 仍保持隔离启停行为。

## 失败与清理

任何安装或验证步骤非零退出都会使 job 失败。工作流不使用 `continue-on-error`，也不自动重试测试。

`verify:core` 负责正常失败路径下先停止本地假 Embedding、API、Worker 与 Web 子进程，再清理唯一生成的 Compose 项目、容器、网络和卷。任务取消或 runner 异常退出时，
GitHub-hosted 临时 runner 被整体销毁，因此不会污染后续运行。

## 验收

实现必须满足以下条件：

- 仓库契约测试能验证触发分支、只读权限、PR 专用取消策略、硬超时和唯一 `pnpm verify` 门禁；
- workflow YAML 可被解析；
- 本地 `pnpm verify` 在新增 workflow 后仍完整通过；
- 推送后 GitHub Actions 能在 `main` 上完成一次绿色运行；
- `main` 使用 `CI / Full verification` 作为 required status check。

## 主分支治理

本个人项目采用零审批 Pull Request：功能分支完成本地验证后推送，创建面向 `main` 的 PR，不要求 approving review，但必须等待 `CI / Full verification` 成功。通过后使用 squash merge，并删除已合并的远端功能分支。

本地提交前按[代码审查规范](review.md)根据改动风险执行自查（默认 `self-review`），高风险改动按需增加一次合并检查需求与质量的独立审查（`combined`），不设固定的“规格审查→质量审查”双轮顺序；代码审查不增加 GitHub required approval，也不替代唯一的 `pnpm verify` 自动化门禁。

仓库规则禁止直接推送 `main`，禁止强制推送和删除 `main`，不得配置持久 bypass。仓库所有者也遵循同一条 CI 门禁；临时排障不能通过关闭 TLS 校验、强推或绕过 required check 完成。

## 官方依据

- [GitHub Actions workflow 与 concurrency 语法](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)
- [actions/checkout](https://github.com/actions/checkout)
- [actions/setup-node](https://github.com/actions/setup-node)
- [actions/setup-python](https://github.com/actions/setup-python)
- [pnpm/action-setup](https://github.com/pnpm/action-setup)
- [astral-sh/setup-uv](https://github.com/astral-sh/setup-uv)
