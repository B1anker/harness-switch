# harness-switch

[![npm version](https://img.shields.io/npm/v/%40seaveyon%2Fharness-switch.svg)](https://www.npmjs.com/package/@seaveyon/harness-switch)

[English](./README.md) | 简体中文

**harness-switch** 是用于切换 **Claude Code**、**Claude Desktop**、**Codex**、**Kimi Code**、**Pi** 与 **DeepSeek Harness (DSH)** API 配置的本地控制面。把它运行在这些工具所在的电脑上，在浏览器中选择已保存的配置档案并激活即可。

它直接写入工具自己的原生配置文件，不是代理、不接收模型流量，也不需要执行 `source` 来让配置生效。

## 能力概览

| 能力 | 说明 |
|---|---|
| 一套档案覆盖多种 provider 或使用场景 | 在一个界面切换 Base URL、密钥、模型和工具专属选项。 |
| 安全写入原生文件 | 每次激活都会校验、事务化写入、创建备份，并支持撤销。 |
| 复用凭据 | 在供应商库保存一次密钥，多个配置档案可共同引用。 |
| 导入、导出与同步 | 接管已有配置、在机器间迁移加密包，或在 Unix 用户间复制配置。 |
| 诊断 | 对比当前激活档案与 live 文件，发现漂移后可重新应用或采纳现场修改。 |

## 兼容性

| 项目 | 支持 |
|---|---|
| 操作系统 | macOS、Windows、Linux |
| 运行时 | Node.js >= 22 或 Bun >= 1.2 |
| 浏览器访问 | 默认在同一台机器打开 `http://127.0.0.1:8787` |
| 远程访问 | 可选 SSH 隧道，或自行配置安全的反向代理 |
| 本地多用户 | Unix-like 主机；Windows 管理启动服务的账号 |

## 快速开始

使用任意习惯的包执行器启动：

```bash
npx -y @seaveyon/harness-switch@latest
pnpm dlx @seaveyon/harness-switch@latest
bunx @seaveyon/harness-switch@latest
```

安装了 `pnpx` 的环境也可以使用 `pnpx @seaveyon/harness-switch@latest`。也可以全局安装：

```bash
npm install -g @seaveyon/harness-switch
# pnpm add -g @seaveyon/harness-switch
# bun add -g @seaveyon/harness-switch
harness-switch
```

命令默认启动后台守护进程并监听 `127.0.0.1:8787`，同时输出自动生成的 Web 密码所在路径。接着：

1. 在同一台机器的浏览器打开 [http://127.0.0.1:8787](http://127.0.0.1:8787)。
2. 使用生成的密码登录。
3. 为一个 Harness 新建配置档案并点击**激活**。

使用 `harness-switch status` 可查看地址、日志、数据目录和密码文件路径。macOS 与 Linux 的默认密码文件为：

```bash
cat ~/.harness-switch/web_password
```

Windows 上默认位于 `%USERPROFILE%\.harness-switch\web_password`，在 PowerShell 中读取：

```powershell
Get-Content "$env:USERPROFILE\.harness-switch\web_password"
```

### 访问远程机器

SSH 只是可选访问方式。当 harness-switch 运行在远程或无图形界面主机时，请保持回环绑定，再转发端口：

```bash
ssh -N -L 8787:127.0.0.1:8787 user@your-server
```

然后在本地浏览器打开 <http://127.0.0.1:8787>。使用 `harness-switch status`、`stop`、`server` 可查看状态、停止服务或改以前台模式运行。

### 界面语言

Web 界面支持简体中文和英语。可以通过登录页或 Dashboard 顶栏的语言按钮进行切换；默认保持简体中文，选择结果会保存在浏览器中，后续访问会自动沿用。该设置只影响 Web 界面，不会改变配置档案数据或生成的原生配置文件。

## 切换工具配置

在 Web 界面中为每个 Harness 创建一个或多个配置。一个配置包含显示名称、API Base URL、API Key、模型、备注，以及该 Harness 需要的其他字段。点击 **激活** 即可让某个配置生效。

激活时会直接写入各个工具自己的配置文件。改动只作用于 harness-switch 所在的机器，无法改变另一台机器上已在运行的工具。

| Harness | 写入的文件 | 写入模式 | 生效时机 |
|---|---|---|---|
| Claude Desktop | `Claude-3p/claude_desktop_config.json` 和 `configLibrary/`；模型需要本机转发时另写 `hsw-gateway/` | 替换 | 切换后完全退出并重新打开 Claude Desktop |
| Claude Code | `~/.claude/settings.json`（`env` 块） | 替换 | 立即生效；Claude Code 会重新读取该文件，且其 `env` 值优先于继承来的 shell 变量 |
| Codex | `$CODEX_HOME/config.toml`，仅在选择该认证模式时额外写 `auth.json` | 替换 | 下次启动 `codex` |
| Kimi Code | `$KIMI_CODE_HOME/config.toml`（`~/.kimi-code`） | 追加 | 下次启动 `kimi` |
| Pi | `~/.pi/agent/models.json` 和 `settings.json` | 追加 | 下次启动 `pi` |
| DeepSeek Harness | `$DSH_HOME/settings.yaml` 和 `.credentials.yaml`（`~/.dsh`） | 追加 | 热加载；默认值对新会话生效 |

**替换模式** 表示该文件只保存一个 provider，因此激活会直接替换它。**追加模式** 表示该文件保存多个 provider 以及一个指向当前项的指针，因此激活只移动这个指针，不会动你手写的其他 provider。

各 Harness 的注意事项：

- **Claude Desktop** 使用 Anthropic Messages 网关。接入 Kimi、GLM、DeepSeek 或 GPT 时填写上游的原始模型 ID。需要兼容模型 ID 时，harness-switch 会在桌面端自己的配置目录旁写入 `Claude-3p/hsw-gateway/`，用一个轻量本机网关完成映射。这个网关由 Claude Desktop 通过自己的凭据助手按需拉起，桌面端退出后自行回收，因此无需保持 harness-switch 服务运行。上游需支持 Anthropic Messages，也可以填写上游已提供的兼容别名进行直连。要恢复 Claude 账号登录，请选择 **切回官方**并重开桌面端。
- **Claude Code** 默认使用 `ANTHROPIC_AUTH_TOKEN`，这是大多数第三方中转服务的要求。若使用官方 API，请把配置切换为 `ANTHROPIC_API_KEY`。
- **Codex** 默认把 token 以 `experimental_bearer_token` 的形式写入 `config.toml`。另一种写 `auth.json` 的方式会覆盖你的 ChatGPT 登录缓存，因此需要显式选择；无论选哪种，原有的 `auth.json` 都会先被备份。
- **Kimi Code**（`~/.kimi-code`）与 Kimi CLI（`~/.kimi`）是两个不同的产品，尽管两者都提供 `kimi` 命令。本项目针对的是 Kimi Code，它完全不从 shell 读取凭据。它的配置是"多 provider 共存 + 一个指针"，因此切回官方登录只会把 `default_model` 指回 `/login` 写入的托管 provider——所有第三方条目都原样保留，供下次切换直接复用；`credentials/` 下的 OAuth 缓存也不会被改动。如果 `config.toml` 里没有托管条目（即从未完成过 `/login`），切换会被拒绝并提示先在终端登录一次。
- **Pi**（`@earendil-works/pi-coding-agent`）会在 `models.json` 中注册一个自定义 provider，并通过 `defaultProvider` / `defaultModel` 让 `settings.json` 指向它。API Key 必须位于该 provider 条目中（或 `auth.json`），否则 Pi 会显示 "No models available" 并要求 `/login`。运行时的 `--model` 参数仍可覆盖默认模型。切回官方登录只会在 `defaultProvider` 指向自定义 provider 时摘掉这个指针，`models.json` 里的条目全部保留；`auth.json` 只读不写，里面没有任何 `/login` 凭据时切换会被拒绝。
- **DeepSeek Harness** 会注册一个自定义的 `llm-pi-ai` provider，把 API Key 存入它单独的凭据文档，并更新 `agent-default-model`。已有会话会保持各自选定的路由，新建会话则使用已激活的配置。

`~/.harness-switch/env.sh` 只是 Codex 使用环境变量认证模式时的兼容层：

```bash
source ~/.harness-switch/env.sh
```

Windows 上激活时还会生成供 PowerShell 使用的 `~/.harness-switch/env.ps1`：

```powershell
. "$env:USERPROFILE\.harness-switch\env.ps1"
```

`env.sh` 在 Windows 上仍保留给 Git Bash 与 WSL 使用。两个文件都无法改写已经运行的 shell。

请注意：

- 写入 TOML 会经过「解析 — 重新序列化」，因此 `config.toml` 中的注释和排版会丢失。YAML 和 JSON 会保留注释与键顺序。
- 它无法改写一个已经运行的 shell 的环境变量。

### 进阶：接管原始文件

表单未暴露的任何字段，都可以在配置的 **高级：原始配置** 区域直接编辑文件原文来设置。一旦编辑过，该文件就会依据你的文本生成，而不再依据表单字段，直到你选择 **恢复为自动生成**。无法被解析回来的内容会在落盘前被拒绝。

## 安全地保留与恢复改动

每次写入前，各目标文件的原有内容都会被快照到 `~/.harness-switch/backups/`，保留最近 10 份。备份面板可以原样恢复某个快照，注释也一并保留。快照绝不会与实际配置文件放在同一目录，因为像 Claude Code 这类工具会扫描自己的配置目录。

一次写入要么完整生效，要么完全不生效：内容会先经过校验，中途失败则恢复到先前状态 —— 原本不存在的文件会被删除，而不是留下一个空文件。恢复走同一套保证，并且在覆盖 live 文件之前先给它们单独存一份快照，方便撤销这次恢复。

备份目录位于被管理用户自己的 Home 下，所以在以 root 运行时，该账号本身能改写自己的 manifest。因此 manifest 里的任何内容都不会被当作写入目标：它只记录 Harness 与目标键，实际路径在恢复时由该 Harness 的适配器重新解析，快照文件名必须是备份目录内的普通文件。任何解析后落在该用户可管理目录之外的路径 —— 例如把 `~/.claude` 指向别处的软链 —— 一律拒绝读写。

从某个配置切走时，会先把实际文件的内容读回该配置的记录，因此你直接在 CLI 工具里做过的修改不会在下次切换时丢失。

### 中断写入后的恢复

进程内的 `try/catch` 只能处理抛出的异常；断电、SIGKILL、OOM 或升级重启时它根本没机会运行，原生配置、配置档案和「当前激活」记录就可能停在互相矛盾的状态。

因此每次写入原生配置前，都会先在 `~/.harness-switch/journal/` 落一条记录，并随操作推进状态：

```
PREPARED → APPLYING → METADATA_COMMITTED → COMMITTED
                              ↘ ROLLED_BACK / DEGRADED
```

服务启动时会扫描每个可管理用户的记录并收尾。分界点是 `METADATA_COMMITTED`：到这一步为止该操作想改的东西已经全部落盘，所以它会被向前推进为 `COMMITTED`，而不是回滚一次用户看到已经成功的切换；停在 `APPLYING` 的则可能只写了一半，会整体回滚。回滚本身失败时记为 `DEGRADED` 并在界面上标出，等人工处理。

激活时写 `active.json` 已被纳入同一个事务，所以配置文件和「当前激活」的记录不会再各说各话。每条记录就是一张收据，包含变更的文件、备份编号、目标用户和当时的状态；每个 Harness 右侧栏的 **操作记录** 可以查看并一键撤销 —— 撤销会把原生文件和 `active.json` 一起退回操作前，而不只是恢复几个文件。撤销本身也会先做一次快照。备份被轮换掉之后，对应收据会自动标为不可撤销。

`HSW_JOURNAL_RETAIN` 控制保留的记录条数，默认 50。

## 接管与迁移配置

### 导入已有配置

如果你在装 harness-switch 之前就手工配好了这些工具，顶栏的 **导入已有配置** 可以把它们接管过来，不必重新录一遍。

扫描会列出能从各工具原生配置中读取的 provider。Claude Desktop 仅显示由 harness-switch 管理的网关条目；模型经本机网关转发时该条目不含凭据，不会列出。additive 模式的工具（Codex、Kimi Code、Pi、DeepSeek Harness）配了几个就列几个，并标出当前正在使用的那个；Claude Code 只有一份路由，因此至多一条。凭据不会随扫描结果返回，界面上只显示掩码；导入时由服务端重新从磁盘读取，明文始终不经过浏览器。

每条候选可以单独决定存成独立配置，还是把凭据抽进供应商库再引用；如果库里已经有一模一样的凭据，界面会直接提示复用而不是新建。同名配置默认跳过，需要显式勾选才覆盖。有些 provider 从环境变量读凭据（例如 Codex 的 `env_key` 模式），磁盘上没有可读的 key，这类候选需要你手动补一个。

**扫描和导入都不会改动工具本身的配置文件。** 导入只写 harness-switch 自己的配置档案和供应商库；要真正生效，还需要你手动激活一次。配置文件存在但无法解析时，该工具会被整体跳过并说明原因，而不是猜测其内容。

### 迁移配置到另一台机器

使用顶栏的 **导入 / 导出** 可以生成一个 `.hsw-backup` 文件，其中包含全部 Harness 配置、供应商库凭据与 endpoint、API Key、原始文件覆盖内容以及当前的激活选择。该包用你自己设定的迁移密码加密，因此不依赖源机器的 `aes-256-gcm.key`。

在目标机器上选择该文件并输入迁移密码。界面会在写入任何内容之前展示配置、凭据数量和同名配置冲突。导入默认保留目标机器上的配置；覆盖需要显式选择。供应商库条目始终以独立副本恢复，绝不覆盖目标机器已有凭据；若 ID 冲突，系统会生成新的导入 ID，并让被导入的配置引用该副本。是否恢复导出时的激活状态是可选的。

Codex 官方登录缓存（`$CODEX_HOME/auth.json`）可能包含在导出包内。只有在包内与目标机器的 JSON 内容确实不同时，导入界面才会提示迁移并要求二次确认；内容一致时不会重复提示或写入。

请将迁移密码与备份包分开保管。它无法从导出文件中还原。

### 通过供应商库复用密钥

**供应商库**（顶栏的「供应商与密钥」）让一个 API Key 只保存一次，并挂在一个具名条目下，条目下可含多个具名 endpoint（每个一个 Base URL），使用与 `profiles.json` 相同的 AES-256-GCM 密钥加密。某个配置可以引用供应商库条目，而不再自带密钥：

- 供应商库拥有凭据；配置里保留一份物化缓存，因此现有读取方（迁移导出、`active.json`、环境变量文件）无需改动仍能工作。
- 轮换供应商库密钥或 endpoint 时，所有**已激活**且引用该条目的配置会被重新应用，live 文件立即跟上；失败以 warnings 报告。
- 仍被配置引用的条目无法删除（HTTP `409`）。
- 在配置表单里把「连接方式」切到「仅此配置独立填写」并保存即可解除引用；缓存的密钥会作为该配置自己的内联密钥保留。
- 新建配置默认「复用 / 存入供应商库」：选一个已有供应商，或就地填写一次，供应商会随配置一起存入；需要一次性地址时再切到「仅此配置独立填写」。带内联密钥的旧配置可在弹窗里点「提取为共享供应商」，由服务端解密、转存并关联，明文不经过浏览器。
- 模板编辑器的每个渠道也能「+ 新建供应商…」，保存后当前渠道立即用上它。

## 验证与修复配置

### 连通性测试与模型目录

每个「凭据 + Base URL」相遇的地方都有**测试连接**按钮：配置表单（未保存的草稿值）、供应商库条目（用已存密钥测试任一 endpoint），以及 Doctor 的 `--probe`。服务端发起一个轻量的 `GET {base}/v1/models` 请求——404 时回退到 `{base}/models`，同时携带 `Authorization: Bearer` 与 Anthropic 风格的请求头，因此 OpenAI 与 Anthropic 两种形态的中转都能识别。

结果包含延迟和一个可翻译的稳定错误码（如 `probe.timeout`、`probe.unauthorized`），而不是原始报错。探测成功时还会返回端点的**模型目录**，自动填入配置表单中模型输入框的下拉列表——不用再等到 CLI 报错才发现模型名拼错。凭据本身绝不出现在任何响应里；草稿密钥由服务端直接测试，无需先保存。

### 检查配置漂移

仪表盘 **诊断** 面板会一并展示「激活配置会渲染出的内容」与磁盘上实际文件的对比；JSON/TOML/YAML 按解析后的值比较，因此仅键顺序变化的重新渲染不会误报为漂移。每个文件的状态为：

- `in-sync` — 磁盘与配置将写入的内容一致；
- `drifted` — 磁盘与配置将写入的内容不同；
- `missing` — 文件还不存在；
- `invalid` — live 文件无法解析；
- `unknown` — 该工具当前未激活任何配置（官方登录的 `text` 文件无法校验）。

每个 Harness 提供两种修复动作：

- **重新应用**：按激活配置重写 live 文件，沿用「写前备份 + 全有或全无回滚」。
- **采纳现场配置**：把 live 文件内容读回配置记录（与切走前回填同一路径）。当配置存在手动 override 时拒绝执行；工具自身无法解析的内容也绝不会被采纳。

### 运行诊断

**诊断** 在每个 Harness 的右侧栏中按工具单独运行：对以 CLI 交付的工具检查可执行文件是否在 `PATH` 中（`install`；DeepSeek Harness 这类 Web 服务部署会跳过此项）、每个目标文件是否存在且可读可写（`files`，配置文件持有凭据且 group/other 可读时给出 warning）、文件能否解析（`parse`）、live 状态是否与激活配置漂移（`drift`）。另有全局的版本更新检查，报告是否有新版本可用（`updatedAvailable`）。

传入 `--probe` 会为每个 Harness 追加一项检查：对激活配置的端点发起真实请求。可达时报告 `ok` 并附带延迟与模型数量；超时、凭据被拒等失败报告为 `error`，因为工具自身也会同样失败。没有激活配置的 Harness 以 `unknown` 跳过。所有 Harness 的探测并发执行。

CLI 会额外追加一项服务自身无法完成的检查（`shellEnv`）。工具从启动它的终端读取配置，因此 `.zshrc` 里残留的 `ANTHROPIC_BASE_URL`，或 Codex `env_key` 配置依赖而终端从未导出的变量，都会让一次正确的切换看起来没有生效。`harness-switch doctor` 会在当前 shell 中查找各生效配置依赖的变量，并只把找到的值的 SHA-256 摘要发给服务；报告只给出变量名以及一致、不同、不受管理或缺失的结论，绝不包含值本身。这类结果都是 warning，不会触发 `--strict`。

## 管理本地 Unix 用户

这是面向 Unix-like 主机的可选多用户能力。Windows 上，harness-switch 管理启动它的那个账号。

Dashboard 顶栏右侧的账户菜单可以在 `root`、`alice` 等本地登录用户之间切换，也集中提供退出登录操作。每个用户使用自己 Home 下独立的配置档案、供应商库、加密密钥、激活状态和备份；切换用户本身不会写入 Harness 文件，只有显式激活配置才会写入。

“同步用户配置”可以把另一个用户的配置和它引用的供应商库凭据一次性复制到当前用户。同步时密钥只在服务端解密，并使用目标用户的本地密钥重新加密；激活状态、备份和原生配置文件不会复制。同名配置默认跳过，也可以显式选择覆盖。

来源用户的 Codex 官方登录缓存（`auth.json`）是唯一可选的例外。只有源、目标 JSON 内容确实不同时才会显示迁移选项，并需要再次确认。覆盖前会备份目标缓存，新文件归目标用户所有且权限为 `0600`。

跨用户写入必须具备目标 Home 的权限。要同时管理 `root` 和普通用户，通常需要以 root 运行 harness-switch；新建文件和目录会设置为目标用户的 UID/GID。此时 Web 密码等同于管理所有已开放用户配置的权限，因此务必保持回环监听并使用 SSH 隧道。可用 `HSW_USERS=root,alice` 限制界面中允许管理的账号。

## 用 CLI 自动化

CLI 通过已运行的本地守护进程调用与 Web 界面相同的认证 HTTP API。使用数据命令前需先启动一次守护进程。任何命令都可以加上 `--start-daemon`，在本地服务没有响应时先把它拉起；该选项默认关闭，并且在 `HSW_URL` 指向别处时不会生效。`help` 和 `version` 无需连接服务。数据命令支持 `--json`（或 `-j`），便于脚本化：

```bash
harness-switch list                          # Harness、激活配置与配置数量
harness-switch profiles [claude]             # 无密钥的配置列表，可按 Harness 过滤
harness-switch create claude main \
  --base-url https://api.example.com/v1 \
  --model claude-sonnet-4-5 \
  --api-key-env ANTHROPIC_TOKEN              # 避免密钥进入 shell 历史
harness-switch providers                     # 供应商库条目
harness-switch doctor                        # 只读诊断
harness-switch doctor --strict --harness claude  # 有 error 检查时退出码为 1
harness-switch plan claude main              # 激活将写入的原生文件精确内容
harness-switch run claude opus -- --resume <session-id>  # 单终端隔离启动
harness-switch run codex glm --shared-sessions  # 隔离配置，共享原生会话历史
harness-switch activate claude main --yes    # 激活一个配置
harness-switch official claude --yes         # 恢复工具自身的官方登录
harness-switch delete claude old --yes        # 只能删除未激活配置
harness-switch users                         # 可管理的本地 Unix 用户
harness-switch list --user alice             # 查看 alice 的独立配置
harness-switch activate codex main --user alice --yes
harness-switch sync --from root --to alice   # 一次性复制；同名项默认跳过
harness-switch sync --from root --to alice --overwrite
harness-switch scan                          # 列出各工具磁盘上已有的 provider
harness-switch import codex:alpha --name 主力  # 存成配置；不改动工具本身
harness-switch import claude:claude --vault  # 把凭据抽进供应商库再引用
harness-switch operations                    # 操作收据，最新在前
harness-switch undo <operation-id>           # 撤销一次完整操作
```

`plan <harness> <profile>` 会输出完整渲染内容，其中可能包含 API Key。修改类命令在 TTY 中会询问确认，在非交互式终端（CI）中必须加 `--yes`。建议使用 `--api-key-env VAR`，不要把密钥直接放入 shell 历史或进程参数。完整命令说明见 `harness-switch help`。`HSW_URL` 可选择非默认本地服务地址；`HSW_DATA_DIR` 告诉 CLI 去哪里读取 `web_password`。

`run <harness> <profile> -- [args]` 支持 Claude Code、Codex、Kimi Code 和 Pi，只影响本次子进程，不改 active 指针或全局原生配置。Claude 使用独立 `--settings`；其他工具使用私有 Home。默认启动也会把原生 sessions 和恢复所需的状态索引链接回原目录，因此临时配置目录退出后删除，会话和用量仍保留并可恢复。`--shared-sessions` 额外为 Codex 链接归档和 history，并持久保留私有启动目录；Codex 的 SQLite 状态统一由 `CODEX_SQLITE_HOME` 指向原生状态目录。分隔符 `--` 后的参数原样交给原生工具。

JSON 错误会尽可能保留 HTTP 状态码和稳定的服务端错误码。每次 CLI 调用退出前都会注销自己的临时 API Session，因此长期自动化不会让持久化的 Web Session 表不断增长。

## 安全性

服务默认仅监听回环地址。请 **不要** 把管理端口直接暴露到公网。请使用 SSH 端口转发，或配合额外访问控制的 TLS 反向代理。

API Key 以 AES-256-GCM 加密保存在 `~/.harness-switch/profiles.json` 中；本机加密密钥位于 `~/.harness-switch/aes-256-gcm.key`。在 POSIX 系统上，这些文件、生成的密码以及 `env.sh` 的权限均为 `0600`。Windows 没有 POSIX 权限位（`env.ps1` 同样如此），这些文件继承用户配置目录的 ACL，请确保该目录只对你的账户开放。写入 Harness 自身的配置文件时会保留其原有权限，新建文件则以 `0600` 起始。

Web 会话保存在 `~/.harness-switch/sessions.json`（同样是 `0600`），因此重启服务不会让你退出登录。会话按空闲窗口过期（`HSW_SESSION_TTL_HOURS`，默认 48 小时）：连续 48 小时没有已登录的请求才失效，期间任何已登录请求都会把有效期再次延长。文件中只保存每个会话 token 的 SHA-256 摘要，所以它无法被当作 cookie 重放；同时整张会话表绑定了签发它的那个密码的指纹：替换 `web_password` 会使所有既有会话失效。

有两处会有意地向已认证的会话暴露密钥：原始配置预览，以及生成的文件本身 —— 它们必须包含凭据才有意义。配置列表则从不回显密钥。

这可以防止配置存储中的明文意外泄露，但不能替代主机层面的防护，例如磁盘加密和一个安全的 Unix 账户。

## 环境变量

| 变量 | 默认值 | 用途 |
|---|---:|---|
| `HOST` | `127.0.0.1` | 绑定地址。使用 SSH 隧道时请保持默认值。 |
| `PORT` | `8787` | 监听端口。 |
| `HSW_URL` | `http://127.0.0.1:$PORT` | 需要调用 API 的 CLI 命令所连接的服务地址。 |
| `HSW_DATA_DIR` | `~/.harness-switch` | 管理端以及启动服务用户的数据目录；其他用户使用各自 Home 下的 `.harness-switch`。 |
| `HSW_HOME_DIR` | `$HOME` | 启动服务用户的 Home 覆盖值，主要用于测试和容器部署。 |
| `HSW_USERS` | 自动发现 | 逗号分隔的本地用户名允许名单，例如 `root,alice`。启动服务的用户始终可管理。 |
| `HSW_UPDATE_CHECK` | `1` | 设为 `0` 可跳过 npm registry 更新检测；本地开发命令会自动设置。 |
| `HSW_SESSION_TTL_HOURS` | `48` | Web 登录的空闲窗口（小时）：连续这么久没有已登录请求才会过期，期间任何已登录请求都会续期。会话可以跨服务重启保留。 |
| `HSW_BACKUP_RETAIN` | `10` | 保留的快照数量。 |
| `HSW_JOURNAL_RETAIN` | `50` | 保留的操作收据数量。 |
| `HSW_PUBLIC_DIR` | 自动 | 可选，覆盖前端构建产物目录。 |
| `HSW_DESKTOP_GATEWAY_PORT` | `18788` | 写入 `Claude-3p/hsw-gateway/` 的 Claude Desktop 本机网关所使用的回环端口。激活配置时读取，仅当端口被其他程序占用时才需要修改。 |

定位各工具配置时，会遵循它们自己的覆盖变量：`CLAUDE_DESKTOP_3P_HOME`、`CODEX_HOME`、`CODEX_SQLITE_HOME`、`KIMI_CODE_HOME` 和 `PI_CODING_AGENT_DIR`。

## HTTP API

界面是一个 React SPA。认证使用 HttpOnly 的 `hsw_session` cookie。

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/healthz` | 存活检查 |
| `POST` | `/api/auth/login` | `{ "password": "..." }` |
| `POST` | `/api/auth/logout` | 清除会话 cookie |
| `GET` | `/api/auth/session` | 未认证时返回 `401` |
| `GET` | `/api/users` | 可管理的本地用户和当前会话选中的用户 |
| `POST` | `/api/users/:username/select` | 为当前 Web 会话切换目标用户，不写 Harness 文件 |
| `POST` | `/api/users/sync/preview` | 预览从其他用户复制配置时的数量和冲突 |
| `POST` | `/api/users/sync` | 从其他用户复制配置和关联凭据；冲突策略为 `skip` 或 `overwrite` |
| `GET` | `/api/harnesses` | 集合，含嵌套的配置、表单字段定义和实际文件路径 |
| `GET` | `/api/harnesses/:id` | 单个 Harness |
| `POST` | `/api/harnesses/:id/profiles` | 创建 |
| `PATCH` | `/api/harnesses/:id/profiles/:name` | 更新；省略 `apiKey` 则保留已存密钥。当该配置处于激活状态时会重写实际文件 |
| `DELETE` | `/api/harnesses/:id/profiles/:name` | 删除；对已激活的配置返回 `409` |
| `GET` | `/api/harnesses/:id/profiles/:name/preview` | 将要写入的确切内容 |
| `POST` | `/api/harnesses/:id/profiles/:name/activate` | 写入原生配置，然后提交此次切换 |
| `POST` | `/api/harnesses/:id/profiles/:name/run` | 生成单终端隔离启动计划；可选 `{ "sharedSessions": true }`，不写全局配置 |
| `POST` | `/api/harnesses/:id/profiles/:name/probe` | 用已存凭据测试已存的 Base URL |
| `POST` | `/api/harnesses/:id/profiles/:name/extract-provider` | 把该配置的内联密钥转存为新的供应商条目，并让配置改为引用它；可选 `{ "providerName", "endpointKey" }`。明文只在服务端经手 |
| `POST` | `/api/harnesses/:id/official/activate` | 让支持的 Harness 恢复工具自身的官方登录 |
| `GET` | `/api/backups` | 快照列表，最新的在前 |
| `POST` | `/api/backups/:id/restore` | 原样恢复某个快照 |
| `POST` | `/api/transfer/export` | 生成一个用密码加密的可迁移备份包 |
| `POST` | `/api/transfer/preview` | 解密并报告配置数量与冲突，不写入任何内容 |
| `POST` | `/api/transfer/import` | 导入，冲突处理方式为 `skip` 或 `overwrite` |
| `GET` | `/api/providers` | 供应商库条目（不含密钥材料） |
| `POST` | `/api/providers` | 创建供应商库条目 |
| `PATCH` | `/api/providers/:id` | 更新；自动重新应用引用它的已激活配置 |
| `POST` | `/api/providers/:id/probe` | 测试已存密钥与某个 endpoint（`{ "endpoint": "key" }`，默认第一个） |
| `DELETE` | `/api/providers/:id` | 删除；仍被配置引用时返回 `409` |
| `POST` | `/api/probe` | 测试未保存的值：`{ "baseUrl", "apiKey" }` 或 `{ "baseUrl", "providerId" }`，不落盘 |
| `GET` | `/api/drift` | 每个 Harness 的漂移报告 |
| `POST` | `/api/drift/:harnessId/reapply` | 按激活配置重写 live 文件 |
| `POST` | `/api/drift/:harnessId/adopt` | 把 live 文件读回配置记录 |
| `GET` | `/api/doctor` | 只读诊断（`?probe=1` 会额外测试每个激活配置的端点） |
| `GET` | `/api/doctor/shell` | 需要 CLI 在其 shell 中查找的环境变量名（`?harness=claude` 可过滤） |
| `POST` | `/api/doctor/shell` | 用 shell 导出值的摘要与生效配置比对：`{ "shell": { "NAME": "<sha256>" } }`；值本身不会离开终端 |
| `GET` | `/api/scan` | 各工具磁盘上已有的 provider；只读，凭据以掩码返回 |
| `POST` | `/api/scan/import` | 把选中的候选存成配置或供应商库条目；不改动工具本身的配置 |
| `GET` | `/api/operations` | 操作收据，最新在前（`?harness=claude` 可按 Harness 过滤） |
| `GET` | `/api/operations/:id` | 单条收据 |
| `POST` | `/api/operations/:id/undo` | 把原生文件与「当前激活」一起退回该操作之前 |

所有 POST/PATCH 的请求体都会先经过一份共享的 Zod Schema（`packages/shared/src/schemas.ts`），前后端共用同一份定义。形状不合法的请求在写入存储之前就返回 `400`，并指明具体字段，而不是先落盘、直到下次激活时才报 `500`。请求体中未知的字段会被丢弃而非拒绝，因此旧版客户端仍可工作，同时不会有无法识别的内容进入存储。

## 后台守护进程（npx / pnpm / Bun）

发布的 CLI 默认以后台守护进程方式运行：命令立即返回，关闭终端后服务依然在跑；发布新版本后重新运行，会重启守护进程并切换到最新版本。

```bash
npx -y @seaveyon/harness-switch@latest             # 启动，或更新并重启守护进程
npx -y @seaveyon/harness-switch@latest status      # 查看 pid、地址、日志路径
npx -y @seaveyon/harness-switch@latest stop        # 停止守护进程
npx -y @seaveyon/harness-switch@latest server      # 改为前台运行
npx -y @seaveyon/harness-switch@latest list        # CLI 自动化（见上文）
```

也可以把 `npx -y` 替换为 `pnpm dlx`、`pnpx` 或 `bunx`。加上 `@latest` 可以让包执行器先获取最新发布版本；同一份可执行文件同时支持 Node.js 和 Bun，直接运行已安装构建产物时可使用 `node dist/harness-switch.js` 或 `bun dist/harness-switch.js`。

守护进程把 PID、实例身份和实际监听地址写入 `~/.harness-switch/daemon.pid`，把日志写入 `~/.harness-switch/daemon.log`（每次启动重新生成）。首次运行会创建 Web 登录密码 `~/.harness-switch/web_password`（权限 `0600`）；日志和 `harness-switch status` 只打印这个路径，不会打印密码本身。如果已有守护进程在运行，再次调用会先停掉旧进程再启动新进程，因此端口不会冲突，最新代码总是生效。

新进程只有通过 `/healthz` 检查后才会报告启动成功。记录的守护进程不健康时，`status` 返回非零退出码；`stop` 或更新在发送信号前会验证实例身份，避免陈旧 PID 被系统复用后误杀无关进程。

Dashboard 会轮询 npm registry：当有新版本发布时，版本徽标旁会出现一键**更新按钮**；Node.js 下内部执行 `npx -y`，Bun 下执行 `bun x`，新版本就绪后页面自动刷新。更新日志在 `~/.harness-switch/update.log`。

如果要在 systemd（或其他进程守护工具）下运行，请改用前台模式：

```ini
[Service]
Type=simple
ExecStart=/usr/local/bin/harness-switch server
Restart=on-failure
RestartSec=3
```

## 开发

这是一个 Bun workspace：

```text
apps/web      React + Zustand + shadcn/ui，使用 Rspack 构建
apps/server   Hono + VS Code 风格的依赖注入，以 @seaveyon/harness-switch 发布
packages/shared   共享的 TypeScript 类型
```

```bash
git clone <your-repository-url>
cd harness-switch
bun install
bun run test
bun run check
bun run dev:server
bun run dev:web
```

代码检查与格式化是分开的：**Oxlint** 负责诊断，**Biome** 负责格式化与 import 整理。

```bash
bun run lint
bun run lint:fix
bun run format
bun run format:check
bun run check
```

`bun install` 会安装一个 git `pre-commit` 钩子，用于运行 `bun run check` 和 `bun run test`。任一步骤失败都会阻止提交。手动执行同样的检查：

```bash
bun run precommit
```

生产构建（前端产物会被复制到 `apps/server/public`，随后打包 CLI）。`bun run start` 会启动守护进程；如需前台运行请用 `bun run start:foreground`：

```bash
bun run build
bun run start
bun run pack:check
```

前端开发服务器监听 `http://127.0.0.1:5173`，并把 `/api` 代理到 `8787` 上的后端。

## 发布

推送到 `main` 会触发 [semantic-release](https://semantic-release.gitbook.io/)。它会读取 conventional commits 并据此计算下一个版本号；版本提升只发生在构建工作区里，不会产生提交。tarball 先通过 Trusted Publishing 发布到 npm，**然后**才创建 `v*` 标签和 GitHub Release，因此发布失败不会留下没有对应 npm 版本的标签。标签和 Release 建在工作流检出的那个提交上——发布说明放在 GitHub Release 上，`CHANGELOG.md` 不再更新。如果版本已在 registry 上，只有当 npm 的 provenance 显示它来自同一个提交时才会复用；否则运行会直接失败，而不是给旧包打上指向新代码的标签。已经带有版本标签的提交重跑时进入续跑：版本和说明从本地标签重新推导，npm 来源重新校验，缺失的标签或 Release 会被补齐——即使 main 已经前进。被更新的 main 提交取代的运行会自己跳过，由更新的运行发布这些改动。来源校验防的是打错标签，不是恶意发布者——npm 的 attestation 在这里没有做密码学验证。

| 提交类型 | 版本变化 |
|---|---|
| `fix:` | patch（`0.1.0` → `0.1.1`） |
| `feat:` | minor（`0.1.0` → `0.2.0`） |
| `feat!:` / `BREAKING CHANGE:` | major（`0.2.0` → `1.0.0`） |
| `chore:` / `ci:` / `docs:` | 不发布 |

你也可以在 Actions 页手动运行 **Publish npm**（`workflow_dispatch`）。无需发布的提交会自动跳过。

## 许可证

[MIT](./LICENSE)
