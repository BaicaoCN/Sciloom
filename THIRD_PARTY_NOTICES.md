# SciLoom V1 第三方复用声明

SciLoom V1 仅将 MIT 或 Apache-2.0 许可项目的算法与测试思路移植到 TypeScript，并在对应源文件保留固定提交链接、SPDX 标识和修改说明。

## 运行时依赖

- PapaParse 5.5.4：MIT；严格 RFC-4180 CSV 解析，依赖由 `package.json` 和 `pnpm-lock.yaml` 固定。

## 已登记上游

- PASTA-ELN：MIT；附件元数据提取器的注册、超时和结果白名单模式。
- SampleDB：MIT；嵌套结构差异计算、差异应用和字段路径错误聚合模式。
- LaminDB：Apache-2.0；版本族、内容哈希和来源追溯模式。

## 参考实现

eLabFTW、SciNote 和 Chemotion ELN 用于产品行为、测试场景和数据关系设计。其源代码不进入 SciLoom 分发包。

许可证全文与逐文件移植登记见 `docs/upstream-reuse.yaml`。
