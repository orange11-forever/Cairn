# Windows 桌面可行性样机

样机把现有 Cairn 界面装入 WinForms / WebView2 原生窗口，由应用管理独立的 PostgreSQL 18、pgvector、本地 API、文件存储与后台摄取任务。运行时无需 Docker、单独安装 Python/PostgreSQL 或配置 SMTP。当前仅验收 Windows x64；这不是已发布的跨平台安装包。

## 启动

运行 Windows 安装程序，选择独立的程序目录（默认 `%LOCALAPPDATA%\Programs\Cairn`），完成后从开始菜单启动 Cairn。Cairn 程序安装到当前用户目录；补装系统组件可能需要管理员授权。ZIP 运行包仍可完整解压后双击 `Cairn.exe`，但不包含安装器的组件补装流程。

当前随包 PostgreSQL 要求**程序目录完整路径只含 ASCII 字符**（英文、数字及符号，可以有空格）；安装器会提前拒绝中文等非 ASCII 程序路径。若 Windows 用户目录含非 ASCII 字符，请另选当前用户有写权限的 ASCII 路径。此限制也适用于 ZIP 的解压位置。项目数据目录可使用中文，与程序目录分开。

安装器会检测 .NET Framework 4.8+、Microsoft Edge WebView2 Runtime 和 Visual C++ v14 x64 运行库（至少 14.44.35207）。缺失时联网从微软下载，验证数字签名后安装并重新检测；已有符合版本的组件会直接跳过。.NET/Visual C++ 安装可能请求管理员授权。取消、下载失败、签名错误或安装后仍不可用会停止安装；组件要求重启时请保存工作、重启 Windows 后重新运行同一个安装包，不会自动重启。首次启动自动初始化数据库并执行迁移，随后显示注册/登录页。邮箱密码直接注册，不发送邮件。

手动更新时先正常关闭 Cairn，再运行新安装包并选择原安装目录。仅接受空目录或带本安装器标记的目录；ZIP 解压目录请另选空目录安装，原数据目录仍可通过 `--data` 使用。更新前建议登录后从「账户 → 设置 → 数据管理」备份。写入失败会明确报错，修复占用或权限后可重新安装；不承诺失败时自动回滚程序文件。

可从 Windows「已安装的应用」或程序目录的 `Uninstall.exe` 卸载。卸载不会移除共享的 .NET、WebView2 或 Visual C++ 运行库；根据累计安装归属记录清理当前与旧版程序文件，以及对应的Python缓存，不递归清空安装目录；项目、资料、模型配置、备份、用户代码和额外文件保留。运行中的 Cairn、被占用的可执行文件、目录联接或符号链接会阻止安装/卸载，安装器不结束其他 Python/PostgreSQL 进程。安装包尚未签名，也不包含自动更新。

默认数据目录为 `%LOCALAPPDATA%\Cairn\DesktopPrototype\data`，与程序文件分开。也可通过 `Cairn.exe --data "D:\Cairn data"` 指定目录。程序为该目录设置当前用户、SYSTEM 和管理员的访问权限，同一目录只允许一个实例运行。数据库和 API 只绑定 `127.0.0.1`，自动选择空闲端口。API 在既有账号会话外还要求每次启动生成的应用凭据，凭据通过父子进程管道交给原生窗口。

关闭窗口会先停 API 和后台任务，再让数据库正常退出。Windows Job Objects 管理整个进程树，强制结束后由 PostgreSQL 在下次启动恢复已提交数据。失败写入数据目录 `logs/runtime.log`，不会自动重置数据库。

## 备份与恢复

登录后的「账户 → 设置 → 数据管理」提供备份、恢复到新目录及打开数据目录。登录和注册页面不显示 API 配置或数据管理；启动失败时在失败页直接提供错误说明与原生恢复按钮（「重试启动」「AI / API 配置」「从备份恢复」「打开数据目录」）。备份先停服，生成带 SHA-256 清单的 `.cairn` 文件，再重新启动。恢复会校验内容并创建新目录，保留现有数据；默认启动方式会记住恢复位置，自定义启动仍以 `--data` 为准。已有备份文件和已有恢复目录均不会被覆盖。

备份是 Windows PostgreSQL 18 冷备份，包含账号、项目、资料及应用内部密钥，不包含AI模型凭据（`model-settings.dpapi`）、GitHub仓库凭据及本机目录关联（`workspace-settings.dpapi`）、代码仓库、浏览器缓存、日志或程序文件。恢复后需重新填写模型配置、授权GitHub并关联本地目录；已有索引仍须使用相同地址/模型。已有项目、索引与资料保留。仅导入自己信任的备份并妥善保管。异常退出后须先启动再正常关闭，才能备份。跨平台恢复与数据库大版本升级尚未支持。

## AI 模型设置

登录后，左侧主导航栏底部的「设置」按钮可直接打开「AI / API 配置」模型设置；也可从「账户 → 设置 → AI 服务 → AI / API 配置」进入，启动失败时亦可在失败页直接打开「AI / API 配置」。回答模型目录最多保存20个模型，每项独立设置显示名称、协议、服务基础地址、模型名称与API Key，并可选择默认模型。支持现有openai-compatible、openai-responses、anthropic和gemini协议。知识索引单独配置，可只配置其中一种用途，也可全部留空；应用不下载模型或管理OAuth。旧版单模型会保留稳定的default标识和原凭据，读取时不会改写旧文件，保存后升级为多模型格式。知识索引使用兼容`/embeddings`接口的基础地址、模型与API Key，固定1024维。云端和本机服务使用同一输入方式，无鉴权本机服务也须明确填写`local-no-auth`等非空占位值。

API Key输入框以密码方式显示，打开对话框不会读回或显示旧Key；留空按模型标识保留已保存的Key，新模型必须填写。删除回答模型并保存会清除该项凭据；原来选用它的助手会提示模型不可用，需要重新选择，不会自动改用其他模型。取消启用知识索引并保存会清除索引凭据；「清除全部模型配置」需要明确确认，保留项目、文件和已有索引。服务地址不能含用户名/密码、查询参数或片段。保存会安全停止服务、校验并加密写入，再正常重启；「已保存」只表示本机配置存在，不表示已联网或推理成功。「测试所选模型」会发送一次小请求，分别检查服务响应和实际调用结果，并报告HTTP状态、网络失败、格式错误或非1024维向量等原因；可能消耗少量服务额度。测试不保存配置；编辑后原测试结果失效。

模型凭据独立保存在数据目录的`model-settings.dpapi`，由Windows同用户DPAPI加密，沿用目录ACL和DataLock，通过临时文件和atomic replace保存，不改内部`settings.json`。Key仅经原生进程的UTF-8 stdin传给运行时，不放在命令行、环境变量、WebView、公共HTTP接口、状态元信息或日志。启动失败时（包括 `model-settings.dpapi` 损坏或恢复失败），原生恢复按钮（「AI / API 配置」「从备份恢复」「打开数据目录」「重试启动」）直接保持在失败页可用，可明确清除或重填损坏配置、从备份恢复、查看数据目录或重试启动；不会静默忽略损坏配置。默认备份不包含模型凭据，恢复后重新填写。

配置命令复用正常桌面数据库初始化/升级。保存索引配置前只启动随包PostgreSQL，在DataLock与profile排他事务内检查绑定；没有任何历史向量、ready版本或current版本时，允许首次绑定或修正填错的地址/模型。默认profile的固定ID、default-v1版本、1024维、cosine、切片和索引参数保持原样；provider_key保存规范化实际`/embeddings`地址的SHA-256指纹，不含Key。任何历史向量、ready版本或current版本存在后，只允许保持已绑定地址与模型并更换Key；改地址/模型在替换加密文件前拒绝，旧profile、凭据和业务数据保持。尚未绑定地址的旧default索引不能被新配置认领；额外或组织级profile、不兼容合同明确拒绝。缺凭据或清除配置不重写profile。

运行时的`model-status`仅返回安全模型目录、默认标识、地址/模型/协议、hasKey、corrupt与indexingPaused；`model-configure`与`model-test`从stdin接收JSON，不接受Key命令行参数。公开API和Web不提供凭据读写路由。原生对话框是正常设置入口，不要把真实Key写入终端历史或提交到仓库。

## 自定义助手

选择项目后，从左侧「智能体」进入独立管理页，统一新建、切换和配置个人助手，分别保存名称、头像、回答模型、行为说明与启用的Skills。知识工作台保留快捷配置，代码工作区使用同一批助手。头像可上传PNG、JPEG或WebP（最大4 MB），在本机居中裁为128×128 PNG后预览；保存助手配置后生效，可替换或移除。头像随项目数据库备份，名称或头像修改不会改变其他助手。

切换助手使用独立的未发送草稿和对话列表；历史回答保留当时的名称、实际模型、技能及配置修订号，头像按该回答所属助手的当前头像显示。修改配置影响后续回答。旧版未分组或混合助手对话通过「全部历史（含旧版）」读取，不能向其中追加另一助手的回答；请新建对话。代码工作区复用这些个人Agent配置，支持独立分支中的编程执行与多Agent并行，详见[编程使用说明](CODING.md)。

## 统一助手与工作区

每个智能体还提供独立的项目管理对话：在左侧「智能体」选择助手后点击「开始对话」，使用该助手的模型和行为说明。工作项目可单独切换，确认创建项目后可在同一对话继续创建、编辑和管理新项目任务。每次写入都需预览确认；已确认记录按账号、源智能体和工作项目保存，提交结果不明时先查询，避免重复执行。当前项目最近12条消息仅用于指代理解，未确认聊天只保留在本页；更长上下文、跨会话和长期记忆属于二次开发。

顶部岑宁提供「项目操作」「拆分任务」「创建项目」。没有项目时，也可描述项目名称和用途，核对预览后确认创建；同一个操作编号不会重复创建项目，提交结果不明时先查询结果。项目内支持任务创建、团队成员分配/清空、字段和状态调整及依赖维护。

要交给编程Agent执行已有任务，可在项目操作中指定任务和Agent。建议会显示真实目标，点击进入代码工作区后核对仓库、模型和任务内容，再勾选授权并开始。来源任务版本变化会拒绝过期派发；每条命令仍需单独批准，执行记录保留来源任务和配置。运行完成不自动改变人工负责人、任务状态或合并项目分支。

代码页的文件栏、Agent栏及编辑器/终端分隔线，知识页的对话/阅读/资料分隔线均可拖动调节。支持方向键、Shift加速、Home/End以及双击或Enter恢复默认。调整尺寸保留编辑器草稿和终端实例；尺寸暂不跨路由或重启保存。

## 当前限制

项目的代码工作台已包含仓库连接、Monaco编辑器、交互终端、多Agent编程执行及提交/推送/PR流程。架构解析提供受限源码预览、说明和模块关系图，是带文件引用的模型静态解读，不表示项目或测试已运行。详见[代码编辑](EDITOR.md)、[编程与终端](CODING.md)和[架构解析](ARCHITECTURE.md)。

桌面版通过「AI / API 配置」填写回答与知识索引服务。GitHub设备登录、仓库授权/关联/克隆，以及Cairn内部提交、推送和草稿PR已有真实账号与测试仓库验收；发布方仍需在构建时配置专用OAuth App Client ID，详见[GitHub配置与仓库关联](GITHUB.md)。飞书身份登录、文档来源授权和剩余真实验收纳入二次开发，不作为本轮验收或发布前置条件；共用前端暂撤飞书登录、绑定及知识页来源入口，已有实现与数据保留。未配置回答模型时，问答/分析/规划/助手操作生成不可用；项目、任务及历史读取继续可用。未配置索引时，索引任务暂停领取并保留queued，后台文件解包继续工作；已有资料可按关键词检索，响应明确标记keyword_fallback。旧failed上传仍沿现有手动重试入口恢复，不自动改为ready。DeepSeek已通过合成项目的新增聊天操作、编程派发及架构图验收；其他模型仍需核对实际连通与效果。样机不读取仓库 `.env` 或继承进程中的服务凭据，包括恢复的来源任务也不读取服务器飞书密钥。

新账号可在空工作区点击「创建第一个项目」，已有项目时可从顶部项目切换器进入新建页面，也可使用岑宁的自然语言创建入口。owner/admin/member可创建，viewer没有创建入口。节点图支持阶段分组、进展与依赖提示，编辑复用现有任务详情。

Windows x64 试用者可从 [v0.1.1 测试版发布页](https://github.com/orange11-forever/Cairn/releases/tag/v0.1.1-test) 下载安装包和 SHA-256 校验文件。原始历史安装包迁移与本机完整安装/卸载已完成验收；干净Windows依赖补装留待测试版试装反馈，签名及macOS/Linux原生交付仍在后续范围。本轮真实服务验收使用Windows运行时与浏览器界面，自动化浏览器的桌面桥为测试夹具。当前更新方式是关闭应用后手动运行安装包；缺少系统前置组件时由安装器联网补装，不承诺缺失组件情况下的离线安装。

2026-11-06已通过本机隔离安装、同目录更新和卸载的10项检查，覆盖原生窗口运行时拒绝维护，以及账号、任务、知识正文、1024维向量索引、模型配置、加密仓库关联和用户代码保留。安装基线是相同运行时配合测试用旧版本标识与不同README，用于验证安装器替换和数据保留；知识和向量以合成持久化夹具准备，不替代摄取或云端Embedding验收。本机已具备全部系统组件，因此这也不代表干净系统补装或真实历史版本迁移已通过。

2026-11-07使用原始v0.1.0发布安装包完成6项迁移检查：账号、项目、任务和助手保留，数据库从0023升级到0024，旧模型配置从v1按需保存为v2且无需重填Key，知识正文、1024维索引及用户代码保留。知识与向量仍使用合成持久化夹具，不据此声称云端Embedding验收通过。

随后补齐卸载残留清理，4项真实安装器复验通过：旧版升级后的3个过时资源及989个已归属Python缓存被移除，锁定旧文件时明确拒绝卸载并保留归属/注册信息，解除占用后可重试；未知文件、用户扩展的缓存、额外数据和联接目标保留。全新安装并启动后再卸载，程序目录完整移除，应用数据与既有默认数据保持不变。依赖准备的取消、重启、失败和签名拒绝使用替换系统安装边界的Windows测试验证，未卸载宿主机共享组件。

## 运行依赖范围

| 依赖 | 交付方式 |
| --- | --- |
| Python 3.13、Python 包及扩展 | 随包提供，不使用用户安装的 Python |
| PostgreSQL 18、pgvector | 随包提供独立实例，不需要另装数据库 |
| .NET Framework 4.8+、WebView2、Visual C++ v14 x64 | 检测后下载缺失项，校验微软签名后安装 |
| Git for Windows MinGit 2.56.0.windows.4 | 随包提供，支持本地关联和GitHub克隆 |
| Docker、Node.js、SMTP | 正常使用桌面版不需要安装或配置 |
| AI 回答与 1024 维 Embedding 服务 | 用户填写服务地址、模型与 Key，不随包提供模型 |

随 PostgreSQL 二进制带入的可选 Perl/Tcl 扩展不在 Cairn 的运行路径中，不要求用户安装这些语言。打包前检查 WebView2 DLL、Python 运行文件、数据库工具和 pgvector 扩展是否完整；安装后的隔离启动验证需覆盖实际加载的 Python 扩展和数据库扩展。

组件部署依据：[WebView2 分发指南](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)、[.NET Framework 部署指南](https://learn.microsoft.com/en-us/dotnet/framework/deployment/deployment-guide-for-developers)、[Visual C++ 运行库](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist)。

## 开发构建

构建环境为 WSL + Windows，需要已有 Windows PostgreSQL 18 开发文件、Visual Studio C++ 工具链/Roslyn，以及仓库的 Node/pnpm/uv。构建只复制 PostgreSQL 的 `bin/lib/share` 与许可证，不复制或修改现有数据库。可用 `--postgres`、`--vcvars` 指定构建工具位置。

将以下官方材料下载到 `.superpowers/desktop-downloads/`，并核对 SHA-256：

| 文件 | 来源 | SHA-256 |
| --- | --- | --- |
| `python-3.13.17-embed-amd64.zip` | [Python](https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip) | `9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38` |
| `pgvector-0.8.7.zip` | [pgvector](https://github.com/pgvector/pgvector/archive/refs/tags/v0.8.7.zip) | `7b3b8188a5cc0aa96db3c8f3fca1e78a8a612c46545065490c76448705c6b29e` |
| `webview2-1.0.4258.31.zip` | [Microsoft WebView2](https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4258.31/microsoft.web.webview2.1.0.4258.31.nupkg) | `56f7f4b8bf9aee4b8efefbbdd4f67d5f74ebd1b100ed0806da71bf76af481aa9` |
| `MinGit-2.56.0.4-64-bit.zip` | [Git for Windows](https://github.com/git-for-windows/git/releases/download/v2.56.0.windows.4/MinGit-2.56.0.4-64-bit.zip) | `e3bf78351fe777fba47ddee5950082f8a98bb0f02604fdc7ba3ee2cb68ffa877` |

```bash
mkdir -p .superpowers/desktop-build
uv export --frozen --package cairn-api --package cairn-worker --no-dev --no-emit-workspace --format requirements-txt --output-file .superpowers/desktop-build/requirements.txt
uv pip install --python-platform x86_64-pc-windows-msvc --python-version 3.13 --only-binary :all: --target .superpowers/desktop-build/python-libs --require-hashes -r .superpowers/desktop-build/requirements.txt
python3 apps/desktop/tools/build_windows.py --output /mnt/c/path/to/cairn-bundle --github-client-id PUBLIC_CLIENT_ID
```

输出目录须在 Windows 本地磁盘。已完成一次构建后，修改自身代码可加 `--code-only` 复用第三方运行文件。前端使用同源 API；不能仅拷贝 `Cairn.exe`，须保留整个目录。

使用官方 NSIS 3.13 Unicode 编译器包装现有运行包（构建不下载依赖、不读取数据目录）：

```bash
python3 apps/desktop/tools/build_installer.py --bundle /mnt/c/path/to/Cairn --output output/desktop/Cairn-0.1.1-Windows-x64-test.exe --makensis /mnt/c/path/to/nsis-3.13/makensis.exe --version 0.1.1
```

构建同时生成逐文件 SHA-256 清单。安装器拒绝把数据配置、模型凭据、链接或 Windows 大小写冲突文件纳入负载；程序目录中的 `.cairn-install.marker` 与 `.cairn-owned.ini` 用于确认安装及文件归属，请保留。

## 验证

```bash
PYTHONPATH=apps/desktop/src .venv/bin/python -m pytest apps/desktop/tests/test_object_store.py apps/desktop/tests/test_runtime_boundary.py -q
```

在 Windows 使用包内 Python 执行真实闭环（`--work` 须为不存在的新目录）：

```powershell
.\python\python.exe C:\repo\apps\desktop\tests\windows_smoke.py --bundle C:\path\to\cairn-bundle --work C:\Temp\cairn-desktop-proof
```

验证实际启动数据库、创建账号和任务、上传及解包文件，并检查访问隔离、端口冲突、正常退出、强制结束、数据持久化、备份恢复与文件字节一致性。不启动假模型，不修改原有 PostgreSQL 数据。另在实际机器验收原生窗口、注册登录、工作区、数据菜单和关闭行为。

实现参考：[WebView2 WinForms](https://learn.microsoft.com/en-us/microsoft-edge/webview2/get-started/winforms)、[Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)、[PostgreSQL initdb](https://www.postgresql.org/docs/18/app-initdb.html)。


桌面模型边界的Linux测试与Windows专项：

```bash
PYTHONPATH=apps/desktop/src .venv/bin/python -m pytest apps/desktop/tests/test_model_settings.py apps/desktop/tests/test_model_catalog.py apps/desktop/tests/test_model_probe.py -q
PYTHONPATH=apps/desktop/src CAIRN_TEST_DATABASE_URL='<隔离的postgresql+psycopg测试库cairn_test>' .venv/bin/python -m pytest apps/desktop/tests/integration/test_model_binding.py -q
```

```powershell
.\python\python.exe -X utf8 C:\repo\apps\desktop\tests\windows_model_config.py --bundle C:\path\to\Cairn --work C:\Temp\cairn-model-proof-new
```

Windows专项只使用合成Key和新数据目录，验证真实DPAPI/UTF-8 CLI、绑定拒绝保留旧凭据、备份恢复保留profile及缺凭据时不领取索引任务。原生对话框密码遮挡、键盘操作和中文模型保存另由实际窗口验收；此脚本不调用真实外部模型。
