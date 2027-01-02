# clipboard-history

剪贴板历史管理的 Fast Window v5 桌面应用（Tauri v2 壳 + React/Vite 前端 + Rust sidecar 架构），全面对齐 `eucli-repo-base` 与 `eucli-test-base` 开发治理底座（模板版本以 `eucli-templates.json` 为唯一事实源）。

**职责边界**
- 负责：记录、检索、收藏本机剪贴板历史，并向宿主提供快捷入口。
- 不负责：人工维护远程发布凭据（商店化封装、校验、GitHub Release 发布与商店目录更新由本仓 GitHub Actions 云端发布流程 `.github/workflows/release.yml` 依托 `eucli-projects/fast-window-release-workflows` 完成，零外部私有 CLI 依赖）。

## 场景速查（先用现成工具，不另起炉灶）

- **本地看桌面效果 / 目检**：用 [dev-preview](.dev-tools/dev-preview/README.md) 一键拉起隔离桌面实例（默认灌入 `showcase` 预设，静默模式自动禁用宿主剪贴板监听），不散装起进程。
- **造客户端测试数据**：优先用 [应用测试数据生成器 (`eucli-testdata`)](.dev-tools/eucli-testdata/README.md)（`showcase` / `minimal` / `stress` / `faults` 预设与主题原子），缺场景往生成器里补，不手拼假数据。
- **改动验收**：统一经 [run-actions](.dev-tools/cmd/run-actions/README.md) 驱动 `eucli-run.json` 动作（轻检跑本机 `verify-static` / `verify-unit` / `verify-fast`，重型真机 `verify-instances` / `verify-all` 默认经 [ci-route](.dev-tools/cmd/ci-route/README.md) 走云端 CI 并在结束后自动归档日志，可随时用 `ci-logs-sync` 补拉最近 100 次云端日志）。

## 完整总目录

### 一、开发与配置（[文档总索引](docs/README.md)）

| 章节 | 干嘛的 | 什么时候翻阅 |
| --- | --- | --- |
| [开发、构建与测试](docs/development.md) | 本地启动、Rust sidecar / Tauri 构建、全量原子与封装验收清单、云端 CI 协作流 | 初次接手、本地开发、跑验证或提 PR 时 |
| [开发配置 (`dev/`)](dev/README.md) | 本机编译产物与发版包输出目录覆盖规则 | 需要把构建/打包输出改到自定义目录时 |
| [启动配置 (`launch/`)](launch/README.md) | 同机多实例隔离标识、数据目录与开发服务器端口配置 | 本机多分支或同时运行多份实例时 |

### 二、纯 Go 治理底座、造数与本地预览工具（[开发工具总索引](.dev-tools/README.md)）

| 工具 / 模块 | 干嘛的 | 什么时候翻阅 |
| --- | --- | --- |
| [共享支撑底座 (`common/`)](.dev-tools/common/README.md) | 纯标准库 Go 公共底座（`toolutil`/`localinst`/`testdatagen`/`ciroute`/`cilogs`/`actionrunner`/`preview`）与原生 CDP/应用支撑（`node-cdp/`、`node-app/`） | 维护或新增验证原子、造数主题与原生 CDP 自动化脚本时 |
| [跨平台动作执行器 (`run-actions`)](.dev-tools/cmd/run-actions/README.md) | 读取 `eucli-run.json` 顺序或有界并行编排薄封装动作，防循环调用并透传退出码 | 本地或云端 CI 触发组合验证动作时 |
| [云端 CI 路由器 (`ci-route`)](.dev-tools/cmd/ci-route/README.md) | 重型验证默认云端 CI 路由器（自动接管/触发云端，跑完自动归档日志，保留 `*-local` 本机兜底） | 理解或排查 `verify-all` / `verify-instances` 路由行为时 |
| [云端日志滚动档案 (`ci-logs`)](.dev-tools/cmd/ci-logs/README.md) | 增量拉取最近 100 次云端测试与发版完整日志、作业耗时与汇总索引，自适应单仓/多分支空间落点并自带局部忽略 | 定期复盘云端耗时瓶颈、偶发抖动与历史失败根因时 |
| [底座造数参考 CLI (`cmd/eucli-testdata`)](.dev-tools/cmd/eucli-testdata/README.md) | `eucli-test-base` 纯 Go 确定性造数引擎命令行参考入口 | 核对 Go 造数底座契约或外部目录注入机制时 |
| [应用测试数据生成器 (`eucli-testdata`)](.dev-tools/eucli-testdata/README.md) | 剪贴板历史客户端测试数据生成器：零依赖 Node ESM，覆盖富内容展示、压力分布与故障样本（固定种子、安全重置） | 需要铺设可复现剪贴板历史测试数据时 |
| [本地隔离预览启动器 (`dev-preview`)](.dev-tools/dev-preview/README.md) | 本地隔离桌面预览启动器：按需构建、自动灌数、分配 CDP 端口、静默禁用宿主监听并在退出时自动回收 | 一键拉起本地隔离桌面预览或界面目检时 |

### 三、基础底座验证原子（`eucli-test-base` 纯标准库 Go）

| 验证原子 | 干嘛的 | 覆盖边界 |
| --- | --- | --- |
| [verify-static-lint](.dev-tools/cmd/verify-static-lint/README.md) | Go 静态门禁原子 | `.dev-tools` 模块的 `gofmt`、`go build`、`go vet` 与 `golangci-lint`（14 项 v2 基线 + `depguard` + `forbidigo`） |
| [verify-secret-scan](.dev-tools/cmd/verify-secret-scan/README.md) | 静态密钥扫描原子 | 工作区、暂存区与全量历史 `gitleaks` 脱敏扫描及运行时陷阱负向反证 |
| [verify-doc-check](.dev-tools/cmd/verify-doc-check/README.md) | 静态文档体检原子 | `edm` 严格模式死链、野文档、根 `README.md` 一跳硬门禁与双项负向反证 |
| [verify-ssot](.dev-tools/cmd/verify-ssot/README.md) | 单一事实源通用基线与定制引导原子 | 校验现存根清单版本一致性（拦截畸形清单与漂移）并输出五类单一事实源按仓核查方向（支持 `--json`） |
| [verify-lint-baseline](.dev-tools/cmd/verify-lint-baseline/README.md) | 多栈严格 Lint 配置基线与定制引导原子 | 递归校验全仓 Rust（`backend-rs/Cargo.toml`、`src-tauri/Cargo.toml`）、TypeScript（`tsconfig.json`/`eslint.config.mjs`）严格 Lint 基线（`LINT-09/10/11`） |
| [verify-timeout-baseline](.dev-tools/cmd/verify-timeout-baseline/README.md) | 防硬编码超时反模式基线与定制引导原子 | 全仓扫描非测试 Go 与 JS/TS（含 `.mjs`）源码中裸写硬编码超时字面量（`AP-01`） |
| [verify-test-system](.dev-tools/cmd/verify-test-system/README.md) | 测试体系合规元自检原子 | 全量技术栈无关硬规范（导入隔离 `ISO-01/02/03`、单文件行数上限 `SIZE-01`、模板印记 `TPL-01`、工作流 `CI-01/02`、`.golangci.yml`/密钥/Git/文档树与确定性约束） |
| [verify-isolation](.dev-tools/cmd/verify-isolation/README.md) | 底座自隔离与进程树自检原子 | Go 隔离底座并发隔离、目录锁与端口冲突拒绝、参数优先级、孙进程树清零与工作区零污染 |
| [verify-testdata](.dev-tools/cmd/verify-testdata/README.md) | 底座造数基线与契约自检原子 | 通用基线 + 模板提示：`--static` 快速目录核验与模板提示接入 `verify-static-readonly`，全套确定性字节指纹、`--append` 防重保旧、受保护路径守卫与 `clean` 安全回收接入 `verify-instances-local` |
| [verify-repro-build](.dev-tools/cmd/verify-repro-build/README.md) | 可复现构建验收原子 | 双独立缓存 SHA-256 逐字节一致核验（默认核验 `.dev-tools/cmd/run-actions`，支持 `--build-cmd` 通用归档比对） |
| [verify-benchmark](.dev-tools/cmd/verify-benchmark/README.md) | 性能基准与基线回归原子 | 预热 + 多轮采样中位数/P95 绝对耗时阈值与基线 JSON 回归退化双重门禁 |

### 四、按仓定制可运行占位入口（`verify-placeholders`）

下列入口保留 `eucli-test-base` 中与本仓真实适用且尚未完全自动化落位的 4 项占位并接入 `verify-instances-local`（已实装覆盖的 `verify-frontend-governance`、`verify-functional`、`verify-service-auth`、`verify-subprocess-safety` 以及不适用的 `verify-extension-install`、`verify-security-policy` 已按规范裁剪）：

| 占位入口 | 对应主题 | 什么时候翻阅 |
| --- | --- | --- |
| [verify-data-migration](.dev-tools/cmd/verify-data-migration/README.md) | 数据迁移与故障恢复安全 | 补齐跨版本升级备份回滚、缺步中断与坏备份安全端到端实测时 |
| [verify-build-cache](.dev-tools/cmd/verify-build-cache/README.md) | 云端构建缓存配置与同仓互通 | 核对日常 CI 与发版流跨栈（Rust/pnpm/Go）缓存复用与隔离门禁时 |
| [verify-path-centralization](.dev-tools/cmd/verify-path-centralization/README.md) | 路径与文件名函数化归口（去硬拼接） | 收敛配置、数据、图片与单实例文件路径入口函数并补齐静态门禁时 |
| [verify-visual-tokens](.dev-tools/cmd/verify-visual-tokens/README.md) | 视觉色号与间距设计令牌化（去硬编码） | 补齐前端组件与样式零硬编码色号与间距令牌静态门禁时 |

### 五、应用栈与原生 CDP 桌面实机插件原子（[应用验证插件](.dev-tools/general-verification-tools/README.md)）

| 验证原子 | 干嘛的 | 覆盖边界 |
| --- | --- | --- |
| [verify-app-lint](.dev-tools/general-verification-tools/verify-app-lint/README.md) | 前端与双 Rust crate 静态检查插槽 | `tsc`、类型感知 ESLint（含治理棘轮与悬空 Promise 门禁）、`src-tauri` 与 `backend-rs` 双 crate `clippy` 与 `--rust-test` |
| [verify-app-isolation](.dev-tools/general-verification-tools/verify-app-isolation/README.md) | 真实侧车与桌面双开隔离自检（真机） | 同机双 `backend-rs` 侧车与双桌面并发隔离、目录锁（`CLIPBOARD_HISTORY_DATA_DIR_IN_USE`）、端口冲突、跨实例令牌拒绝与参数优先级 |
| [verify-app-testdata](.dev-tools/general-verification-tools/verify-app-testdata/README.md) | 应用测试数据端到端验收（真机） | `eucli-testdata` 自检、隔离装载 `showcase` 与真实 `backend-rs` + Vite + CDP 核验、损坏/跨版本样本负向反证 |
| [verify-ui-light](.dev-tools/general-verification-tools/verify-ui-light/README.md) | 轻量前端档隔离验证（真机） | 隔离 Vite + 真实 `backend-rs` + 无头浏览器原生 CDP 核心界面与后台链路 |
| [verify-ui-property](.dev-tools/general-verification-tools/verify-ui-property/README.md) | 随机 UI 属性探索（真机） | 固定种子无头浏览器原生 CDP 随机交互序列与逐步时序不变量校验 |
| [verify-desktop-silent](.dev-tools/general-verification-tools/verify-desktop-silent/README.md) | 完整静默实机档验证（真机） | 真实 Tauri 桌面副本 + WebView2 CDP + 侧车、`single-instance.json` 收口与无可见窗口 |

## 发布（Release）

- **默认方式（云端发布）**：手动触发 `.github/workflows/release.yml`（依托 `eucli-projects/fast-window-release-workflows`，零外部私有 CLI 依赖）。预演执行 `gh workflow run release.yml -f dry_run=true`，正式发布执行 `gh workflow run release.yml`；成品会发布到本仓 GitHub Releases，并自动更新 `eucli-projects/fast-window-plugins-download` 的 `catalog.json`（组织公开仓自动继承 `INDEX_REPO_TOKEN`）。
- **可选方式（本地发布）**：仅在明确要求本地执行时，先运行 `pnpm run build:app:package` 产出原始成品包，再使用同一套零依赖 Layer-2 `eucli-projects/fast-window-release-workflows` 引擎执行 `node <fast-window-release-workflows>/bin/fw-release.mjs app --core <release-workflows> --repo . --app-dir . --raw-zip <zip> --dry-run`（移除 `--dry-run` 为正式执行），不使用已退役的旧版外部发布 CLI。

<!-- edm-dep: eucli-run.json @ 7ebe9ee3ca36 -->
