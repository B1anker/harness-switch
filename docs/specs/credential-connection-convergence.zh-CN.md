# 供应商凭据、模板与单工具配置收敛方案 Spec

状态：已实现（与初稿方案的出入见 §9）

日期：2026-12-05

代码基线：`166c00a`（分支 `feat/ui-architecture-polish`）

关联文档：
- [AGENTS.md](../../AGENTS.md)（架构约束、DI 规范、双语字典对齐与安全红线）
- [模型收藏夹 Spec](model-favorites.zh-CN.md)（模板领域模型与投影契约）
- [模板编辑器交互重构 Spec](favorite-editor-ux.zh-CN.md)（预设目录 `PROVIDER_PRESETS` 与渠道编辑基线）

---

## 1. 背景与目标

当前 `harness-switch` 在管理 `API Key + Base URL` 时存在**三处入口、两套存储模式并存**的历史演进痕迹：
1. 顶栏独立的 **「凭据库」**（`ProviderVaultDialog`）；
2. **「新建模板」向导** 内置的预设供应商创建表单（`PresetProviderForm`）；
3. **「单工具新建/编辑配置」** 弹窗（`ProfileDialog`），同时把「共享 Provider 下拉」和「独立 Base URL + 内联 API Key 输入框」上下平铺在同一张表单里。

对首次上手或日常维护的用户来说，会产生三个典型困惑：
- **路径分叉**：“我该先去顶栏建凭据，还是先建模板，还是直接在工具里建配置？”
- **资产孤岛**：在单工具里随手填了内联 API Key 后，想给第二个 CLI 或新建模板复用时，发现凭据库里根本没有，还得重新找 Key 再建一遍。
- **组件重复与能力割裂**：凭据库弹窗没有接入 `PROVIDER_PRESETS` 快捷填充，而模板向导里的创建表单又缺少多 Endpoint 编辑与连通性探测。

### 改造目标
在不破坏存量 `profiles.json` / `vault.json` 磁盘格式的前提下，按 **「底层统一归仓、入口就地创建、存量无损升级」** 原则收敛为单一心智模型：
1. **用户无需关心创建顺序**：无论从「单工具新建配置」还是「新建模板」出发，首次填写的供应商地址与密钥默认自动沉淀进凭据库，后续在任意工具或模板中直接点选复用。
2. **消除双轨并排表单**：`ProfileDialog` 主路径聚焦「选已有供应商连接 / 就地新建供应商连接」，将「仅存单配置内联一次性密钥」收敛为显式次级开关（并对存量内联配置开放一键提取入库）。
3. **三处表单合一**：抽取共享的预设驱动供应商创建组件，让 `ProviderVaultDialog`、`FavoriteCreateDialog` / `ConnectionCard`、`ProfileDialog` 共享同一套预设填充与校验体验。
4. **凭据库回归“钥匙串运维”定位**：顶栏入口语义明确为「供应商与密钥」，增加引用关系可见性（被哪些模板/工具配置使用），专职密钥轮换、明文受控查看与多 Endpoint 维护。

---

## 2. 现状代码事实与痛点定位

| 编号 | 代码位置 | 现状事实 | 具体问题 |
| --- | --- | --- | --- |
| C1 | `apps/web/src/components/profile-dialog/index.tsx`（全文件 774 行，其中 373–557 行为连接与密钥区） | 顶部渲染 `provider-reference-fields`（共享 Provider 下拉 + Endpoint 下拉），下方紧接 `PresetRow`、`baseUrl`、`apiKey` 输入框；选中 Provider 后靠 `disabled` 灰掉下方 `baseUrl`/`apiKey`。且单文件已远超 `AGENTS.md` 约定的 ~300 行拆分阈值 | 两种互斥模式同时占满首屏，视觉噪音大；新用户默认顺手填下方内联 `baseUrl`/`apiKey`，导致密钥无法跨工具/跨模板复用 |
| C2 | `apps/web/src/components/provider-vault-dialog/entry-form.tsx` vs `apps/web/src/components/model-favorites/create-dialog/provider-form.tsx` | `EntryForm` 支持多 Endpoint 增删与 `VaultProbeRow` 探测，但没有任何供应商预设快捷填充；`PresetProviderForm` 绑定 `PROVIDER_PRESETS` 且带 `getKeyUrl`，但与 `EntryForm` 代码完全独立 | 两套创建供应商表单各自维护校验和状态，能力互补却互不共享 |
| C3 | `apps/web/src/components/model-favorites/connection-card.tsx`（`onAddProvider` 回调）与 `apps/web/src/components/model-favorites/index.tsx` | 模板编辑器渠道卡片中若需新增供应商，点击添加会打开完整的 `ProviderVaultDialog`（默认停在列表视图），新建完成后还需关弹窗再回渠道卡手动下拉选择 | 打断模板编辑心智流，缺少「就地新建 → 自动回填当前渠道卡」闭环 |
| C4 | `apps/server/src/services/profiles.ts` 与 `apps/server/src/services/model-favorite.ts` | 从单工具配置捕获为模板（`from-profile`）已有服务端提取内联密钥入 Vault 的逻辑，但编辑普通存量内联 Profile 时，没有独立 API 将其内联密钥无损迁移为 Vault 供应商（前端拿不到旧 Profile 明文 Key，无法靠前端调 `POST /api/providers` 完成） | 历史存量内联 Profile 无法在 `ProfileDialog` 中安全升级为共享供应商连接 |
| C5 | `apps/web/src/components/provider-vault-dialog/index.tsx` | 列表仅展示供应商名称、密钥是否配置、更新时间与 Endpoint URL；删除被引用条目时直到点击确认才抛出 409 `error.provider.inUse` | 用户在轮换密钥或清理条目时，无法直观看到某供应商正被哪几个模板或工具配置引用 |

---

## 3. 目标三层心智模型

```mermaid
flowchart LR
  subgraph L1["1. 供应商与密钥 (Provider Vault)"]
    V["API Key + 命名 Endpoints (Base URL)"]
  end
  subgraph L2["2. 跨工具模板 (Model Favorites)"]
    T["模型列表 + 协议 + 推理/上下文能力"]
  end
  subgraph L3["3. 单工具配置 (Harness Profiles)"]
    P["目标 CLI 专属字段 / 原生文件覆盖"]
  end

  V -->|"提供连接与凭据"| T
  V -->|"直接绑定连接"| P
  T -->|"投影下发"| P
```

- **供应商与密钥（Vault）**：唯一推荐的 `API Key + Base URL` 归宿。
- **跨工具模板（Favorites）**：多工具共用同一模型时的推荐编排层（只引用 Vault，不存明文 Key）。
- **单工具配置（Profile）**：单 CLI 独立配置时使用；新建时默认引用或顺手创建 Vault 供应商，仅把“不入库的纯内联一次性配置”作为高级/兼容选项保留。

---

## 4. 详细改造设计

### 4.1 抽取共享预设填充与供应商创建模块（`components/provider-creator/`）

新建 `apps/web/src/components/provider-creator/`（每个文件控制在 300 行以内），消除 `EntryForm` 与 `PresetProviderForm` 的割裂：

1. **`PresetPickerBar`（预设快填条）**：
   - 数据源直接读取 `@seaveyon/harness-switch-shared` 的 `PROVIDER_PRESETS`（可选传入 `harnessId` 用 `harnessPresets(harnessId)` 过滤兼容协议，或展示全量预设）。
   - 点击某个预设（如 `DeepSeek`、`智谱 GLM`、`Kimi`、`OpenRouter` 等）时：
     - 若名称为空或等于上一个预设名，自动填入预设显示名；
     - 自动填入预设声明的 `endpoints`（例如 Kimi / DeepSeek / 智谱自动带入 `openai` 与 `anthropic` 两个命名 Endpoint，用户无需手敲 URL 和 key 标识！）；
     - 展示预设的 `getKeyUrl`（「获取 API Key ↗」外链）。
2. **在 `ProviderVaultDialog` 的 `EntryForm` 中接入 `PresetPickerBar`**：
   - 新建模式下（`entry === null`），表单顶部展示 `PresetPickerBar`；点选预设即可一键填好供应商名与全部常用协议 Endpoint，只填一遍 API Key 即可同时供 Claude（Anthropic 协议）和 Codex/Kimi/DSH（OpenAI 协议）共用。
3. **提供轻量弹窗封装 `QuickCreateProviderDialog`**：
   - 供模板编辑器的 `ConnectionCard`（见 §4.3）调用：打开即直接处于新建态（而非列表态），保存成功后通过 `onCreated(provider: ProviderPublic, defaultEndpointKey: string)` 回调直接回填调用方。

### 4.2 重构 `ProfileDialog` 并按模块拆分目录（`components/profile-dialog/`）

将当前 774 行的 `apps/web/src/components/profile-dialog/index.tsx` 拆分为职责清晰的子文件（确保每个文件 < 300 行）：
- `index.tsx`：弹窗骨架、提交流程编排、底部操作栏；
- `connection-section.tsx`：**核心改造区**——统一管理连接来源选择与就地新建供应商；
- `use-profile-form.ts`：表单状态、校验、目录自动拉取与连通性探测逻辑；
- 保留现有的 `claude-mapping.tsx`、`extra-field.tsx`、`preset-row.tsx`、`raw-editor.tsx`、`types.ts`。

#### `connection-section.tsx` 交互细则（非 DSH 官方模式时）

用清晰的连接模式取代原先“上方选共享 Provider + 下方摆内联 URL/Key”的双轨平铺：

1. **顶部连接模式切换（轻量次级入口，不干扰主线）**：
   - 卡片标题栏左侧为「服务商连接」，右侧放紧凑的 `SegmentedControl`（或切换按钮）：
     - **`复用 / 存入供应商库`（默认选中，推荐）**
     - **`仅此配置独立填写`**（仅在用户明确需要一次性临时地址，或正在编辑存量无 `providerId` 的旧内联配置时激活）
2. **模式 A：`复用 / 存入供应商库`（默认主路径）**：
   - **情况 A1（Vault 已有供应商，且用户选择已有条目）**：
     - 展示「供应商」与「Endpoint」选择器（若该供应商仅有 1 个 Endpoint 自动选中它；若有多个则按当前 `harness.id` 支持的协议优先预选匹配的 Endpoint，并在下方只读回显生效的 `Base URL`）。
     - 若所选供应商缺少契合当前工具的 Endpoint，提供行内「使用自定义 Base URL 覆盖」折叠项或提示去编辑供应商。
   - **情况 A2（Vault 为空，或用户在下拉中选择 `+ 新建供应商并关联`）**：
     - 直接在当前区块内展开「新建供应商连接」子面板（无需跳出当前弹窗！）：
       - 顶部 `PresetRow`（基于 `harnessPresets(harness.id)` 一键带入预设供应商名、Base URL、推荐默认模型与工具 `extras`）；
       - 字段：`供应商名称`（默认跟随预设名或根据域名生成，可改）、`API Base URL`、`API Key`；
     - 提交保存 Profile 时：
       1. 先调用供应商创建逻辑生成 Vault 条目（默认 Endpoint `key: 'main'` 或预设对应协议 key，若预设含双协议 Endpoint 可一并写入以便跨工具复用）；
       2. 拿到新建的 `provider.id` 与 `endpointKey` 后，紧接着调用 `createProfile` / `updateProfile` 写入绑定了 `providerId + providerEndpoint` 的 Profile；
       3. **异常安全**：若第 1 步成功但第 2 步 `createProfile` 因校验/冲突失败，将前端状态切换为「已选中刚创建的 `provider.id`」，避免用户点重试时重复创建同名供应商！
3. **模式 B：`仅此配置独立填写`（兼容与特例路径）**：
   - 展示原有的 `PresetRow` + 独立 `Base URL` + 内联 `API Key` 输入框，完全保持现有内联提交载荷不变。
   - **存量内联配置无损升级**：当 `isEdit && !profile.providerId`（即编辑历史遗留的内联密钥配置）且用户未重新输入新 Key 时，默认停留在模式 B，并在连接卡片顶部显示温和引导条：
     > 「当前密钥仅保存在此单工具配置中。」[提取为共享供应商]
     点击后调用服务端专用提取接口（见 §5.1），一键在服务端解密转存进 Vault 并回填绑定 `providerId`，全程不经前端传输明文密钥。
4. **选定连接后模型候选体验对齐**：
   - 当已选定有效连接（已有 `providerId + endpoint` 或填妥草稿 URL + Key）时，保留现有的「拉取模型」按钮，并在切换已有 Vault 连接时可自动触发一次静默目录拉取（复用缓存或防抖请求，失败静默降级为手输 Input），让单工具建配置也拥有和模板编辑器一致的下拉选模型体验。

> **特例保护（严禁破坏）**：
> - `dsh` 的 `extras.providerType === 'official'`（DeepSeek 官方模式）仍走原有特例分支（隐藏连接卡片与模型目录，仅展示官方 API Key 输入框）；
> - `claude-desktop` 预设的 `extras: { authScheme: 'x-api-key' }` 投影逻辑保持不变。

### 4.3 模板编辑器 `ConnectionCard` 就地新建自动回填

在 `apps/web/src/components/model-favorites/connection-card.tsx` 与 `apps/web/src/components/model-favorites/index.tsx` 中：
- 不仅在 `providers.length === 0` 空态下提供「新建供应商」按钮，当 `providers.length > 0` 时，在渠道卡的「供应商连接」下拉末尾（或下拉旁的小按钮）同样提供 **`+ 新建供应商…`**；
- 点击后打开 §4.1 的 `QuickCreateProviderDialog`（直接进入新建表单，支持预设一键填充）；
- 创建成功后，**自动调用当前 `ConnectionCard` 的 `onChange`**，填入新建的 `providerId`、`endpointKey` 以及由 `presetProtocolForUrl` 推导出的 `protocols`，并自动触发该卡片的模型目录拉取。

### 4.4 升级 `ProviderVaultDialog`（引用关系可见性 + 导航文案）

1. **导航与标题语义优化**：
   - `nav.vault` / `commandPalette` 中将“凭据库”优化为更直白的 **「供应商与密钥」**（英文 `Providers & Keys`），降低纯技术术语距离感。
2. **展示引用计数与关联详情**：
   - 在 `ProviderVaultDialog` 打开时确保 `harnesses` 与 `favorites` 已加载，前端按 `provider.id` 聚合统计：
     - 被多少个模板（`favorites`）引用（列出模板名）；
     - 被多少个单工具独立配置（`profiles` 中 `!profile.modelFavorite && profile.providerId === entry.id`）引用（列出 `工具名 / 配置名`）。
   - 在每条供应商卡片上展示引用徽标（如 `2 个模板 · 1 个工具配置`，未引用则显示 `未被引用`）；
   - 当引用数 > 0 时，禁用直接删除按钮（或悬浮提示需先解除哪些模板/配置的引用），让用户不必等点完确认弹窗才看到 409 报错。

---

## 5. 服务端与共享包契约设计

### 5.1 新增服务端安全提取接口（解决存量内联密钥入库）

遵守 `AGENTS.md` 红线（**绝不在普通读写链路中向前端暴露明文密钥**）：存量内联 Profile 的密钥只能由服务端在内存里解密后直接写入 `IVaultService`。

- **路由**：`POST /api/harnesses/:id/profiles/:name/extract-provider`
- **请求体 Schema**（放于 `packages/shared/src/schemas.ts`）：
  ```ts
  export const extractProfileProviderRequestSchema = z.object({
    /** 新建供应商显示名；缺省时使用 profile.name */
    providerName: z.string().trim().min(1).max(LIMITS.name).optional(),
    /** 默认命名 endpoint 标识；缺省为 'main' */
    endpointKey: z.string().trim().min(1).max(LIMITS.endpointKey).optional(),
  });
  ```
- **响应体**：`{ provider: ProviderPublic; profile: ProfilePublic }`
- **服务端实现（`IProfileService` 或 `IProviderService`）**：
  1. 校验目标 Profile 存在；若该 Profile 已经绑定了有效的 `provider_id`，返回 409 或幂等返回现状；
  2. 调用 `profiles.decrypt(harness, name)` 在服务端内存拿到 `apiKey` 与 `baseUrl`；
  3. 若 `apiKey` 为空，抛出 `HttpError(400, ERROR_CODES.profileApiKeyRequired, { code: ERROR_CODES.profileApiKeyRequired })`；
  4. 调用 `vault.create({ name, apiKey, endpoints: baseUrl ? [{ key: endpointKey ?? 'main', label: '', baseUrl }] : [] })`；
  5. 调用 `profiles.upsert(harness, { ...existing, providerId: created.id, providerEndpoint: baseUrl ? (endpointKey ?? 'main') : undefined }, false)` 将原 Profile 切换为引用该 Vault 条目；
  6. 记录日志（**严禁打印 `apiKey`**），返回脱敏后的 `{ provider, profile }`。

### 5.2 存储兼容性
- `profiles.json`（`storedProfileSchema`）与 `vault.json` 结构 **零变更**；
- 加密导出包（`transfer.ts`）、GitHub Gist 同步（`github-sync.ts`）、跨本地用户同步（`user-sync.ts`）现有逻辑天然支持 `provider_id` 关联的 Profile 与 Vault 条目同步，无需改动格式。

---

## 6. 国际化词条规范（`packages/shared/src/locales/`）

所有新增/修改文案必须同时写入 `zh-CN.json` 与 `en.json`，确保两份字典 **key-for-key 完全一致**（`apps/server/test/localize.test.ts` 会强校验）：

建议新增/更新键位概览：
- `nav.vault`：`"供应商与密钥"` / `"Providers & Keys"`
- `profile.connectionMode.vault`：`"复用 / 存入供应商库"` / `"Use or save in provider vault"`
- `profile.connectionMode.inline`：`"仅此配置独立填写"` / `"Inline for this profile only"`
- `profile.createNewProviderOption`：`"+ 新建供应商连接…"` / `"+ New provider connection…"`
- `profile.newProviderName`：`"供应商名称"` / `"Provider name"`
- `profile.inlineLegacyHint`：`"当前密钥仅保存在此单工具配置中，提取后可供其他工具和模板复用。"` / `"This key is stored only on this profile. Extract it to reuse across tools and templates."`
- `profile.extractToVault`：`"提取为共享供应商"` / `"Extract to provider vault"`
- `profile.extractedSuccess`：`"已提取为共享供应商「{{name}}」并完成关联。"` / `"Extracted into shared provider \"{{name}}\" and linked."`
- `vault.quickFillPreset`：`"从常用供应商快速填充"` / `"Quick-fill from preset"`
- `vault.usageSummary`：`"已关联 {{templates}} 个模板 · {{profiles}} 个独立配置"` / `"Used by {{templates}} templates · {{profiles}} standalone profiles"`
- `vault.unused`：`"暂未被引用"` / `"Unused"`

---

## 7. 推荐实施步骤（供执行 Agent 按序推进）

1. **Step 1 — 共享 Schema、错误码与双语词条 + 服务端 `extract-provider` 接口**
   - 在 `packages/shared` 中补充 `extractProfileProviderRequestSchema` 及双语词条；
   - 在 `apps/server/src/services/provider.ts`（或 `profiles.ts`）实现内联配置转存 Vault 逻辑，并在 `apps/server/src/http/routes/harnesses.ts` 挂载 `POST /:id/profiles/:name/extract-provider`（记得使用 `param(c, ...)` 与 `readOptionalJsonBody`）；
   - 在 `apps/server/test/` 补齐单元测试（含正常提取、无密钥拒绝、响应体绝不回显明文 `apiKey` 断言）。
2. **Step 2 — 抽取 `components/provider-creator/` 并升级 `ProviderVaultDialog` + `ConnectionCard`**
   - 实现预设快填条与 `QuickCreateProviderDialog`；
   - 在 `ProviderVaultDialog` 的 `EntryForm` 新建态接入预设快填，并在列表项展示模板/Profile 引用统计；
   - 在 `ConnectionCard` 接入 `+ 新建供应商…` 打开 `QuickCreateProviderDialog` 并自动回填新建结果。
3. **Step 3 — 拆分并重构 `ProfileDialog`**
   - 将 `apps/web/src/components/profile-dialog/index.tsx` 拆分为 < 300 行的模块；
   - 实现 `connection-section.tsx` 的「复用/存入供应商库（默认）」与「仅此配置独立填写」双态切换、就地新建供应商自动归仓以及存量内联配置的一键提取按钮；
   - 保持 `dsh` 官方模式、`claude` 模型档位映射、`claude-desktop` 预设 extras 与高级原始文件覆盖编辑器行为不变。
4. **Step 4 — 测试更新与四项基线验收**
   - 更新并扩充前端测试（见 §8），执行全量检查并确保零报错提交到特性分支（严禁直接提交 `main`）。

---

## 8. 验收标准与回归测试清单

执行完成后必须同时满足以下基线（在项目根目录通过 `bash -c '...'` 运行）：

```bash
bun test apps/server < /dev/null
npm run --workspace @seaveyon/harness-switch-web test
npm run typecheck
npm run lint
npx biome check .
```

重点覆盖与回归注意点：
1. **现有测试适配**：
   - `apps/web/tests/profile-dialog.test.tsx` 与 `apps/web/tests/profile-dialog-provider.test.tsx` 中原本假定 `providers: []` 时直接展示裸 `API Base URL` / `API Key` 创建内联配置的用例，需适配新的默认归仓流程，并单独保留切换至「仅此配置独立填写」创建内联配置的回归用例。
   - `apps/web/tests/provider-vault-dialog.test.tsx` 增加预设快填多 Endpoint（如点击 Kimi 同时填入 `openai` 与 `anthropic` 两个 Endpoint）及引用统计展示的测试。
   - `apps/web/tests/favorite-connection-ux.test.tsx` / `template-editor-safety.test.tsx` 验证在 `ConnectionCard` 内就地新建供应商后自动选中该供应商连接。
2. **安全不变量断言**：
   - `extract-provider` 服务端测试必须断言 HTTP 响应文本与日志均**不包含**原内联明文密钥；
   - 所有错误分支必须抛出带显式 `ERROR_CODES` 的 `HttpError`，严禁手写裸中英文报错字符串。
3. **代码风格约束**：
   - 所有 `if` / `else` / `for` / `while` 必须带花括号块（`oxlint` `curly` 规则）；
   - 新建/重整后的所有 `.tsx` 组件文件单个不超过 ~300 行；
   - Git Commit 信息严禁携带任何 AI Co-author、`Made-with`、`Generated-by` 等署名（见全局 Git 规则）。

---

## 9. 实现记录（与上文方案的出入）

实现在分支 `zcode/credential-connection-convergence` 上完成。以下是有意偏离上文的地方：

1. **`extract-provider` 是幂等的**：Profile 已绑定有效供应商时返回 200 与现状，而不是 409；`provider_id` 指向已不存在的条目时视同「未绑定」，照常提取。
2. **预设条并入共享组件**：`profile-dialog/preset-row.tsx` 与模板向导里的预设表单不再各自存在，三处共用 `components/provider-creator/`（`PresetPickerBar`、`ProviderForm`、`QuickCreateProviderDialog`）里同一份草稿与校验。
3. **选中预设会写入它声明的全部 Endpoint**：在配置弹窗里就地新建时，当前工具按 §4.2 的协议偏好绑定其中一个，其余在表单里列明（「另有 N 个入口会一并保存」）。此前模板向导只写入选中的那一个。
4. **切到「仅此配置独立填写」会解绑**：编辑一份已引用供应商的配置时切到模式 B 并保存，请求带 `providerId: ''`，服务端显式解绑，并把缓存的密钥留作该配置自己的内联密钥。
5. **引用统计不重复计数**：由模板托管的配置（带 `profile.modelFavorite`）算作其模板的引用；只有当它的模板已不再指向该条目时，才单独计为「独立配置」。只要有任一引用，删除按钮即禁用——与服务端删除守卫一致，守卫统计的是全部配置。
6. **词条**：引用徽标用 `vault.usageTemplates_*` / `vault.usageProfiles_*` 按 `i18next` 复数规则分别翻译后拼接，而非单一的 `vault.usageSummary`，这样只剩一类引用时不会出现「0 个」；卡片标题取「供应商连接」（`profile.connectionTitle`），与全文其余处的「供应商」一致。中文里指代这个库的句子统一说「供应商库」，导航与标题为「供应商与密钥」。
