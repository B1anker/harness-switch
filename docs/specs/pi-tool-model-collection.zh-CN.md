# Pi Tool Models 集合技术方案

## 目标与现状

在 Pi 工作台管理一份跨模板、连接和账号的模型集合。应用后，Pi 的 `/model` 可选择这些模型，`settings.json` 的启动指针可指向其中任意一个。保存草稿、预览、应用和撤销复用现有 Tool Models API。保留 Pi 普通档案、原生 `/login` 和原有配置迁移入口。

| 现有入口 | 实现与接入点 |
| --- | --- |
| `packages/shared/src/tool-models.ts`、`http/routes/tool-models.ts` | 集合工具枚举当前只接受 Kimi 和 DSH，草稿支持模板连接及普通档案来源。HTTP 路由已提供读取、保存、预览、应用。 |
| `services/tool-models.ts` | 当前按已应用记录找撤销项，再逐模型注册，最后调用 `adapter.render` 设置默认项。模板成员映射成虚拟档案，`collectionModelProfiles()` 读取草稿；默认指针和实际注册结果需要区分。已有会话绑定的预览、revision、指纹、写入日志和恢复点可复用。 |
| `adapters/kimi.ts`、`adapters/dsh.ts` | Kimi 将模型别名与 provider 分离；DSH 通过 provider 内的模型数组及独立凭据引用保留同组模型。两者都有保持默认项的注册入口。 |
| `adapters/pi.ts` | `targets()` 已通过环境服务解析 `PI_CODING_AGENT_DIR`。`render()` 整体替换 `provider.models`，`revoke()` 删除整个 provider，`backfill()` 读第一个模型，`detect()` 只按 provider 判断是否活动。Pi 需要专用的集合写入和精确定位。 |

上游已在 Pi 1.8.0 的隔离环境验证过：同一个原生 provider 的 `models` 从一项改为两项后，`/model` 同时展示两项。Pi 以 provider 和模型 ID 定位模型，凭据可用性影响目录，项目设置和 `--models` 可影响启动或筛选。验收使用新会话和全部模型视图，保留用户已有的筛选设置。[Pi 模型配置](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md) · [Pi 启动设置](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md#model-and-thinking)

## 模块与接口

| 模块 | 职责 |
| --- | --- |
| 共享集合契约 | 扩展 `toolModelsHarnessSchema` 支持 `pi`，共享能力判断给模板编辑、工作台和配置弹窗。继续用 `ToolModelItem.id` 定位集合成员，用 `defaultItemId` 表达草稿目标。为 Pi 响应增补可选的上次应用默认项及当前默认项归属，沿用 Kimi、DSH 的既有响应字段。 |
| `ToolModelsService` | 解析来源和能力覆盖，比较 revision，按实际连接分组，产出计划和脱敏差异，应用后记录原生归属。对 Pi 提供按已应用成员查找、只读恢复和扫描所需的内部查询。 |
| Pi adapter | 纯函数合并原生文件。由一个集合级渲染入口接收待应用模型、上次持有的原生键和默认指针策略。普通档案的 `render`、集合的注册与默认设置各走对应入口。Pi 只有 `models` 和 `settings` 参与集合写入。 |
| 激活、漂移、扫描、隔离启动 | 通过 DI 的服务接口共享已应用集合和原生定位。应用前的草稿只供编辑和预览。 |

### HTTP 契约

沿用 `/api/tool-models/pi`，一次提交完整草稿。草稿最多 50 项，加入、移除、清空和修改默认项都使用同一事务入口。

| 方法与路径 | 请求与行为 |
| --- | --- |
| `GET /api/tool-models/pi` | 返回 `revision`、`draft`、`applied`、`nativeStatus`。Pi 额外提供 `appliedDefaultItemId` 和 `currentDefault`。当前默认归属区分集合条目、自有集合之外的选择、无指针或文件不可读。集合归属只返回已应用的 item ID，避免把未应用草稿当成当前默认。 |
| `PUT /api/tool-models/pi` | 接收 `{ expectedRevision, draft }`，验证来源和目标默认项，仅保存草稿及递增 revision。 |
| `POST /api/tool-models/pi/preview` | 同一请求体，返回现有 `ToolModelsPreview`，包含注册项、撤销项、目标默认、能力提示和脱敏文件差异。Pi 增补可选默认动作 `select`、`preserve`、`clear`，以便空集合预览准确说明启动结果。 |
| `POST /api/tool-models/pi/apply` | 接收 `{ planId }`，复用会话、数据目录、工具、过期和重放规则。返回应用后状态。 |

非空草稿要求默认 ID 仍在列表内。前端首次预选模板有效默认项或列表首项，移除默认项后要求选定有效替代项再预览。空草稿必须传 `null`，应用会按下文规则处理原生默认项。沿用 `toolModelsDefaultRequired`、`toolModelsConflict`、`favoriteRevisionConflict`、`favoritePlanStale` 等；原生文件结构、目标目录和归属冲突如需细分，新增显式错误码和两套词条。

## 数据与原生写入

### 分组、去重和参数

- 模板来源由 `favoriteId`、`connectionId` 解析出 Vault 账号、端点、实际 `baseUrl` 和协议。复用 `pickProtocolForHarness` 与 `projectFavorite`。Pi 映射 `openai-chat` 为 `openai-completions`，保留 `openai-responses`、`anthropic-messages`。
- 同一 Vault 账号、端点、选定协议及 `authHeader` 策略共享一个原生 provider。`groupId` 用于模板界面折叠，原生分组按实际连接。Vault 端点改址或轮换凭据可在同一组的下一次应用更新。不同账号即使地址、协议、模型 ID 相同也保持独立。
- 普通档案来源必须能按自动配置解析。沿用现有规则拒绝整文件覆盖及档案条目的能力覆盖。确认凭据确实来自有效 Vault 引用后才允许按 Vault 连接合组；内联凭据或缓存回退的档案以集合 item ID 独立成组，即使地址相同也保留账号隔离。初次读取集合为空，普通活动档案由用户显式加入。
- 用结构化元组生成稳定的 `hsw-pi-mc-<digest>` 原生 provider ID，摘要输入只含非密钥身份。摘要相同但路由元组不同、同组内有效地址或凭据不一致，均报冲突。每组按真实 `requestModelId` 去重，重复项报错。同一真实模型 ID 在不同组中合法，UI 显示账号与连接用于区分。模板覆盖重映射与服务端预览使用一致的 Pi 去重规则。
- Provider 级写入 `baseUrl`、`apiKey`、`api`、`authHeader`。每个模型保留真实 `id` 和独立的 `name`、`contextWindow`、`maxTokens`、`reasoning`，默认值沿用 Pi adapter。推理档位继续走投影的 `notRepresented`，避免将档位写成 Pi 能力声明。按目标 Pi 版本验证凭据字符串语义，Vault 字面密钥的转义与用户显式使用的 Pi 凭据表达式应各自保留含义。

| 来源 | 原生 provider | 原生 `models[].id` |
| --- | --- | --- |
| 账号 A / 默认端点 / Chat | `hsw-pi-mc-…a` | `model-x`、`model-y` |
| 账号 B / 同一地址 / Chat | `hsw-pi-mc-…b` | `model-x` |

### 归属、合并和删除

`tool-models.json` 继续使用版本 1。Pi 增加服务端私有的应用态数据：目标目录作用域、上次应用的默认 item ID、每个 item 的原生 `(providerId, modelId)`、来源引用及应用时的安全渲染字段（模型能力、协议和鉴权策略等）。现有 `applied` ID 和显示名仍供 UI 对照。凭据由 Vault 或档案解析，与其他工具一样只在服务端参与渲染。Zod 校验旧版 Kimi/DSH 和新增 Pi 记录，已应用的 Pi 条目缺少归属时应报配置无效，避免猜测清理对象。目标目录与归属不一致时拒绝修改，并提示用原目录处理旧集合；比较时考虑路径别名及现有的文件安全检查。

1. 读目标路径的 `models.json` 和 `settings.json`。缺文件允许初始化；文件存在但 JSON、`providers` 或目标组结构无效时中止。对需要读取的结构使用 Zod，放行无关字段。文件有效且无语义变化时沿用原文件字节。
2. 从上次应用记录比较原生键，得到保留、迁移和撤销项。按组移除旧模型，逐项更新或新增目标数组，再一次性写默认项。删除不依赖旧档案、旧模板或凭据仍可解密。模型已被外部删除时允许幂等清理。整组只在上次应用确实持有该组且已无任何模型时移除。
3. 保留所有其他 provider、无关 root 字段和设置。ID 前缀只用于隔离命名，已有组缺少应用归属时视为碰撞。还需检查普通档案 ID 及 `auth.json` 的同名凭据，避免 Pi 优先采用别处凭据。已持有的组中如果有手工增加的条目，保留这些模型；遇到同名手工模型或需改动会影响这些条目的 provider 级路由时阻断，并提示冲突组。最后一个集合成员移除但组里仍有手工条目时保留该组并释放集合归属。
4. Pi 适配层只返回当次参与写入的 `models`、`settings`。`auth.json` 保留只读用途，正常应用、撤销、预览、重新应用均排除它，已有 `/login` 记录继续有效。

### 已应用条目的凭据解析

重新渲染已应用条目（重新应用、切换、隔离启动、普通档案编辑）时，凭据只在来源仍指向应用时的 `baseUrl` 才从来源重新解密：普通档案按名称、Vault 按账号与应用时的端点键。来源改址后，其密钥属于新路由，此时沿用原生 provider 上仍在该路由的密钥（即当前生效的快照）；两者都不可用时抛出 `toolModelsSourceChanged`（`params.profile`），不写入任何文件，集合的 `nativeStatus` 显示 `drifted`，引导用户预览并重新应用集合或撤销该模型。来源的新地址和新密钥只经集合预览确认后成套写入。同一路由上的密钥轮换仍由重新应用跟进。

普通档案来源的密钥，其字面/表达式语义在每次渲染时按档案**当前**的凭据来源判定，不随应用记录冻结：档案引用 Vault 时按 Vault 字面密钥转义，内联时按用户原文写入。因此把已应用条目的来源档案在同址上转入 Vault 后，集合在下一次渲染即按字面转义（此前 `nativeStatus` 为 `drifted`），而不是沿用应用时的内联语义把含 `$` 的 Vault 密钥当作表达式写出。

普通档案作为集合条目处于 active 时，编辑该档案（含被拒绝后的回滚）按 active 记录的 item ID 重新渲染集合条目，不会切到同名普通档案；普通档案自身处于 active 时编辑仍直接生效。

删除只被草稿引用的模板时，服务端在同一备份保护内先收敛各工具草稿：移除该模板的草稿条目，默认项落到首个剩余条目（Pi 非空草稿必须有默认项），revision 递增使旧预览失效；已应用条目引用的模板仍不可删除。这一归属检查读取持久化的应用态 `item.source`，而非只看当前可渲染的条目：来源改址或原生文件丢失导致条目无法重建时，它会从渲染和引用列表中消失，但模板仍因已应用的归属而返回 `favoriteInUse`。Web 集合弹窗对来源已不存在的草稿条目按 item ID 渲染可取消勾选的行，其余条目可保留并继续应用。

### 启动指针与应用事务

| 操作 | `settings.json` 与 `active.json` |
| --- | --- |
| 非空集合应用 | 在模型合并后将 `defaultProvider` 和 `defaultModel` 同时指向选中 tuple。事务内更新 active 项，模板成员使用现有绑定 ID 和 item ID，普通档案来源也记录集合 item ID，以区分该档案的普通原生路径和集合路径。 |
| 撤销集合默认项且仍有成员 | 在预览前选择替代项。apply 直接写替代 tuple，避免先写悬空指针。 |
| 撤销全部 | 只在当前原生默认 tuple 被撤销时删除两个默认字段，交回 Pi 自身的启动选择。若默认已指向普通档案、内置模型或其他原生项，保留这组字段。清除指向集合的 active 记录，保留与本次清理无关的普通或官方 active 记录。 |
| 用户激活普通 Pi 档案、切换官方登录或在 Pi 保存默认 | 普通激活及官方切换延续现有默认行为并保留集合成员。外部默认变化在读取时显示真实归属，可通过集合预览再次设置。集合草稿保留原目标，启动状态以实际指针为准。 |

数据流为 `草稿与 revision → 服务端解析与分组 → 读取原生文件和应用归属 → 生成差异与计划 → 用户确认 → 指纹校验 → 事务写入 → 刷新集合和工作台`。

预览只读，使用 `peek/get` 一类只读查询。指纹覆盖目标身份、原生参与文件、`auth.json` 的只读依赖、集合状态、关联模板、档案、Vault 与活动指针。应用继续用 `LiveWriteService.transaction`，模型、设置、`toolModels`、`active` 及实际发生的档案回填进入同一 journal 与恢复点。写入失败还原文件及元数据，原本不存在的文件恢复为缺失。避免事务提交后的状态投影失败被误报为写入失败。成功后可重放原计划结果，过期或任何依赖变化走重新预览。

## 兼容路径

| 路径 | Pi 实施规则 |
| --- | --- |
| 普通档案激活、编辑、撤销 | 现有普通档案 provider ID 保留。校验普通档案渲染和撤销的原生目标与集合持有的组不重合。应用期间同时保留普通 provider 和集合 provider。已应用集合存在时，涉及 `models`、`settings`、`auth` 的整文件覆盖须在激活、模板应用或重新应用前提示冲突，用户可先撤销集合或取消覆盖。未激活档案可继续保存。任何由激活引起的普通档案回填只写对应档案，跳过集合 active。已被 Pi 草稿或应用记录引用的普通档案，重命名和删除前提示先移除引用，避免名称复用接管旧条目。编辑档案时的调和与回滚按 active 记录的**身份**区分三种情形：模板绑定、独立集合项与普通档案。模板绑定处于 active 时，编辑同名普通档案不会重渲染，启动默认仍留在集合；独立集合项按 item ID 重渲染；普通档案直接生效。编辑前记录该身份，失败回滚按它恢复而非按当前指针的名字匹配，改名后失败的回滚先撤销新名字下的原生子项再重新渲染原身份，原生默认与指针一并回到编辑前。 |
| 模板绑定切换与更新 | 工作台从 Pi 已应用记录展示已注册的模型选项，依据稳定 item ID 切换。调用集合级渲染入口，仅使用已应用状态，且将已应用默认项与 active 指针一并更新；有待应用草稿时保留草稿内容。对尚未注册的条目引导进入集合预览。模板编辑及覆盖 remap 只修改 Pi 草稿，按 `harness + itemId` 更新现有引用。模板新增的模型或曾被用户逐项撤销的模型，由用户重新选入集合；同步模板时不能自动补齐候选项。保留上一份应用快照，删除或重映射来源后仍可撤销旧原生键。 |
| 漂移与重新应用 | 集合 `nativeStatus` 语义比较所有已应用 tuple 和其受管字段，覆盖非默认项丢失、能力变化及凭据轮换；与普通或官方默认并存时分别显示注册状态和默认归属。已应用集合处于 active 时，普通 Pi drift/preview/reapply 复用同一份生效快照和指针规则。重新应用可修复受管内容，来源凭据无法安全重建时引导修复来源或撤销。沿用集合 active 禁止 `adopt`，普通档案仍可采纳自身配置。 |
| `backfill`、`detect` 及扫描导入 | 优先按原生 provider 原键和 `profile.model` 匹配。候选活动项须同时匹配两个默认字段。受管 provider 按原生 model ID 列出候选，扫入及清理以应用态 tuple 识别归属，避免把未应用项误作已管理或把已注册项当作外部重复档案。普通 provider 保留现有每 provider 一个候选的导入边界，先取该 provider 的显式默认模型，无匹配时才按兼容策略选首项。backfill 已知 model 找不到时保留原档案值，避免用兄弟模型覆盖。 |
| 隔离启动 `run` | `RunService` 复用激活的内部渲染，支持普通档案名和已应用的 Pi 虚拟绑定，模型项可由现有绑定默认或可选 item ID 解析。将生效的集合和此次所选默认写入子进程专用目录，保留现有 `PI_CODING_AGENT_DIR` 和 sessions 链接规则。普通档案启动仍使用普通档案作为子进程默认。运行计划使用现有认证和 `no-store`，只交给 CLI 物化，保留原始凭据供子进程使用。实时预览使用另外的脱敏输出路径。 |
| 备份、导入、导出 | 本机 `favorite-backup` 已捕获集合 store、active 和 Pi 原生文件，验证 restore 能成套恢复且旧版恢复点缺 Pi 集合时能还原空态。便携 `transfer.ts` 沿用 Kimi/DSH 边界：传模板、工具绑定、普通档案及受支持的凭据封装；导入按既有逻辑重映射引用，目标机从模板预览并重新应用集合。导入本身不改目的地 Pi 原生文件，虚拟档案、已应用原生归属与默认指针保持本机语义。 |

需要重点核对 `activation.expectedNamedWrites`、`prepareFavorite`、`reconcileProfileUpdate`、`drift.namedFiles`、`scan.isManaged` 以及 `/run` 路由。尤其是通用路径目前会从草稿获取集合，再调用普通 `render`。Pi 已注册路径须跳过这条行为，避免越过确认写入草稿或覆盖同组兄弟模型。

## Web 交互与凭据边界

- 在模板编辑的工具适配中显示 Pi，多选兼容连接和模型、设置模板默认，复用按组筛选和选择组件。模板「配置到工具」的 Pi 页签复用 `CollectionApply`，兼容老模板、快入口和更新入口。添加一个模板时保留其他模板和普通档案成员，并显示此次对同一模板的变更。
- 在 Pi 工作台增加可独立访问的「模型集合」入口。复用现有 store slice 和 `ModelsPreview`，通过 `lib/api.ts` 提供路径。可加入已有模板连接或兼容普通档案，查看草稿和已应用状态、逐条撤销、清空及跨模板选择默认项，支持保存草稿、预览、确认和取消。渲染名相同的模型时显示端点或账号。旧 revision、计划冲突引导重新加载与预览。成功后刷新集合、工具列表和漂移。
- 复用 `components/ui/` 的 Dialog、选择、复选、Alert 和表单组件，保留键盘及窄窗导航。预览明确展示实际默认动作、移除列表和成功后 Pi 新会话的启动行为。前后端词条同步 `zh-CN` 和 `en`，复用现有 code/data/msg 约定。
- 在 Tool Models 和 Pi 的普通配置预览、漂移、工作台目标检查的 HTTP 边界统一复用结构化脱敏。覆盖新旧 Vault 密钥、内联密钥、保留原生 provider 的 API key 与自定义认证 headers、URL 凭据和占位值。原生文件解析失败返回状态及错误码，日志和响应排除原文。原生写入及回滚快照使用现有密钥文件权限和保护机制。`/run` 属受认证的执行材料交付，确保内容不进入 Web 展示、审计、CLI 计划输出或便携导出。

## 开发顺序与验收

| 顺序 | 开发任务 | 必验结果 |
| --- | --- | --- |
| 1 | 共享枚举、Pi 私有应用态 schema、默认动作契约，补 adapter 的纯合并与读取 | 同组两模型、跨账号同模型、三种协议、按模型写独立能力；非受管 provider 和未知字段保留，非法结构及碰撞零写入。 |
| 2 | 接入集合计划和事务，串联激活、漂移、扫描、备份、run 及迁移 | 处理当前默认撤销、外部默认保留、全部清空、过期计划、revision 和会话冲突、重复提交及中途失败回滚。保存草稿或模板更新后，激活/漂移/隔离启动使用已应用集合。 |
| 3 | 工作台集合入口、模板多选与配置流程、双语文案 | UI 可跨模板和账号注册、选默认、撤销单项和清空。双语词条 key 对齐，凭据不出现在展示态响应。 |
| 4 | 隔离 Pi 真机验收并跑四项基线，再交接评审 | 通过 UI 和 API 覆盖同组及跨组。Pi 新会话的 `/model` 能展示、切换；重开后启动到所设默认。清空时非受管 provider 和 `/login` 资料保留。记录版本、目标路径、预期和测试结果。 |

服务端沿用 `apps/server/test/support` 的 `createSandbox`、`createTestApp` 及假凭据。在 `tool-models` 套件加入 Pi 端到端场景，在激活、drift、scan、run、transfer/恢复的既有套件补对应回归。覆盖 `PI_CODING_AGENT_DIR`、模板已删除后按快照撤销、逐项撤销后模板重映射、恢复到空集合、保留手工兄弟项、进入普通档案后再次切回集合、受管目标被外部截断、跨账号错误和预览脱敏。对比场景应断言两份原生文件、集合 store、活动指针及 `auth.json` 的前后状态。

Web 使用 `apps/web/tests/support` 的 store fixtures、请求记录及 i18n 渲染。覆盖模板 Pi 页签、工作台入口、来源合并、移除当前默认后重新选择、空集合允许确认、冲突重试及成功刷新。Pi 交互验证使用临时 HOME 和 `PI_CODING_AGENT_DIR`、占位凭据及 `--offline`，可以在 `/model` 选择条目后直接退出，不发送推理请求。

```bash
bun test apps/server
npm run --workspace @seaveyon/harness-switch-web test
npm run typecheck
npm run lint
```
