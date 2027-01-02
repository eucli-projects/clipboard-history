> 归属：[文档总索引](README.md)

# 开发、构建与测试

本应用采用 Tauri v2（Rust）+ React/Vite（pnpm）+ Rust sidecar（`backend-rs/`）架构，开发治理与测试底座对齐 `eucli-repo-base` 与 `eucli-test-base`（模板版本以 `eucli-templates.json` 为准，`.dev-tools/` 纯标准库 Go 底座 + 应用栈与原生 CDP 插件原子）。完整脚本清单以 `package.json` 为准，应用声明以 `fw-app.json` 为准。

如需自定义输出目录或多实例并行调试，先看 [dev/README.md](../dev/README.md) 与 [launch/README.md](../launch/README.md)。

## 常用开发与构建入口

```powershell
pnpm run tauri:dev           # 开发启动（前端端口按 launch/launch.local.json 对齐）
pnpm run build:backend       # 编译 Rust sidecar
pnpm run build:ui            # backend + vite + resources
pnpm run build:app:dev       # 装配开发态程序目录
pnpm run build:app           # 装配正式态程序目录
pnpm run apps:version:check  # 校验版本号一致性
```

## 自动化验证

本地与云端共享同一套基于仓根 `eucli-run.json` 的动作清单，既可以通过 `eucli-run` 调用，也可以直接通过 `.dev-tools/cmd/run-actions` 运行：

| 命令 | 用途 |
| --- | --- |
| `go -C .dev-tools run ./cmd/run-actions --root .. --list` | 查看全部可用动作名 |
| `go -C .dev-tools run ./cmd/run-actions --root .. verify-static` | 静态门禁：先并行跑只读门禁 `verify-static-readonly`（Go 静态检查 + 密钥扫描 + 文档一跳门禁 + `verify-ssot` + `verify-lint-baseline` + `verify-timeout-baseline` + `verify-testdata --static` + `verify-test-system` + 版本一致性），再串行跑 `atom-app-lint`（TS/ESLint/双 Rust crate Clippy） |
| `go -C .dev-tools run ./cmd/run-actions --root .. verify-unit` | 全量单测与属性测试（Go `.dev-tools`、双 Rust crate、构建脚本、前端单测、属性测试与应用插件自测） |
| `go -C .dev-tools run ./cmd/run-actions --root .. verify-fast` | 本地快速闭环：`verify-static` → `verify-unit` |
| `go -C .dev-tools run ./cmd/run-actions --root .. dev-preview` | 一键拉起零污染本地隔离桌面预览实例（详情见 [.dev-tools/dev-preview/README.md](../.dev-tools/dev-preview/README.md)） |
| `go -C .dev-tools run ./cmd/run-actions --root .. package` | 正式编译并装配 Windows 商店基础成品包（zip） |
| `go -C .dev-tools run ./cmd/run-actions --root .. verify-instances` | 默认路由到云端 CI 执行全量自隔离实机验收（未提交/未推送时拦截并提示，复用已有结果或按 30 秒间隔接管） |
| `go -C .dev-tools run ./cmd/run-actions --root .. verify-instances-local` | 本机兜底：Go 底座隔离/造数/可复现构建/性能基准 + 4 项占位入口 + 应用实机验收（`verify-app-isolation` → `verify-app-testdata` → `verify-ui-light` → `verify-ui-property` → `verify-desktop-silent`） |
| `go -C .dev-tools run ./cmd/run-actions --root .. ci-status` | 查看云端 CI 最近 5 次运行状态（`gh run list --limit 5`） |
| `go -C .dev-tools run ./cmd/run-actions --root .. ci-watch` | 以 30 秒轮询间隔跟随云端 CI 运行并在失败时返回非零退出码（`gh run watch --interval 30 --exit-status`） |
| `go -C .dev-tools run ./cmd/run-actions --root .. ci-logs-sync` | 增量同步最近 100 次云端测试与发版运行日志及耗时索引（自适应落点，详见 [`.dev-tools/cmd/ci-logs/README.md`](../.dev-tools/cmd/ci-logs/README.md)） |
| `eucli-run run clipboard-history verify-all` | 默认路由到云端 CI 执行整仓全量验收（复用已有结果或按 30 秒间隔接管） |
| `eucli-run run clipboard-history verify-all-local` | 本机兜底：整仓全量验收（`verify-static` → `verify-unit` → `verify-instances-local`） |
| `eucli-run run clipboard-history testdata-list` | 查看应用测试数据生成器预设与主题清单 |

常用单点入口：

```powershell
pnpm run test:build          # 构建与打包脚本单测
pnpm run test:unit           # 前端 Vitest 契约单测（包含属性测试套件）
pnpm run test:property       # 仅运行 TS fast-check 属性测试
pnpm run lint                # 前端与双 Rust crate 静态检查（tsc + eslint + 双 crate clippy）
go -C .dev-tools test -count=1 ./...                                        # Go 治理底座全量自测
go -C .dev-tools run ./cmd/verify-static-lint --root ..                     # Go 静态门禁
go -C .dev-tools run ./cmd/verify-secret-scan --root .. --mode all          # 静态密钥扫描
go -C .dev-tools run ./cmd/verify-doc-check --root ..                       # 静态文档体检与一跳直达硬门禁
go -C .dev-tools run ./cmd/verify-test-system --root ..                     # 测试体系合规元自检
node .dev-tools/general-verification-tools/verify-app-lint/run.mjs --rust-test  # 双 Rust crate 单测与 proptest
go -C .dev-tools run ./cmd/run-actions --root .. atom-test-app-plugins      # Node 插件与测试数据生成器全量自测
```

属性测试默认固定种子，失败可精确复现；需要深度探索时通过环境变量切换：

```powershell
$env:PROPERTY_SEED = '42'; $env:PROPERTY_NUM_RUNS = '1000'; pnpm run test:property
```

## 仓内自隔离实机验证

全部应用级实机验证基于仓内零依赖 [`.dev-tools/common/node-cdp/`](../.dev-tools/common/README.md) 会话驱动，无需任何外部租约守护进程；支持同机多实例并发、哨兵用户主目录零越界核验、端口关闭核验与源码仓零污染核验：

```powershell
# 完整自隔离自检：双侧车/双桌面并发、数据目录锁冲突、端口冲突、参数优先级（CLI > Env > launch.local.json）
node .dev-tools/general-verification-tools/verify-app-isolation/run.mjs

# 轻量前端档：真实 backend-rs + Vite，原生 CDP 无头浏览器验证界面与后台链路
node .dev-tools/general-verification-tools/verify-ui-light/run.mjs

# 随机 UI 属性探索：固定种子驱动随机界面操作，逐步校验时序不变量
node .dev-tools/general-verification-tools/verify-ui-property/run.mjs
node .dev-tools/general-verification-tools/verify-ui-property/run.mjs --seed 42 --steps 80

# 测试数据端到端：生成器自检 + 隔离会话装载 showcase + 故障样本负向核验
node .dev-tools/general-verification-tools/verify-app-testdata/run.mjs

# 完整静默实机档：隔离桌面副本，原生 CDP 验证 WebView2、侧车、数据落点与无可见窗口
node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs
```

验证全程开启 `CLIPBOARD_HISTORY_DISABLE_OS_MONITOR=1` / `-disable-os-monitor`，绝不读写宿主机系统剪贴板；优先复用已装配包（`dist-app/v5-windows/package/`）或 `src-tauri/binaries` 中未陈旧的 sidecar，避免云端 CI 重复编译。

应用验证插件的职责与参数见 [.dev-tools/general-verification-tools/README.md](../.dev-tools/general-verification-tools/README.md)，默认云端 CI 路由机制见 [.dev-tools/cmd/ci-route/README.md](../.dev-tools/cmd/ci-route/README.md)。

## Windows 云端 CI 与分支协作流

仓库通过 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 在 GitHub Actions `windows-latest` 上运行完整云端验证（直接调用 `go -C .dev-tools run ./cmd/run-actions --root ..`）：

- **云端自动执行**：`verify-static` → `verify-unit` → `package` → `verify-instances-local`（`runner.os == 'Windows'`，复用成品包零重复编译执行全量 Go 底座与应用级实机验收，避免触发 `ci-route` 防递归守卫），并上传 14 天构建产物。同时由独立轻量工作流 [`.github/workflows/doc-check.yml`](../.github/workflows/doc-check.yml) 调用 `eucli-doc-manager` 共享可复用工作流在十余秒内完成严格文档体检（纯 `**/*.md` 文档变更自动跳过重型 `ci.yml`）。

推荐日常协作流程：

```powershell
# 1. 从最新 main 开独立开发分支（main 保持干净，不直接提交）
git switch main
git pull --ff-only
git switch -c feat/your-feature

# 2. 本地改完后推分支并发起 PR，自动触发云端 Windows CI 全检、打包与实机验证
git push -u origin feat/your-feature
gh pr create --base main --head feat/your-feature
go -C .dev-tools run ./cmd/run-actions --root .. ci-status
go -C .dev-tools run ./cmd/run-actions --root .. ci-watch
```

<!-- edm-dep: package.json @ b4c7748c093e -->
<!-- edm-dep: fw-app.json @ d6096cba72a1 -->
<!-- edm-dep: eucli-run.json @ 7ebe9ee3ca36 -->
