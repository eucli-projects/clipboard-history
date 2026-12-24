> 归属：[开发工具与分支适配器总览](../README.md)

# 通用验证原子

本目录收纳与具体业务无关、可跨项目复用的长期验证工具。每个子目录都是一颗独立「验证原子」，拥有自己的入口、测试与说明；验证命令只依赖 Node 标准库、仓内 [`.dev-tools/common/localinst/`](../common/README.md) 自隔离工具与对应的语言工具链，不进入产品源码。

## 验证原子清单

| 工具 | 干嘛的 | 入口 |
| --- | --- | --- |
| [verify-static-lint](verify-static-lint/README.md) | 统一静态检查：`tsc --noEmit`、`eslint .`、`src-tauri` 与 `backend-rs` 双 Rust crate `cargo clippy -- -D warnings`；`--rust-test` 执行双 crate 单元测试 | `node verify-static-lint/run.mjs` |
| [verify-secret-scan](verify-secret-scan/README.md) | 基于 gitleaks 的静态密钥扫描，覆盖工作区、暂存区与全历史 | `node verify-secret-scan/run.mjs` |
| [verify-doc-check](verify-doc-check/README.md) | 基于 `edm` 的静态文档体检：死链、野文档、根 `README.md` 一跳直达硬门禁（`depth-exceeded`）与全部 Git 依赖锚点 | `node verify-doc-check/run.mjs` |
| [verify-isolation](verify-isolation/README.md) | 完整自隔离自检器：双并发侧车与双桌面实例、数据目录锁冲突、端口冲突、参数优先级（`CLI > Env > launch.local.json`）、哨兵零越界与停机清零 | `node verify-isolation/run.mjs` |
| [verify-ui-light](verify-ui-light/README.md) | 轻量前端档：`localinst` 隔离会话托管真实 backend-rs + Vite，原生 CDP 无头浏览器直连验证界面核心链路与后台 API，并核验端口关闭、哨兵零越界与源码零污染 | `node verify-ui-light/run.mjs` |
| [verify-ui-property](verify-ui-property/README.md) | 随机 UI 属性探索：固定种子驱动界面操作序列，逐步校验 0 控制台错误、根节点挂载与状态不失同步，失败可一键复现 | `node verify-ui-property/run.mjs` |
| [verify-testdata](verify-testdata/README.md) | 测试数据端到端验证：生成器自检 + `localinst` 隔离会话装载 showcase + 损坏/跨版本样本负向核验，硬核验端口关闭、哨兵零越界与源码零污染 | `node verify-testdata/run.mjs` |
| [verify-desktop-silent](verify-desktop-silent/README.md) | 完整静默实机档：`localinst` 隔离会话托管桌面客户端隔离副本，原生 CDP 校验 WebView2、侧车、数据落点、`single-instance.json` 收口与无可见窗口 | `node verify-desktop-silent/run.mjs` |

## `eucli-run` 封装入口

底层原子统一由仓根 `eucli-run.json` 的 `atom-*` 动作声明，封装层只按动作名串行调用，既可以通过 `node scripts/run-eucli-actions.mjs <动作名>` 直接驱动（与 GitHub Actions Windows 云端 CI 共享同一入口），也可以通过 `eucli-run` 调用：

| 封装 | 串行动作 | 用途 |
| --- | --- | --- |
| `verify-static` | `atom-static-lint` → `atom-secret-scan` → `atom-doc-check` → `atom-version-check` | 静态检查、密钥扫描、文档一跳门禁与版本一致性 |
| `verify-unit` | `atom-test-build` → `atom-test-unit` → `atom-test-property` → `atom-test-rust` → `atom-test-secret-scan` → `atom-test-doc-check` → `atom-test-testdata` → `atom-test-localinst` → `atom-test-ci-route` → `atom-test-dev-preview` | 构建脚本单测、前端单测、属性测试、Rust 测试、密钥扫描、文档体检、测试数据工具、自隔离、云端路由与 `dev-preview` 离线自测 |
| `verify-ui-fast` | `atom-ui-light` → `atom-ui-property` | 轻量界面链路 + 随机 UI 属性探索 |
| `verify-instances` | `ci-route`（默认路由至云端 CI） | 默认接管/触发云端 CI 全量实机自隔离验收 |
| `verify-instances-local` | `atom-verify-isolation` → `atom-inst-testdata` → `verify-ui-fast` → `atom-desktop-silent` | 本机兜底与 Windows 云端 CI 实际执行的实机自隔离验收 |
| `verify-all` | `ci-route`（默认路由至云端 CI） | 默认接管/触发云端 CI 整仓全量验收 |
| `verify-all-local` | `verify-static` → `verify-unit` → `verify-instances-local` | 本机兜底的全量收口：静态、单测与全部实机隔离验收 |
| `verify-fast` | `verify-static` → `atom-test-property` → `atom-ui-light` | 静态检查、属性测试与轻量界面链路 |

在仓库根运行封装：

```text
node scripts/run-eucli-actions.mjs --list
node scripts/run-eucli-actions.mjs verify-static
node scripts/run-eucli-actions.mjs verify-unit
node scripts/run-eucli-actions.mjs package
node scripts/run-eucli-actions.mjs verify-instances
node scripts/run-eucli-actions.mjs verify-instances-local

eucli-run run clipboard-history verify-static
eucli-run run clipboard-history verify-unit
eucli-run run clipboard-history verify-instances
eucli-run run clipboard-history verify-instances-local
eucli-run run clipboard-history verify-all
eucli-run run clipboard-history verify-all-local
eucli-run run clipboard-history verify-fast
```

封装统一由 `scripts/run-eucli-actions.mjs` 读取 `eucli-run.json` 并按动作名串行执行，支持 `--list`、`--manifest <path>`，失败立即透传子进程非零退出码；任意封装也可嵌套引用其他封装，循环引用与超深嵌套会被拒绝。默认路由由 [`.dev-tools/ci-route/`](../ci-route/README.md) 负责；GitHub Actions Windows 云端 CI 直接串行执行 `verify-static` → `verify-unit` → `package` → `verify-instances-local`（避免触发 `ci-route` 防递归守卫）。

## 属性测试种子

- `atom-test-property`（`pnpm run test:property`）默认固定种子 `20261211` 与 200 次运行，可用 `PROPERTY_SEED`、`PROPERTY_NUM_RUNS` 切换深度探索；
- `atom-ui-property` 默认固定种子与 30 步，可用 `--seed`、`--steps` 重放或加大探索；
- Rust `proptest` 统一关闭失败持久化（`failure_persistence: None`），不会在源码树残留 `proptest-regressions/`。

<!-- edm-dep: eucli-run.json @ efd772b6534d -->
