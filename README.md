# SciLoom

SciLoom V1 是科研数据库的单用户离线桌面应用。Markdown 与 YAML 保持为正式数据源，SQLite 提供可重建索引；应用通过固定 V1 导航管理工作台、实验方案、实验、样品、试剂、数据、文献、总结和设置。

完整产品、架构、现状与路线图见 [`docs/SciLoom_V1_开发交接文档_2026-08-21.md`](docs/SciLoom_V1_开发交接文档_2026-08-21.md)，代码导航见 [`docs/code-map.md`](docs/code-map.md)。后续修改先按交接文档确认当前有效需求，再按“改动目标 → 最小文件集”定位入口。

## 启动

```powershell
pnpm install
pnpm dev
```

首次启动时选择科研数据库根目录。开发环境会自动识别本目录的父目录。

## 数据边界

- 应用源码：`70_科研工作台应用/`
- V1 业务数据：`60_SciLoom数据/`
- 旧科研库：仅由首次迁移向导只读访问，开发和验收期间保持原位
- SQLite 索引和应用设置：Windows 本地应用数据目录

正式方案由 SciLoom 主窗口的准备—差异—确认流程生成；旧 Protocol 服务只保留为迁移期只读解析适配器。

## Windows 发行

```powershell
pnpm package:win
```

命令生成 `release/win-unpacked/`、带时间戳的 `release/SciLoom-<版本>-x64-portable-<时间>.zip` 和可直接打开的 `release/SciLoom-<版本>-x64-portable/`。便携目录中的 `SciLoom.exe` 是唯一运行入口，也可以双击 `启动 SciLoom.cmd`。
