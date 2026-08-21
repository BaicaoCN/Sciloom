# SciLoom 代码地图

更新日期：2026-08-14  
适用版本：`package.json` 0.1.9  
用途：按改动目标定位最小文件集，减少跨科研数据库扫描。

## 1. 架构结论

SciLoom 是 Electron + React + TypeScript 的单用户离线模块化单体。Electron 主进程持有文件系统、SQLite 索引、窗口和系统对话框权限；React 渲染进程通过 preload 暴露的受限 IPC API 调用领域服务；Markdown + YAML 保存正式状态，SQLite 只提供可重建的全文检索索引。

```mermaid
flowchart LR
    UI["React renderer\nApp.tsx"] --> PRE["preload API\nwindow.sciLoom"]
    PRE --> IPC["Electron main\nIPC handlers"]
    IPC --> V1["V1 domain services"]
    IPC --> IDX["VaultIndexer"]
    V1 --> VR["VaultRepository"]
    IDX --> VR
    VR --> VAULT["科研库 Markdown / YAML / 附件"]
    IDX --> DB["userData/index.sqlite"]
```

依赖方向保持为：`renderer → preload → main → domain service → core repository → 科研库`。`schemas` 提供跨层数据约束，`testing` 覆盖领域、事务、迁移和 UI 行为。

## 2. 有效源码范围

```text
70_科研工作台应用/
├─ apps/desktop/src/
│  ├─ main/index.ts                 Electron 启动、科研库选择、V1 服务装配和 IPC
│  ├─ preload/index.ts              window.sciLoom 白名单 API
│  └─ renderer/
│     ├─ index.html                 渲染入口页面
│     └─ src/
│        ├─ main.tsx                React 挂载与全局样式入口
│        ├─ App.tsx                 V1 应用壳、固定导航、工作台、模块列表、样品专用详情、附件与搜索
│        ├─ global.d.ts             preload API 的渲染端类型声明
│        ├─ styles.css              当前生效的全局与页面样式
│        └─ App.test.tsx            UI、键盘、可访问性与颜色对比度测试
├─ packages/
│  ├─ core/src/
│  │  ├─ index.ts                   科研库识别、安全路径、哈希、事务、恢复、每日记录、模块清单
│  │  ├─ indexer.ts                 SQLite FTS5/LIKE 降级、关系、附件、质量、回收附件抑制与 V1 索引重建
│  │  ├─ v1.ts                      60_SciLoom数据目录、V1 记录读写、编号和工作台指标
│  │  ├─ versioning/                结构化差异和版本族算法（MIT/Apache-2.0 移植登记）
│  │  ├─ attachments/               附件流式哈希、样品目标、批量原子导入、引用替换和内置元数据提取器
│  │  ├─ trash.ts                   V1 记录回收、恢复和哈希保护
│  │  ├─ inventory.ts               六类样品字段、制备事件、严格 CSV 预检与迁移期兼容接口
│  │  ├─ reagent-service.ts         REA 试剂品类、PRD 商业库存、PREP 自配库存、快照、附件与三层 CSV
│  │  ├─ recipe-v1.ts               配方草稿、正式版派生草稿、结构化差异和历史版本族
│  │  ├─ protocol-v1.ts             V1 方案草稿 Bundle、正式版本和差异令牌
│  │  ├─ experiment-v1.ts           实验计划、实验记录和完成冻结
│  │  ├─ literature-v1.ts           阅读门禁和总结事实快照
│  │  ├─ migration-v1.ts            迁移预检、商品原始候选/人工映射、文献/精读/总结/附件关系校验与缺失附件决定、双确认审阅、审计清单、整批执行和哈希回滚
│  │  └─ git-snapshot.ts            本地 Git 状态、V1 文件白名单和主窗口暂存确认
│  ├─ schemas/
│  │  ├─ src/index.ts               共享模式导出
│  │  ├─ src/v1.ts                  V1 RecordSchema、RecordEnvelope 和保存契约
│  │  └─ protocol/protocol.schema.yaml  Protocol 声明式模式说明
│  ├─ protocol/src/                 迁移期只读解析适配器和历史夹具，不属于 V1 运行入口
│  ├─ testing/src/
│  │  ├─ protocol.test.ts           旧领域兼容测试
│  │  ├─ v1-workspace.test.ts       V1 目录、编号、哈希冲突和指标测试
│  │  ├─ sample-v1.test.ts          样品字段、数字校验、CSV、制备事件生命周期和附件测试
│  │  ├─ reagent-v1.test.ts         REA/PRD/PREP Schema、唯一键、快照、CSV 幂等和严格表头测试
│  │  └─ load-main-pilots.test.ts   真实科研库试点装载测试，环境变量控制
│  └─ ui/src/
│     ├─ index.ts                   完整 UI 导出（兼容测试与领域组件）
│     ├─ table.ts                   首屏虚拟表格独立入口
│     ├─ editor.ts                  MarkdownEditor 按需入口
│     ├─ reader.ts                  MarkdownReader 按需入口
│     ├─ MarkdownEditor.tsx         MDXEditor 富文本、差异和源码模式
│     ├─ MarkdownReader.tsx         remark/rehype、GFM、KaTeX 和安全 HTML 阅读管线
│     └─ markdown-extensions.ts     围栏感知的 wikilink、embed、callout 和未知区块转换
├─ docs/
│  ├─ SciLoom_V1_开发交接文档_2026-08-21.md  产品需求、现状、风险、验证基线和后续路线图
│  ├─ architecture.md               稳定架构原则与数据完整性边界
│  ├─ migration-pilots.md           迁移试点说明
│  └─ code-map.md                   本文件
├─ build/                            应用图标
├─ scripts/package-portable.ps1     Windows 便携包压缩（保留历史版本并生成时间标记文件名）
├─ scripts/generate-benchmark-data.mjs 5,000 记录/50,000 附件基准数据生成
├─ scripts/benchmark-v1.ts          冷暖索引、搜索、附件查询 P50/P95 基准
├─ scripts/migration-rehearsal.ts   只读源预检、报告/CSV 清单生成与回读校验、整批复制、回滚和源指纹核对（`pnpm migration:rehearsal`）
├─ e2e/shell.e2e.ts                 Electron 壳、导航、设置和搜索端到端检查
├─ package.json                     命令、依赖、Electron Builder 配置
├─ electron.vite.config.ts          main/preload/renderer 构建入口与别名
├─ tsconfig.json                    TypeScript 与 @sciloom/* 路径别名
└─ vitest.config.ts                 测试入口与运行环境
```

派生目录：`node_modules/`、`out/`、`release/`、`coverage/`、`.vite/`、`.cache/`。修改始终落在源码、配置、文档或测试中。

## 3. 改动目标 → 最小文件集

| 改动目标 | 首要入口 | 同步检查 |
|---|---|---|
| 应用启动、科研库选择、窗口行为 | `apps/desktop/src/main/index.ts` | `packages/core/src/index.ts`、preload、`global.d.ts` |
| 正式阅读/草稿独立窗口 | `apps/desktop/src/main/index.ts`、`renderer/src/main.tsx` | `window-registry.ts`、preload、`App.tsx`、Electron E2E |
| 新增或修改 IPC 方法 | `apps/desktop/src/main/index.ts` | `preload/index.ts`、`global.d.ts`、对应 service、`App.tsx`、测试 |
| 首页、导航、页面状态、交互 | `renderer/src/App.tsx` | `styles.css`、UI 测试、模块清单 |
| 视觉样式、响应式、可访问性 | `renderer/src/styles.css` | `App.test.tsx` |
| Protocol 列表、读取、编辑、排序、导入导出 | `packages/protocol/src/index.ts` | schemas、IPC 四层、`protocol.test.ts` |
| Protocol 步骤或组件字段 | `packages/schemas/src/index.ts` | `protocol.schema.yaml`、Protocol service、`App.tsx` 局部类型、测试夹具 |
| 正式方案更新与回收站 | `packages/protocol/src/index.ts` | 根目录治理门禁、main IPC 用户操作校验、schemas、领域测试 |
| 旧实验设计迁移解析 | `packages/protocol/src/design.ts` | 仅迁移夹具和只读适配器 |
| PCR/Gibson 迁移试点 | `packages/protocol/src/migration.ts` | `docs/migration-pilots.md`、两个迁移测试、源模块记录 |
| 文件安全、原子事务、冲突和恢复 | `packages/core/src/index.ts` | `protocol.test.ts` 的事务恢复用例、所有写入 service |
| 结构化差异、版本族和附件提取 | `packages/core/src/versioning/`、`packages/core/src/attachments/` | `packages/testing/src/core-v1-algorithms.test.ts`、许可证登记 |
| 样品、试剂、方案、实验、文献、迁移和 Git | `packages/core/src/inventory.ts`、`attachments/attachment-service.ts`、`protocol-v1.ts`、`experiment-v1.ts`、`literature-v1.ts`、`migration-v1.ts`、`git-snapshot.ts` | `sample-v1.test.ts`、`attachment-service.test.ts`、main/preload IPC |
| 全库搜索与索引 | `packages/core/src/indexer.ts` | main/preload/global、`App.tsx` 搜索状态 |
| 关系、附件、质量中心与回收站 | `packages/core/src/indexer.ts`、`packages/core/src/trash.ts` | `core-v1-algorithms.test.ts`、设置页面 |
| 新模块上线或预览状态 | `packages/core/src/index.ts` 的 `applicationModules` | `App.tsx` 的 `ViewId`、`navigation`、`previewContent`、UI 测试 |
| 构建、打包、版本号、图标 | `package.json` | `electron.vite.config.ts`、`build/`、`scripts/package-portable.ps1`、README |
| 首屏代码分割与 Markdown 依赖边界 | `electron.vite.config.ts`、`packages/ui/src/{table,editor,reader}.ts` | `pnpm build`、首屏 chunk 字符串检查 |

## 4. 关键运行链路

### 启动与科研库绑定

`main/index.ts` 依次读取 `userData/settings.json`、读取开发环境变量、向上发现科研库、打开目录选择器。有效科研库必须包含 `AGENTS.md`、`00_工作台/`、`01_正式知识库/`、`80_系统规则与模板/`。配置成功后创建 `VaultRepository`、恢复未完成事务、装配 V1 领域服务并打开 SQLite 索引。带 `window=reader` 或 `window=draft` 的辅助窗口在 renderer 启动时解析专用模式。

### V1 记录与方案读写

`App.tsx` 发起调用，preload 转发到 main IPC，V1 service 通过 Zod 输入和注册表校验记录，`VaultRepository.transaction()` 使用预期哈希检测外部修改，并通过临时文件、备份和事务日志完成写入。方案草稿使用 `DRAFT-*` Bundle，正式更新由主窗口一次性令牌确认，编号账本与正式文件在同一事务中更新。正式方案阅读窗口只能通过 `protocolV1:getOfficial` 读取指定族编号和版本；草稿窗口拥有单草稿关闭保护。

### V1 实验计划

`ExperimentV1Service` 从 V1 方案创建独立实验计划和实验记录。旧排程和实验安排代码仅用于迁移期读取。

### 搜索与质量

`VaultIndexer.rebuild()` 只遍历 `60_SciLoom数据`，解析 frontmatter、结构化索引字段、关系、附件元数据、外部路径和质量问题并写入 SQLite FTS5；缺少 FTS5 时使用 LIKE 降级。`V1WorkspaceService` 直接读取 V1 Markdown/YAML，`App.tsx` 对全局搜索做 220 ms 延迟查询并通过详情面板打开记录。

## 5. 数据路径所有权

| 数据 | 路径 | 责任代码 |
|---|---|---|
| V1 方案草稿 Bundle 与步骤 | `60_SciLoom数据/01_实验方案/02_草稿/<DRAFT-短GUID>/` | `packages/core/src/protocol-v1.ts` |
| V1 正式方案与历史版本 | `60_SciLoom数据/01_实验方案/01_正式版本/`、`03_历史版本/` | `protocol-v1.ts`，主窗口确认令牌 |
| V1 实验计划与实验记录 | `60_SciLoom数据/02_实验/01_实验计划/`、`02_实验记录/` | `packages/core/src/experiment-v1.ts` |
| 已发布与草稿实验模块 | `01_正式知识库/01_实验方案库/03_实验模块库/` | `design.ts` 只读装配；发布受人工门禁约束 |
| 实验安排 | `02_待处理区/02_实验安排/<日期>/` | `design.ts` |
| 迁移预览 | `02_待处理区/05_方案架构迁移/` | `migration.ts` |
| 正式方案历史快照 | `90_后台档案与日志/04_历史版本/SciLoom发布/` | `protocol/index.ts` |
| Protocol 回收项 | `90_后台档案与日志/04_历史版本/SciLoom回收站/` | `protocol/index.ts` |
| SciLoom 每日操作记录 | `90_后台档案与日志/05_每日记录/SciLoom_<日期>.md` | `core/index.ts` |
| 设置、事务、索引 | Electron `userData/` 下的 `settings.json`、`transactions/`、`index.sqlite` | `main/index.ts`、`core/index.ts`、`core/indexer.ts` |
| V1 业务真源 | `60_SciLoom数据/` 下中文目录的 Markdown/YAML | `packages/core/src/v1.ts`、`packages/schemas/src/v1.ts` |

## 6. IPC 命名空间

- `window:*`：最小化、最大化、关闭、最大化状态、reader/draft 窗口打开和关闭保护。
- `workspace:*`：科研库状态、切换目录、重建索引、搜索、V1 状态/重载、质量、附件收件箱、关系查询和命名视图管理、打开 HTTP(S) 链接。附件写入和打开统一走独立 `attachments:*` 命名空间。
- `records:*`：非样品、非试剂的 V1 类型记录列表、详情、新建、回收与带 expectedHash 的通用分区保存；样品和试剂业务入口统一使用各自类型化命名空间。
- `samples:*`：六类样品列表/详情/创建、重名预检、分区保存、关系/反向链接、严格 CSV 模板与逐行报告；`sampleTags:*` 提供标签建议、改名和合并。
- `attachments:*`：多选来源令牌、样品/制备事件批量导入、全库引用聚合、引用快照漂移校验、准备—确认删除、序列校验和事件删除附件提升。
- `protocolV1:*`、`experimentV1:*`、`literatureV1:*`：V1 方案、正式快照阅读/导出、实验、阅读门禁和总结快照。
- `reagents:*`：REA 试剂品类列表/详情、分区保存、关系、回收、标签和三层 CSV。
- `reagentInventory:*`：PRD 商业库存与 PREP 自配库存创建、编辑、附件、回收、恢复、可选库存查询和最近使用记忆。
- `reagentTags:*`：试剂标签建议、批量改名和合并。
- `migrationV1:*`、`gitSnapshot:*`：只读迁移源授权、文件级预检、商品映射模板、人工清单严格校验/应用、人工审阅、整批执行/回滚与受限 Git 快照暂存确认。方案/配方/实验/导出/窗口命令的输入在 main 统一经过 Zod Schema。
- `protocolV1:export`：Markdown/JSON 直接导出；PDF 由隐藏打印窗口使用系统中文字体生成并通过保存对话框落盘。
旧 `protocol:*` 与 `design:*` IPC 已从 V1 主进程和 preload 移除；迁移适配器不接受渲染端调用。

IPC 契约同时存在于 main handler、preload 方法、`global.d.ts` 类型、领域 service 和渲染端调用。新增接口时按这条链一次完成。

## 7. 当前模块状态

V1 壳模块：工作台、实验方案、实验、样品、试剂、数据、文献、总结、设置。V1 记录读写链路已覆盖通用注册表、领域新建、方案草稿、实验计划、关系、附件、质量、回收和恢复。正式方案、正式配方和历史版本在 UI 与 main IPC 层均保持只读；旧 Protocol/实验设计服务保留为迁移过渡层，应用运行期不暴露其旧 IPC。
V1 领域服务：方案草稿/正式版本、六类样品字段、严格数字/日期/编号校验、样品制备事件生命周期、样品附件批量事务/全库引用索引/序列校验/准备—确认删除、样品 CSV 预检与逐行报告、样品视图命名空间、REA 试剂品类、PRD 商业库存、PREP 自配库存快照、三层严格 CSV、附件/关系/回收恢复、实验计划/实验记录、文献门禁/周报快照、迁移预检和 Git 快照均已接入 main/preload/renderer。旧 REC 配方写入入口已移除，解析器仅保留迁移适配用途。

性能与发布基线：5,000 条记录/50,000 个附件元数据基准、Electron 壳 E2E、NSIS 安装器和便携包均已有可重复脚本；完整迁移仍需使用真实旧库副本执行，兼容区演练只验证事务和回滚链路。首屏 renderer chunk 不包含 MDXEditor、remark/rehype 或 KaTeX，editor/reader 通过动态入口加载。

模块元数据目前分散在 `core/index.ts` 的 `applicationModules` 与 `App.tsx` 的 `ViewId`、`navigation`、`previewContent`。模块状态调整需同步这两处。

## 8. 2026-08-11 维护热点

当前工作区处于 V1 领域替换阶段。维护时保持以下一致性：

1. main、preload、`global.d.ts` 与 `App.tsx` 对 V1 记录使用 `records:list/get/create/saveSection`；正式版本写入只能走主窗口版本服务。
2. V1 索引仅扫描 `60_SciLoom数据`，启动绑定工作区后重建缓存，写入成功后刷新索引。
3. SQLite 缺少 FTS5 时使用结构化字段和正文的安全 LIKE 降级搜索。
4. `packages/testing/src/protocol.test.ts` 覆盖 Protocol-v2 创建、稳定组件 GUID、排序、步骤回收恢复、JSON 分支导入、正式补丁升级和草稿恢复。
5. `packages/testing/src/markdown-security.test.ts` 覆盖 KaTeX 清理顺序、10 类 callout、围栏、远程图片和协议边界；`ui-v1.test.tsx` 覆盖阅读器/编辑器/表格交互。
6. `architecture.md`、工作台流程和治理规则已同步为：Protocol 正式更新仅由桌面应用主窗口“更新正式版”执行；模块与配方继续使用候选、人工审核和精确升级口令。
7. `main.tsx` 只导入 V1 生效的 `styles.css`；旧领域样式已从 V1 壳移除。
8. 样品工作区的活动记录过滤由 `packages/core/src/v1.ts:isV1BusinessRecordPath` 统一执行；回收站、系统审计和迁移报告不进入业务列表或索引。样品回收使用主进程准备—确认令牌锁，附件响应绑定 `ownerKey + recordHash`，桌面 UI 状态保存侧栏、样品分栏比例和窗口普通边界。
9. `App.tsx` 的样品详情使用业务键强制隔离附件异步响应，标签输入处理中文 IME 组合事件；`styles.css` 使用不透明窗口、唯一滚动容器、36px 虚拟行和 900px 最小窗口，支持 `Ctrl+B` 侧栏切换。

处理新功能前先确定这次修改沿用哪套 API，并让 service、IPC、渲染端和测试在同一提交范围内收敛。

## 9. 测试与命令

| 命令 | 用途 |
|---|---|
| `pnpm typecheck` | 检查所有 TypeScript、React 与测试类型 |
| `pnpm test` | 运行领域、事务、迁移和 UI 测试 |
| `pnpm build` | 构建 main、preload 与 renderer |
| `pnpm test:e2e` | 构建后运行 Electron 壳端到端测试 |
| `pnpm audit:vault` | 运行科研数据库架构审计 |
| `pnpm audit:v1` | 仅审计 `60_SciLoom数据` 并启用严格模式 |
| `pnpm audit:licenses` | 校验上游复用登记、SPDX 文件头和许可证全文 |
| `pnpm package:win` | 构建 Windows 目录并生成便携 ZIP |
| `pnpm migration:rehearsal -- <旧库目录> --allow-blocked` | 真实旧库只读预检；阻断时输出完整清单并保持源库不变 |
| `pnpm migration:rehearsal -- <旧库目录> --product-csv=<商品清单> --attachment-csv=<附件清单>` | 回读人工清单；未知、重复、缺失、待确认标记和空必填字段直接阻断 |

测试归属：

- `protocol.test.ts`：旧领域兼容编辑、排序、事务回收恢复和正式更新。
- `v1-workspace.test.ts`：V1 记录目录、编号、事务保存、哈希冲突和指标。
- `protocol-v2-migration.test.ts`：Collection 原子迁移、候选作用域、运行归档与幂等。
- `load-main-pilots.test.ts`：在明确设置环境变量后写入当前科研库，用于 PCR/Gibson 真实装载验证。
- `App.test.tsx`：工作台、导航、Protocol 编辑、键盘、搜索、焦点、ARIA 与 WCAG AA 对比度。
- `markdown-security.test.ts`：KaTeX、callout、围栏、未知区块、链接和离线图片安全边界。
- `ui-v1.test.tsx`：阅读器、编辑器和虚拟表格交互。
- `reagent-v1.test.ts`：试剂品类、商业库存、自配库存、父级关系、日期/体积、配方快照和 CSV 预检。
- `window-registry.test.ts`：辅助窗口复用、多个 reader 和关闭注销。

## 10. 定向检索模板

在 `70_科研工作台应用/` 中使用：

```powershell
# 查某个 IPC 或领域方法
rg -n "方法名|ipc通道名" apps/desktop packages/protocol packages/testing

# 查某个科研库写入路径
rg -n "目录名|记录类型" packages/core packages/protocol apps/desktop/src/main

# 查某个页面或组件
rg -n "ViewId|组件函数名|界面文字" apps/desktop/src/renderer/src/App.tsx apps/desktop/src/renderer/src/App.test.tsx
```

每次变更入口、领域边界、IPC、数据路径、模块状态或测试归属时更新本文件。这样后续任务可从任务路由表进入 2–6 个文件，再用定向检索补足上下文。
