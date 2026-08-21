# SciLoom 局部工作说明

本文件适用于 `70_科研工作台应用/`。仓库根目录 `AGENTS.md` 的治理、门禁、日志与版本控制规则继续生效。

## 开始修改前

1. 先读 `docs/code-map.md`，按“改动目标 → 最小文件集”定位代码。
2. 默认检索范围限定为 `70_科研工作台应用/apps/`、`70_科研工作台应用/packages/`、相关配置和对应测试。
3. `node_modules/`、`out/`、`release/`、`coverage/`、`.vite/` 与 `.cache/` 都是依赖或派生产物。
4. 当前源码可能处于接口迁移中；先运行 `pnpm typecheck` 记录基线，再判断本次改动引入的差异。

## 跨层同步规则

- IPC 变更同步检查：`apps/desktop/src/main/index.ts`、`apps/desktop/src/preload/index.ts`、`apps/desktop/src/renderer/src/global.d.ts`、领域 service、渲染端调用和测试。
- Protocol 数据形状变更同步检查：`packages/schemas/src/index.ts`、`packages/schemas/protocol/protocol.schema.yaml`、`packages/protocol/src/`、渲染端局部类型和测试夹具。
- 科研库写入统一经过 `VaultRepository.transaction()`；路径由主进程或领域 service 推导。
- 正式方案更新、发布模块与发布配方继续受仓库根目录的人工门禁约束。
- 新增或调整入口、IPC、领域边界、数据路径、测试归属时，同步更新 `docs/code-map.md`。

## 最小验证

在 `70_科研工作台应用/` 中依次运行：

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm audit:vault
```

涉及真实科研库试点装载的测试使用独立环境开关，具体入口见 `packages/testing/src/load-main-pilots.test.ts`。
