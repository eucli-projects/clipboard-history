> 归属：[开发工具总索引](../README.md)

# general-verification-tools：应用栈与原生 CDP 验证插件

本目录存放 `clipboard-history` 专属的插件式验证原子（与 `.dev-tools/cmd/` 中的纯 Go `eucli-test-base` 通用底座互补，模板版本见 `eucli-templates.json`）。每颗原子独立可执行、自带离线单测，并统一通过仓根 `eucli-run.json` 与 `.dev-tools/cmd/run-actions` 编排。

## 插件原子清单

| 原子 | 入口 | 职责 |
| --- | --- | --- |
| [`verify-app-lint`](verify-app-lint/README.md) | `node .dev-tools/general-verification-tools/verify-app-lint/run.mjs` | 前端与双 Rust crate 静态检查插槽：`tsc --noEmit`、类型感知 ESLint、`src-tauri` 与 `backend-rs` 双 crate `cargo clippy --all-targets -- -D warnings`；`--rust-test` 复用零污染保护跑双 crate Rust 单测 |
| [`verify-app-isolation`](verify-app-isolation/README.md) | `node .dev-tools/general-verification-tools/verify-app-isolation/run.mjs` | 真实 `backend-rs` 侧车与真实 Windows Tauri 桌面双开并发隔离、目录锁（`CLIPBOARD_HISTORY_DATA_DIR_IN_USE`）/端口冲突拒绝、跨实例令牌拒绝、参数优先级与零污染校验 |
| [`verify-app-testdata`](verify-app-testdata/README.md) | `node .dev-tools/general-verification-tools/verify-app-testdata/run.mjs` | 应用 `eucli-testdata` 自检、隔离会话装载 `showcase` 与真实 `backend-rs` + Vite + 无头浏览器核验、冻结异常/未来版本样本负向反证与安全回收 |
| [`verify-ui-light`](verify-ui-light/README.md) | `node .dev-tools/general-verification-tools/verify-ui-light/run.mjs` | 轻量前端档隔离验收：隔离会话 + 真实 `backend-rs` + Vite + 原生零依赖 CDP 验证核心界面与后台 API 链路 |
| [`verify-ui-property`](verify-ui-property/README.md) | `node .dev-tools/general-verification-tools/verify-ui-property/run.mjs` | 界面级随机属性探索：固定种子驱动原生 CDP 多步交互并逐步校验硬不变量，失败留证轨迹与复现命令 |
| [`verify-desktop-silent`](verify-desktop-silent/README.md) | `node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs` | 完整静默实机档：隐藏窗口拉起真实桌面副本与原生 WebView2 CDP，核验隔离、真机就绪与进程树清零 |

## 组合验收入口（`eucli-run.json`）

通过 `go -C .dev-tools run ./cmd/run-actions --root .. <动作名>` 或 `eucli-run run clipboard-history <动作名>` 调用：

| 封装 | 说明 |
| --- | --- |
| `verify-static` | Go 静态门禁 + 前端/双 Rust crate 静态检查 + 密钥扫描 + 文档一跳门禁 + `verify-ssot` + `verify-lint-baseline` + `verify-timeout-baseline` + `verify-testdata --static` + `verify-test-system` + 版本一致性 |
| `verify-unit` | Go `.dev-tools` 全量自测 + 双 Rust crate 单测/proptest + 构建脚本单测 + 前端 Vitest 单测与属性测试 + 应用验证插件自测 |
| `verify-fast` | `verify-static` → `verify-unit` |
| `verify-ui-fast` | `atom-ui-light` → `atom-ui-property` |
| `verify-placeholders` | 运行本仓保留的 4 项定制占位提示入口 |
| `verify-instances` | 经 `cmd/ci-route` 默认路由到云端 CI（本机兜底 `verify-instances-local`） |
| `verify-all` | 经 `cmd/ci-route` 默认路由到云端 CI（本机兜底 `verify-all-local`） |

## 属性测试种子

- `atom-test-property`（`pnpm run test:property`）默认固定种子 `20261211` 与 200 次运行，可用 `PROPERTY_SEED`、`PROPERTY_NUM_RUNS` 切换深度探索；
- `atom-ui-property` 默认固定种子与 30 步，可用 `--seed`、`--steps` 重放或加大探索；
- Rust `proptest` 统一关闭失败持久化（`failure_persistence: None`），不会在源码树残留 `proptest-regressions/`。

## 自测

```powershell
go -C .dev-tools run ./cmd/run-actions --root .. atom-test-app-plugins
```

<!-- edm-dep: eucli-run.json @ 7ebe9ee3ca36 -->
