<p align="center">
  <img src="./assets/brand/cairn-wordmark-v3.svg" width="340" alt="Cairn" />
</p>

<p align="center">
  面向软件研发团队的企业知识与研发协作平台
</p>

<p align="center">
  项目知识与任务 · 多 Agent 编程工作区 · 交互终端 · 多模型接入
</p>

> [!IMPORTANT]
> Cairn 当前源码已包含项目与知识管理、多个个人助手，以及桌面代码工作区：Monaco 编辑器、交互终端、独立 Git worktree 中的多 Agent 编程、命令审批、差异审阅和提交/推送/PR 流程。顶部岑宁助手支持规划、任务操作、自然语言创建项目、分配团队成员和准备编程 Agent 派发，写入与执行均有明确确认步骤。Windows x64 试用安装包及其校验方法见下方下载说明。
>
> 知识问答保留授权检索、版本引用、私有多轮对话和流式回答。开发环境使用真实 PostgreSQL/pgvector 与 MinIO，Windows 桌面版管理随包数据库和本地文件存储。默认验收使用受控模型；真实模型、GitHub 远端操作及安装升级的验收范围见下表。知识工作台见 [工作台说明](docs/workbench.md)，编程流程见 [桌面编程说明](apps/desktop/CODING.md)。

## 当前交付快照

更新日期：2026-12-09。以下描述当前源码，首发目标为 Windows，macOS/Linux 原生交付后续推进。小规模 DeepSeek 验收已覆盖问答、项目/源码分析、自然语言创建项目与任务、成员分配、编程 Agent 派发和源码架构图；Windows 运行时与浏览器界面已走通真实修改、测试、提交、推送和草稿 PR。验收使用合成样例与获准测试仓库，其他模型及复杂项目效果仍需分别核对。独立智能体对话已通过 Windows 运行时、真实 DeepSeek 和原生窗口验收，覆盖创建项目后管理任务、记录隔离与未知提交结果恢复。本机已完成原始 v0.1.0 安装包到当前本地候选的升级、数据库和旧模型配置迁移及数据保留验收；首次安装、锁定失败恢复、卸载清理旧程序和缓存也已验证。干净 Windows 依赖补装留待后续试装验证。近期已完成全栈评审加固与优化，涵盖解析器/归档/恢复安全防护、高并发事务锁与数据库索引/HNSW 向量索引、中英文混合检索与切分质量、前端首屏拆包与交互性能、Desktop 严格类型检查及 CI 门禁提速。

| 边界 | 当前状态 |
|---|---|
| Web | 统一项目侧栏、任务优先布局、山野路标视觉、登录/开场动画和任务完成进度石堆；支持亮暗主题、减少动态效果与窄屏布局。提供根与路由错误边界、桌面直传源校验及按需加载的 Monaco 编辑器语言包。代码和知识工作区可拖动分隔线、用键盘调节或恢复默认；布局尺寸暂不跨路由/重启保存。查询和变更请求返回 `401 session_invalid` 时，清理本地会话与查询缓存、重置变更缓存并回到登录页。 |
| 全文与引用 | Markdown、TXT、飞书文本快照阅读全文；支持标题、列表、代码复制、表格和文末状态。引用绑定版本与片段，定位并高亮对应段落、列表项或表格行，可回到引用；不支持格式保留纯文本引用上下文及授权下载。正文最多原始 1 MiB / 20,000 行，超限不截断；离线隐藏，恢复后手动重新读取。 |
| 账号 | 邮箱密码直接注册默认开启，创建个人账号与个人空间后显式登录；不验证邮箱归属、不发送邮件，重复邮箱不会覆盖或合并已有账号。GitHub/飞书首次注册、身份绑定和再次登录已完成真实授权验收；飞书前端登录与绑定入口本轮暂时撤下。 |
| API / SDK | FastAPI 提供身份、项目结构/任务/助手操作、知识问答、SSE、模型/技能与来源契约，以及桌面仓库、编辑器、终端、编程运行和交付接口；核心高开销接口支持持久化限流，对象存储与外部模型 I/O 与数据库写锁解耦。生成 SDK 导出 OpenAPI schema、TypeScript 类型与运行时校验器；Web API 适配器对 OpenAPI `date-time` 等响应字段执行校验。 |
| 项目与任务 | 空工作区和已有项目工作区均可创建项目；编辑任务详情、负责人、截止时间、验收标准和前置依赖，管理阶段和里程碑。列表与真实任务节点图共享对象，图按阶段显示状态与前置依赖，节点打开已有详情；修改后同步刷新。修订号防止覆盖更新，冲突保留草稿。 |
| 项目知识问答 | 基于当前项目授权资料生成私有多轮回答，支持多个个人项目助手、独立模型/技能配置及 Responses 逐段流式输出；模型调用前后重新核验权限与证据，引用可展开上下文并授权下载。支持 Chat Completions、Responses、Claude Messages 和 Gemini GenerateContent 协议；DeepSeek Responses 已通过合成资料的真实调用验收，其他模型仍需部署者验证。 |
| 项目规划 | 生成阶段、里程碑、任务与依赖建议，调整名称、描述、优先级和验收标准后明确确认，整批创建真实项目对象。重复提交返回原结果，项目或资料变化拒绝过期规划；可查询个人已确认规划并打开真实任务。不预测工期。 |
| 助手项目操作 | 顶部岑宁集中提供项目操作、任务拆分和创建项目。支持自然语言创建项目/任务、分配或清空团队成员负责人、调整字段/状态/依赖；确认前复核权限和相关版本，重复确认返回原结果，未知提交结果可查询。编程 Agent 派发建议进入代码工作区单独授权启动。 |
| 智能体独立对话 | 从“智能体 → 开始对话”进入指定助手的项目管理对话，使用它自己的模型与行为配置。工作项目可另选，确认创建项目后可继续管理新项目任务；写入逐次预览确认，已确认记录按账号、智能体和工作项目隔离，响应丢失后可查询恢复。当前项目最近12条消息用于指代理解，未确认聊天仅保留在本页。 |
| 进度与工期情景 | 记录任务初始估算与剩余人时，设置项目每天总产能和周工作日。显式计算共享产能串行日期及分钟偏移，另给最长依赖链的理论工作日下界；缺输入、阻塞未解除或取消前置时只列缺口，不预测完成日期。任务修改后旧情景隐藏，需重新计算。 |
| 项目分析 | 项目页可显式生成只读分析，读取当前项目描述、阶段、里程碑、任务、依赖及最多5条授权资料片段；使用当前个人助手所选模型，展示进展、缺口、风险与建议和可展开依据。生成期间数据或权限变化会拒绝返回结果；不修改项目、不保存分析历史。 |
| 助手与 Skills | 左侧“智能体”页统一创建、切换和配置当前项目的个人助手，每个用户在项目内最多保存20个，独立设置名称、头像、行为说明、模型和启用技能。支持 SKILL.md、ZIP 和公开 GitHub 链接预览/导入；技能作为指导，不自动授予脚本或命令执行权限。知识问答和编程任务记录实际使用的配置。 |
| 桌面代码工作区 | GitHub 身份登录与独立仓库授权、仓库选择/克隆/本地关联、文件树与搜索、Monaco 编辑、多标签草稿和差异审阅；源码架构说明与节点图支持文件引用、方向关系、推断标记及缩放。架构图是限量源码的模型静态解读。 |
| 编程 Agent | 真实读写文件、执行命令和测试，保留配置快照与本机运行记录；每次任务使用独立分支/worktree，支持同项目及跨项目并行、排队、前置运行、重叠提示和取消。命令逐条确认，验证完成后可本地提交、推送和创建 PR；成果不自动合并。 |
| 交互终端 | Windows ConPTY/PowerShell，开发环境 Bash PTY；支持中文、ANSI 颜色、Ctrl+C、尺寸调整、切页重连和进程清理。终端作用于项目原目录，Agent 使用独立工作区；均以当前系统用户权限运行，工作目录不是系统安全沙箱。 |
| Worker | 独立 Worker 已进入知识摄取核心链路；Python Worker 通过 PostgreSQL 持久化任务完成受限归档、解析、切分、Embedding 与原子索引发布，并对 Office/ZIP/PDF 预检安全、中文句读切分与瞬态故障恢复做了加固。 |
| 飞书单文档连接 | 前端来源入口本轮暂时撤下，剩余接入与验收移入二次开发。已有实现支持管理员在 Web 登记来源并显式确认项目共享，可手动或每 5 分钟至一周同步、查看记录、停用和恢复。快照保存后仍需等待索引 ready；明确的上游撤权/删除在下次检查后隐藏旧内容。完整门禁和响应式浏览器验收已通过；指定测试文档的真实读取、同步、新版索引及项目只读权限已通过隔离副本验收。实际上游撤权/删除仍待验收。 |
| Windows桌面验证版 | 当前用户安装器、同目录手动更新与旧文件清理、保留数据的卸载；运行时管理随包 PostgreSQL（SCRAM-SHA-256 认证）/API/本地文件存储/后台任务，无需 Docker，并具备备份恢复路径与压缩包安全校验。支持最多20个回答模型、默认模型及独立1024维知识索引配置，凭据由同用户DPAPI保护。缺失系统组件的补装已实现，干净系统联合验收待完成；安装包尚未签名。 |
| 基础设施 | 核心开发链路使用 PostgreSQL 16/pgvector 与 S3 兼容 MinIO；Redis、正式 Compose/Helm 部署和 OpenTelemetry 仍在规划。 |
| 延后 | 飞书桌面接入及剩余真实验收（二次开发）、布局偏好持久化、成员级产能、长期记忆、跨系统工具编排、其他连接器、签名及自动更新；正式生产部署与其他平台原生交付仍在后续任务。 |

## Windows 测试版下载

Windows x64 用户可从 [v0.1.1 测试版发布页](https://github.com/orange11-forever/Cairn/releases/tag/v0.1.1-test) 下载 `Cairn-0.1.1-Windows-x64-test.exe` 和 `SHA256SUMS.txt`。安装前请按[测试版说明](docs/releases/v0.1.1.md)核对文件。v0.1.0 已于 2026-10-30 撤回。

登录后创建或选择项目，在任务、知识、代码和智能体工作区之间切换。模型连接和备份恢复位于「账户 → 设置」，桌面版还提供「AI / API 配置」入口。回答模型与 1024 维 Embedding 服务分别配置，API Key 由用户在安全配置窗口填写。

完整安装、更新与数据说明见[桌面使用说明](apps/desktop/README.md)，旧版验收范围和限制见[历史发布说明](docs/releases/v0.1.0.md)。

## 使用统一助手与编程工作区

1. 打开顶部岑宁，在「创建项目」描述名称和用途，例如“创建一个叫发布验收的项目，用于跟进测试和发布准备”。检查预览后确认；没有项目时也能使用。
2. 进入项目，在「拆分任务」生成并确认规划，或在「项目操作」提出一个具体修改。分配团队成员会核对该成员的项目访问权限；重名或目标不明确时要求补充说明。
3. 若要让编程 Agent 执行已有任务，可提出“把验证加法任务交给 Agent A”。核对建议后进入代码工作区，确认仓库、目标 Agent、模型和任务内容，勾选写入授权再开始。来源任务版本变化时须重新生成建议。
4. 在运行记录中逐条批准命令、查看输出和差异，必要时停止。完成后单独审阅本地提交、推送和 PR；Agent 成功不自动改变人工负责人或项目任务状态。

知识问答仍位于知识工作台，使用项目授权资料和引用。项目操作面板与编程任务均显示实际执行状态；生成建议本身不会开始执行。详细使用与边界见 [编程 Agent 与并行工作区](apps/desktop/CODING.md)。

需要与指定智能体管理项目时，从左侧“智能体”选择助手并点击“开始对话”。先确认当前工作项目，再描述创建项目或任务调整；创建成功后会继续在新项目中操作。刷新后可查询已确认记录，未确认聊天不跨会话保存。

## 下一阶段：测试版试用与二次开发

- 一期独立智能体对话、真实服务、原生窗口与本机安装/卸载验收已完成，完整门禁各阶段及修复后的定向检查通过。干净 Windows 的依赖补装留待后续试装反馈。
- 飞书桌面身份/来源授权、统一 HTTPS 服务、应用配置及上游撤权/删除验收纳入二次开发，不作为本轮验收或发布前置条件。前端暂撤飞书登录、绑定和知识页来源入口，保留已有实现与数据；后续沿用普通安装者直接授权、服务端保管应用密钥的方向。
- 更长上下文、跨会话对话恢复和用户可查看、纠正、删除的长期记忆纳入二次开发；布局偏好保存和其他平台继续按需求推进。

完整方向见 [项目助手、项目分析与路线节点图](docs/assistant-project-analysis-direction.md)。

## 账号登录方式

原生邮箱密码注册默认开启，直接创建个人账号与个人空间，成功后使用密码登录。邮箱不验证归属、不发送注册或找回邮件；已有账号不会被覆盖。可通过 `CAIRN_REGISTRATION_ENABLED=false` 关闭注册。详见 [邮箱注册](docs/native-registration.md)。

现有账号实现支持 GitHub 和飞书首次授权在最终确认时注册独立个人账号及个人组织，邮箱可为空，也支持已有 Cairn 账号显式绑定第三方身份。账号归属使用已验证的提供方稳定身份，不按相同邮箱或名称合并，也不自动加入已有组织。
两家首次注册、绑定和再次登录已完成真实授权验收；飞书前端入口本轮暂时撤下，接入配置与剩余验收移入二次开发。部署者仍需配置自己的应用凭证和固定回调地址；功能默认关闭，配置步骤见 [OAuth 登录说明](docs/oauth-login.md)。飞书身份登录与资料来源接入分别配置，登录授权不自动授予文档读取权限。

## 多模型问答与飞书接入

项目知识页已提供私有多轮问答和模型选择。默认模型协议由 `ANSWER_PROTOCOL` 配置，模型 ID、端点和密钥分别由 `ANSWER_MODEL`、`ANSWER_BASE_URL` 和 `ANSWER_API_KEY` 配置：

| 协议 | 接入目标 |
|---|---|
| `openai-compatible`（默认） | DeepSeek、Qwen、Kimi、GLM，以及支持 Chat Completions 的 GPT 模型或兼容服务 |
| `openai-responses` | GPT Responses |
| `anthropic` | Claude Messages |
| `gemini` | Gemini GenerateContent |

可通过 `ANSWER_MODELS` 配置多个服务端模型，再在“助手与技能”中选择并保存；还可新建和切换多个个人项目助手，各自保留名称、行为说明、模型和启用技能。端点和密钥不会下发到浏览器；配置步骤见 [API 模型选择说明](apps/api/README.md#对话模型选择与配置)。具体模型必须支持相应的结构化 JSON 输出。自动化验收使用确定性本地 Provider 和协议测试；另已完成 DeepSeek Responses 的小规模真实调用，覆盖带引用回答、流式返回和软件内项目分析。其他模型与真实资料索引仍须分别验收；更换模型时需验证目标模型的实际能力。配置与 API 边界见 [API 说明](apps/api/README.md)。

在项目知识工作台打开“助手与技能”，可新建或选择助手，编辑配置并保存。外部技能先预览、确认导入，再勾选启用并保存，发送前从“使用技能”选择本轮技能。导入目录在个人项目内共享，各助手的启用列表独立，技能不会增加项目访问权限。

每段会话最多50轮；刷新可恢复已保存对话，切换助手保留当前会话和历史。Responses 的临时段落标记“尚未保存”，仅最终成功才保存整轮；其他协议返回完整回答。停止或响应丢失后通过“重新读取会话”确认结果，不自动重发。模型被移除时明确提示不可用，旧回答保留原助手和模型记录。

Stage 3B 首个切片为 Worker 包中的飞书新版文档读取客户端：自建应用凭证获取与缓存、指定文档的标题/版本/纯文本读取、有界响应、版本变化检测和安全失败分类。它是内部接入基础；项目知识页的管理员入口可登记并同步单个文档。前后版本检查不能保证飞书服务端原子快照。

Stage 3B 来源登记 API 接续读取基础：组织 owner/admin 可以登记飞书文档来源、绑定项目、分页查看并幂等停用。登记必须显式声明 `accessPolicy=project_members`，确认允许向有项目读取权限的成员共享；仅保存部署凭证引用，API 不接收密钥。`configured` 表示登记成功，不表示凭证已经验证或文档已经同步。来源变更、审计和项目 Outbox 在同一事务提交。

Worker 现可从唯一可选部署变量 `CAIRN_FEISHU_CREDENTIALS_JSON` 按组织 UUID 与不透明 `credentialRef` 精确解析凭证，并按次创建隔离的读取客户端；缺失配置不影响现有上传 Worker。已有知识内容读取、搜索、问答、重试、删除和索引发布会按当前 `project_members` 来源状态重新授权：停用后新请求立即不可见，索引发布与停用通过来源行锁串行化。解析器本身不授予权限；手动和周期同步、管理界面及明确的上游拒绝传播已通过本地模拟飞书验收，指定测试文档已通过隔离副本真实验收；实际上游撤权/删除仍待验收。使用方式见 [API 来源管理说明](apps/api/README.md#stage-3b-飞书项目来源登记)与 [Worker 说明](apps/worker/README.md)，范围与验收要求见[来源登记设计](docs/stage-3b-feishu-sources-design.md)、[凭证解析设计](docs/stage-3b-feishu-credentials-design.md)和[飞书读取基础设计](docs/stage-3b-feishu-reader-design.md)。

管理员还可通过来源同步端点手动排队单文档快照；`completed` 表示快照和资源版本已持久化且索引任务已排队，内容须待既有索引任务发布后可检索。同步按 revision/hash 幂等，拒绝复活软删除资源和发布较旧飞书 revision。管理界面与周期同步已通过本地模拟验收；不提供 webhook，因此上游变化只能在下次检查时被发现。

飞书接入配置与历史验收范围见[来源管理与周期同步验收](docs/stage-3b-feishu-completion-acceptance.md)。

## 项目与任务 API

`GET /api/v1/projects/{project_id}/task-graph` 返回同一项目锁下读取的完整任务、依赖、阶段与里程碑快照，要求项目 READ 权限。上限为1000个任务、5000条依赖及各500个阶段/里程碑；超过上限整体返回 `422 project_graph_too_large`，不返回部分图。响应包含读取时间及项目修订号；节点不携带任务长描述。列表和图中的对象 ID 一致，详情与编辑复用已有任务端点。图提供显式刷新，其他窗口的变化不会被误称为实时同步。

所有端点都从受保护会话解析 `CurrentIdentity`。其中的组织是租户权威；客户端请求体不接受可信 `org_id`、创建者或 actor 字段。项目详情与任务读写对缺失或跨租户资源返回 `404 not_found`，隐藏普通资源的存在性。事件查询采用单独的非泄露语义：

- `events` 查询不存在的项目 ID：返回 `200` 空 `text/event-stream`，不泄露项目是否存在；
- `events` 查询跨租户项目 ID：返回 `200` 空 `text/event-stream`，同样不泄露项目是否存在。

| 操作 | 端点 | 已交付语义 |
|---|---|---|
| 创建、分页列出项目 | `POST /api/v1/projects`、`GET /api/v1/projects` | 创建项目；使用稳定不透明游标读取当前组织项目 |
| 自然语言创建项目 | `POST /api/v1/project-creations/preview`、`POST /api/v1/project-creations`、`GET /api/v1/project-creations/{operation_id}` | 只读预览、明确确认、同编号重放与个人结果查询；重新检查组织成员权限 |
| 助手项目操作 | `POST /api/v1/projects/{project_id}/operation-preview`、`POST/GET .../operations`、`GET .../operations/{operation_id}` | 确认后执行有限任务变更；编程派发仅生成建议，须由桌面编程入口单独授权启动 |
| 读取项目 | `GET /api/v1/projects/{project_id}` | 仅返回当前组织中的项目 |
| 阶段创建、列表与编辑 | `POST /api/v1/projects/{project_id}/stages`、`GET /api/v1/projects/{project_id}/stages`、`PATCH /api/v1/projects/{project_id}/stages/{stage_id}` | 非负排序位置，项目与对象修订保护，按项目分页 |
| 里程碑创建、列表与编辑 | `POST /api/v1/projects/{project_id}/milestones`、`GET /api/v1/projects/{project_id}/milestones`、`PATCH /api/v1/projects/{project_id}/milestones/{milestone_id}` | 阶段、说明、验收标准和截止时间；绑定任务不允许被隐式移动 |
| 创建、分页列出任务 | `POST /api/v1/projects/{project_id}/tasks`、`GET /api/v1/projects/{project_id}/tasks` | 创建任务；在项目内使用稳定不透明游标分页 |
| 转换任务状态 | `PATCH /api/v1/tasks/{task_id}/status` | 由服务端状态机校验转换，不接受任意状态跳转 |
| 任务详情与编辑 | `GET/PATCH /api/v1/tasks/{task_id}` | 修订号防止覆盖更新；编辑标题、描述、负责人、优先级、截止时间与验收标准 |
| 负责人候选 | `GET /api/v1/projects/{project_id}/assignees` | 按项目 READ 权限过滤当前组织启用成员，分页且不公开邮箱 |
| 任务依赖管理 | `GET /api/v1/tasks/{task_id}/dependencies`、`POST /api/v1/tasks/{task_id}/dependencies`、`DELETE /api/v1/tasks/{task_id}/dependencies/{dependency_id}` | 分页查看、添加和删除前置依赖；修订保护与同项目无环校验 |
| 查询项目事件 | `GET /api/v1/projects/{project_id}/events` | 按当前组织和项目 aggregate 过滤，返回一次最多 100 条、随后结束的 SSE 批次；不存在或跨租户 ID 均为空 `200` |
| 列出组织成员 | `GET /api/v1/organizations/{organization_id}/memberships` | `owner` 与 `admin` 可使用稳定游标分页读取当前组织成员 |
| 更新成员角色 | `PATCH /api/v1/organizations/{organization_id}/memberships/{membership_id}` | 按角色矩阵更新成员；最后一名 `owner` 不能被降级 |
| 列出项目 ACL | `GET /api/v1/projects/{project_id}/acl` | 需要项目 `manage` 权限；只列出当前有效条目 |
| 设置项目 ACL | `PUT /api/v1/projects/{project_id}/acl/{principal_type}/{principal_id}` | 幂等设置 `read`、`write` 或 `manage` |
| 撤销项目 ACL | `DELETE /api/v1/projects/{project_id}/acl/{principal_type}/{principal_id}` | 幂等撤销当前有效条目并保留历史行 |

项目任务界面支持通用项目创建、阶段与里程碑管理、任务归组、详情编辑和依赖管理；冲突保留草稿，提交成功而刷新失败单独提示并阻止重复创建或陈旧版本写入。详见[项目结构](docs/project-structure.md)和[任务编辑与依赖](docs/task-editing.md)。列表与真实节点图可切换，编辑复用已有详情；图布局自由编辑及工期预测仍在后续范围。只读分析、规划预览、确认应用及个人已确认规划查询继续可用。

`Project` 是阶段 2 的聚合根：任务创建、状态变化和依赖边都以所属项目作为 Outbox aggregate，项目事件查询也按组织与项目共同隔离。项目与任务列表的 `limit` 为 1–100，默认 50；响应通过 `nextCursor` 续页。

## 组织 RBAC 与项目 ACL

项目权限按 `read < write < manage` 递增：`write` 包含 `read`，`manage` 包含两者。创建项目时会授予当前组织 `read` 和创建者用户 `manage`；其他有效的 `org`、`role`、`user` ACL 取最高权限。角色矩阵如下：

| 组织角色 | 项目与成员能力 |
|---|---|
| `owner` | 对当前组织所有项目隐式拥有 `manage`；可创建项目、列出成员并更新任意成员角色 |
| `admin` | 对当前组织所有项目隐式拥有 `manage`；可创建项目、列出成员，只能在 `member` 与 `viewer` 之间切换角色 |
| `member` | 可创建项目；对其他项目仅拥有匹配 ACL 授予的权限，不能管理成员角色 |
| `viewer` | 不能创建项目；ACL 即使授予 `write` 或 `manage`，有效权限上限仍为 `read`，不能管理成员角色 |

项目详情、任务读写和 ACL 操作对不存在、跨组织或权限不足的项目统一返回 `404 not_found`，避免暴露项目存在性。成员列表对当前组织中无管理权的 `member`/`viewer` 返回 `403 forbidden`；跨组织或不可见的成员目标返回 `404 not_found`。降级最后一名所有者返回 `409 last_owner_required`。

Cookie 会话下的成员 `PATCH` 与 ACL `PUT`/`DELETE` 都要求合法 Origin 和会话绑定的 `X-CSRF-Token`。实际角色或 ACL 变化会把业务变更、追加式审计记录和 Outbox 事件放在同一事务提交；重复设置相同值和撤销不存在的 ACL 是无副作用的幂等成功，不新增审计或 Outbox 事件。

## 知识摄取、资源与搜索 API

项目授权边界内提供上传批次状态、资源列表/详情、全文读取、失败版本重试、软删除、下载重定向、切片引用上下文和项目范围混合搜索。知识资源的不存在、跨组织和权限不足统一使用不泄露的 `404 not_found`；所有变更端点和搜索 `POST` 在 Cookie 会话下都要求合法 Origin 和 `X-CSRF-Token`。下载会重新授权，然后返回指向短时效对象 URL 的 `307`。全文读取在存储 I/O 前后复核活跃用户、成员权限、来源与版本；引用通过 `version_id` 和 `chunk_id` 固定位置。

| 操作 | 端点 |
|---|---|
| 创建上传批次 | `POST /api/v1/projects/{project_id}/knowledge/uploads` |
| 确认单个直传对象 | `POST /api/v1/projects/{project_id}/knowledge/uploads/{upload_id}/complete` |
| 查询批次处理状态 | `GET /api/v1/projects/{project_id}/knowledge/batches/{batch_id}` |
| 分页列出知识资源 | `GET /api/v1/projects/{project_id}/knowledge/resources` |
| 读取资源与最新版本 | `GET /api/v1/projects/{project_id}/knowledge/resources/{resource_id}` |
| 读取授权全文与引用定位 | `GET /api/v1/projects/{project_id}/knowledge/resources/{resource_id}/content` |
| 重试可重试的失败版本 | `POST /api/v1/projects/{project_id}/knowledge/resources/{resource_id}/versions/{version_id}/retry` |
| 软删除资源 | `DELETE /api/v1/projects/{project_id}/knowledge/resources/{resource_id}` |
| 重新授权并下载 | `GET /api/v1/projects/{project_id}/knowledge/resources/{resource_id}/download` |
| 读取命中切片及前后文 | `GET /api/v1/projects/{project_id}/knowledge/resources/{resource_id}/chunks/{chunk_id}` |
| 权限过滤的关键词/向量混合搜索 | `POST /api/v1/projects/{project_id}/knowledge/search` |
| 生成带核验引用的单轮回答 | `POST /api/v1/projects/{project_id}/knowledge/answers` |
| 创建、列出和读取私有会话 | `POST/GET .../knowledge/conversations`、`GET .../knowledge/conversations/{conversation_id}` |
| 追加完整回答或流式回答 | `POST .../knowledge/conversations/{conversation_id}/turns`、`POST .../knowledge/conversations/{conversation_id}/turns/stream` |
| 模型清单与当前助手配置 | `GET .../knowledge/answer-model`、`GET/PUT .../knowledge/assistant-settings` |
| 个人助手列表、新建与选择 | `GET/POST .../knowledge/assistants`、`POST .../knowledge/assistants/{assistant_id}/select` |
| 技能目录、预览和导入 | `GET .../knowledge/skills`、`POST .../knowledge/skills/preview`、`POST .../knowledge/skills/import` |

表中省略的共同前缀为 `/api/v1/projects/{project_id}`。会话和助手由组织、项目、当前用户共同限定私有范围，创建与修改沿用 Cookie/Origin/CSRF 保护。

## 显式延后

- React Flow/ELK 路线节点图、拖拽 Kanban 和时间线可视化延后；
- Outbox worker 发布、长连接重连 SSE、Redis fan-out、评论、通知和跨系统任务编排延后；
- 群组、邀请和成员移除未实现；ACL 管理 UI 与成员管理 UI 未实现；
- Bearer/OIDC、周期性资源详情轮询、其他连接器和完整模型 Provider 策略层延后。知识摄取、项目搜索和单轮生成式回答已交付；私有多轮问答和全文引用定位也已交付。飞书指定测试文档的真实同步、索引与项目读权限已通过隔离副本验收，实际上游撤权/删除仍待验收。

## 核心能力

| 能力 | 目标 |
|---|---|
| 企业智能搜索 | 从文档、代码、项目、任务、Agent 运行与产物中统一检索，并提供权限过滤和可追溯引用 |
| 项目与任务管理 | 使用阶段、里程碑、任务 DAG、依赖和验收标准规划并跟踪研发项目 |
| Agent 协作 | 将任务分配给人员、内置 Agent 或外部 Agent，统一管理运行、审批、预算与产物 |
| 实时进度 | 查看节点状态、日志、成本、阻塞关系和执行历史，并支持取消、恢复与重试 |
| 可视化产出 | 从结构化任务、依赖、代码和事件数据生成流程图、路线图与项目报告 |
| 多模型与跨平台 | 统一接入多种云端或内网模型，并覆盖 Web、桌面、移动端、VS Code 与 CLI |

## 技术栈

<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/react/react-original.svg" width="42" height="42" alt="React" title="React" />
  &nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/typescript/typescript-original.svg" width="42" height="42" alt="TypeScript" title="TypeScript" />
  &nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/vitejs/vitejs-original.svg" width="42" height="42" alt="Vite" title="Vite" />
  &nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/tauri/tauri-original.svg" width="42" height="42" alt="Tauri" title="Tauri" />
  &nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/python/python-original.svg" width="42" height="42" alt="Python" title="Python" />
  &nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/fastapi/fastapi-original.svg" width="42" height="42" alt="FastAPI" title="FastAPI" />
  &nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/postgresql/postgresql-original.svg" width="42" height="42" alt="PostgreSQL" title="PostgreSQL" />
  &nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/redis/redis-original.svg" width="42" height="42" alt="Redis" title="Redis" />
  &nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/docker/docker-original.svg" width="42" height="42" alt="Docker" title="Docker" />
  &nbsp;
  <img src="https://cdn.jsdelivr.net/gh/devicons/devicon@v2.17.0/icons/kubernetes/kubernetes-original.svg" width="42" height="42" alt="Kubernetes" title="Kubernetes" />
</p>

为避免把路线图写成已完成功能，下表区分当前原型已经使用的技术与目标架构中的规划技术。

| 领域 | 技术选择 | 状态 |
|---|---|---|
| Web | React 19、TypeScript 5、Vite 7、Zod | 当前已使用 |
| Web 数据与图形 | React Router、TanStack Query、React Flow、ELK.js、Mermaid | Router/Query 当前已使用；其余规划 |
| 代码与终端 | Monaco Editor、xterm.js、Windows ConPTY / POSIX PTY | 当前已使用 |
| Windows 桌面 | WinForms、WebView2、随包 Python/PostgreSQL | 当前验证版已使用 |
| 其他桌面与移动 | Tauri、React Native、Expo | 规划 |
| API | Python 3.12、FastAPI、Pydantic Settings、Uvicorn | 当前已使用 |
| API 数据访问 | SQLAlchemy 2、Alembic | 当前已使用 |
| 数据与文件 | PostgreSQL、pgvector、Redis、S3/MinIO | PostgreSQL 16/pgvector 与 S3 兼容 MinIO 当前已使用；Redis 规划 |
| 后台摄取 | Python Worker、PostgreSQL 持久化任务、结构化解析与切分 | 当前已使用 |
| 工作流与 Agent | Python 编程任务执行器、Git worktree；Temporal、LangGraph | 本机编程执行与队列当前已使用；通用工作流引擎规划 |
| 模型接入 | 四协议问答适配器（OpenAI Compatible / Responses / Anthropic / Gemini）、OpenAI 兼容 Embedding；LiteLLM Gateway 与 Cairn 模型策略层 | 四协议问答与 1024 维 Embedding 当前已使用；完整策略层规划 |
| 实时与可观测 | Transactional Outbox、SSE、OpenTelemetry | Outbox 与有界 SSE 查询当前已使用；OpenTelemetry 规划 |
| 部署 | Local Web、Docker Compose、Kubernetes/Helm | Docker Compose 当前用于核心开发；正式部署规划 |
| 测试与工具 | pnpm、Vitest、Testing Library、Playwright；uv、pytest、Ruff、Pyright | 当前已使用 |

## 架构

当前实现、目标组件、安全不变量与阶段路线见 [公开架构说明](docs/architecture.md)。文档中的“当前已交付”和“规划”状态是功能边界，不应互相替代。

## 项目结构

以下目录树只列出公开维护的源码、测试与工程入口，不包含私有文档、依赖缓存和构建产物。

```text
Cairn
├── apps/
│   ├── api/                  # FastAPI 工程基线
│   │   ├── src/cairn_api/    # API 应用、配置、中间件与错误契约
│   │   └── tests/            # pytest 测试
│   ├── desktop/              # Windows 原生窗口、随包运行时与安装器
│   ├── web/                  # React/Vite Web 原型
│   │   ├── scripts/          # Web 测试、构建与浏览器验收脚本
│   │   ├── src/              # 页面、组件、查询、会话与数据契约
│   │   ├── styles/           # 全局样式
│   │   └── tests/            # Node 契约测试与 React 组件测试
│   └── worker/               # 知识摄取 Worker、解析器、切分、Embedding 与索引
├── packages/
│   └── sdk/                  # 从 FastAPI OpenAPI 生成的身份、项目任务与知识客户端
├── assets/brand/             # Cairn 品牌图片
├── deploy/compose/           # PostgreSQL/pgvector 与 MinIO 核心开发基础设施
├── scripts/                  # 跨 package 的任务编排与进程工具
├── package.json              # 根命令与 Node.js 工程约束
├── pnpm-workspace.yaml       # pnpm workspace 定义
├── pyproject.toml            # Python workspace 与工具配置
└── uv.lock                   # Python 依赖锁文件
```

## 最终部署形式

正式 Local Web、单服务器私有部署和 Kubernetes 私有部署将共享同一套 API、数据库迁移和应用镜像。当前核心开发链路已有真实 API、PostgreSQL/pgvector、MinIO、独立 Worker 和 Web；项目与项目知识操作连接真实 API，正式部署能力仍在建设中。

| 形式 | 默认入口 | 定位 |
|---|---|---|
| Local Web | `http://127.0.0.1:8080` | 本机一条命令启动真实 Web、API 和持久化依赖 |
| Docker Compose | 企业域名或内网地址 | 中小企业单服务器私有部署 |
| Kubernetes/Helm | 企业 Ingress 或网关 | 集群、高可用和外部基础设施接入 |
| 隔离网络 | 内网地址 | Compose/Helm 配合私有镜像仓库、内网模型和离线安装包 |

## 当前核心开发

环境要求：Node.js 22+、pnpm 10+、Python 3.12+、uv 和已启动的 Docker Desktop。

首次安装并启动：

```bash
pnpm install
uv sync --all-packages --all-groups
pnpm infra:up
pnpm dev:core
```

`pnpm infra:up` 启动 PostgreSQL 16/pgvector 和 MinIO，并幂等初始化对象存储 bucket 与 CORS。`pnpm dev:core` 随后执行迁移、对象存储与活动 Embedding Profile 幂等初始化和演示种子，并托管本地假 Embedding、API、Worker 与 Web。Worker 也可独立调试：

```bash
pnpm worker:preflight
pnpm dev:worker
```

`pnpm worker:preflight` 只校验数据库、对象存储和当前 Embedding Profile/Provider 依赖；`pnpm dev:worker` 持续处理任务。调试一个当前可租用任务时使用 `pnpm worker:once`。

项目问答需配置前述 `ANSWER_*` 服务端变量；原生注册和第三方登录分别按对应文档配置。仅运行 `pnpm dev:web` 会启动 Web，完整上传、索引和资料读取请使用 `pnpm dev:core`。

从此前版本升级时，先配置目标 `DATABASE_URL` 并执行 `pnpm db:migrate`，再启动服务；当前迁移到 `0026_pgvector_hnsw_index`。`0013`–`0015`增加任务编辑与项目结构，`0016`–`0019`增加会话、技能、模型选择和多助手，`0020`保留历史账号流程数据，`0021`保存已确认规划与实体映射，`0022`保存个人已确认助手操作与执行结果，`0023`增加任务工作量与项目统一产能/周日历，`0024`保存个人助手头像，`0025`增加按组织分片的 Outbox 锁与高频查询复合索引，`0026`增加 1024 维 pgvector HNSW 向量索引。未知工作量保留为空；自然语言创建项目复用已有操作记录表。迁移保留既有数据，可能丢弃已保存业务数据的降级会被拒绝；`dev:core`也会执行升级迁移。

- 登录：`http://localhost:5500`
- 登录后进入 `/projects`；旧 `/documents` 和 `/ask` 书签重定向到项目工作台。
- Web：`http://localhost:5500`
- Identity API：`http://127.0.0.1:8080`

`pnpm dev:core` 会等待假 Embedding、API 和 Web 就绪，并把 Worker 或其他子进程的提前退出视为失败。演示身份只允许在开发或测试环境写入；生产环境会拒绝演示种子、示例 CSRF 密钥和不安全 Cookie。按 `Ctrl+C` 停止该命令会终止其托管的全部子进程，不删除 PostgreSQL 或 MinIO 开发卷；再次启动会复用已有数据。

若本机 5432 已被其他 PostgreSQL 占用，可让 `CAIRN_POSTGRES_PORT` 与 `DATABASE_URL` 同时改用同一个空闲端口；不要只改其中一项。

生产环境必须使用 HTTPS `APP_URL`/`CORS_ORIGINS`、安全 Cookie，并分别配置至少 32 字节且不能复用的 `CAIRN_CSRF_SECRET` 与 `CAIRN_AUTH_RATE_LIMIT_SECRET`。生产配置会拒绝示例密钥、默认开发 `DATABASE_URL`、默认 `EMBEDDING_API_KEY`、与其他密钥复用的 `CAIRN_SEARCH_AUDIT_SECRET`、HTTP Origin 和不安全 Cookie。只有直接连接且受信任的反向代理才能写入转发链；将其网段以逗号分隔配置到 `CAIRN_TRUSTED_PROXY_CIDRS`，并确保代理覆盖客户端提交的 `Forwarded`/`X-Forwarded-*` 请求头。

## 当前 API 基线

环境要求：Python 3.12+、uv。

独立调试 API 时可运行：

```bash
uv sync --all-packages --all-groups
pnpm dev:api
```

- API：`http://127.0.0.1:8080`
- 存活探针：`http://127.0.0.1:8080/health`
- 版本探针：`http://127.0.0.1:8080/api/v1`
- OpenAPI：`http://127.0.0.1:8080/docs`

API 现已提供 PostgreSQL 与对象存储 readiness、登录、会话恢复、注销、当前组织、项目任务、成员角色、项目 ACL 与上述知识资源和混合搜索接口。登录失败限制由 PostgreSQL 持久化：同一规范化邮箱在 15 分钟窗口内最多失败 5 次，同一来源 IP 最多失败 30 次，达到阈值后阻止 15 分钟；表中仅保存使用 `CAIRN_AUTH_RATE_LIMIT_SECRET` 生成的 HMAC 摘要，不保存明文邮箱或 IP。项目知识页真实上传使用 Identity API 与对象存储。

当前切片不包含 Bearer/OIDC、群组、邀请、成员移除、ACL/成员管理 UI、周期性资源详情轮询、其他连接器或完整 AI Provider 策略层。编程 Agent 与交互终端属于桌面本机工作区，普通 Web 部署不提供本地代码执行入口。

可按需清理过期或已撤销的认证状态：

```bash
pnpm auth:cleanup
```

该命令分批、幂等删除过期/已撤销会话、登录限流桶与过期的搜索/LLM 限流桶，保留有效会话、活动限流窗口和全部审计记录；数据库错误会返回非零退出码。

## 质量检查

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm test:worker
pnpm lint:worker
pnpm typecheck:worker
pnpm test:desktop
pnpm lint:desktop
pnpm typecheck:desktop
pnpm verify:fast
pnpm verify:core
pnpm verify
```

`pnpm verify:fast` 是无需 Docker 或浏览器的快速本地检查入口，覆盖全部静态检查、SDK 校验、API 构建及 Web/API/Worker/Desktop 单元测试；`pnpm verify:core` 会创建独立 Compose project 和临时 PostgreSQL/MinIO 卷（也支持通过 `CAIRN_VERIFY_CORE_MODE=integration|e2e` 分别只跑集成或浏览器 E2E 阶段），执行迁移、对象存储与活动 Embedding Profile 初始化、复用活动 MinIO 容器的签名对象烟雾测试、API/Worker 集成测试和 SDK 漂移检查，然后启动本地假 Embedding、API 与 Worker。Chromium 通过真实签名 PUT 上传中英文文本，等待 Worker 发布索引，再验证混合搜索、行号引用上下文和授权下载。最后一段验收继续验证生产构建和 HTTPS 反向代理后的 CORS、Cookie、CSRF 与可信来源 IP。临时证书、进程及 Compose project 会在成功、失败或信号中断后清理；该命令不会接触开发数据库和卷，也不使用外部 Provider 或真实密钥。

`pnpm verify` 是完整的跨 package 门禁：它覆盖 OpenAPI 生成 SDK 测试与漂移检查、Web、API、Worker、Desktop、Ruff、Pyright、发行包构建与最后的真实核心验证（CI 作业拆分、路径过滤与并行策略见 [CI 门禁说明](docs/ci.md)）。浏览器部分使用生产构建，覆盖登录、刷新恢复、组织显示、注销、兼容路由、360/768/1280 像素布局、亮暗主题、真实项目与项目知识导航、上传、搜索、全文与引用定位、长列表/表格引用、引用上下文、资源重试/删除、长内容换行、触摸目标、无横向溢出和品牌像素契约。Worker package 测试覆盖租约、归档、解析、切分、Embedding 与原子索引语义；真实核心验证覆盖 pgvector、MinIO 签名对象往返、Worker 摄取、项目范围混合搜索和知识 API/SDK 一致性。

也可以使用 `pnpm test:sdk`、`pnpm typecheck:sdk`、`pnpm check:sdk`、`pnpm test:web`、`pnpm test:api`、`pnpm typecheck:web`、`pnpm typecheck:api`、`pnpm test:worker`、`pnpm lint:worker`、`pnpm typecheck:worker`、`pnpm test:desktop`、`pnpm lint:desktop`、`pnpm typecheck:desktop`、`pnpm build:web` 和 `pnpm build:api` 分别检查单个 package 或生成契约。

## 开源许可证

Cairn 采用 [ISC License](LICENSE) 开源。
