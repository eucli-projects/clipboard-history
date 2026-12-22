> 归属：[文档总索引](README.md)

# 开发、构建与测试

本应用采用 Tauri v2（Rust）+ React/Vite（pnpm）+ Rust sidecar（`backend-rs/`）架构。完整脚本清单以 `package.json` 为准，应用声明以 `fw-app.json` 为准。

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

本地与云端共享同一套基于仓根 `eucli-run.json` 的动作清单，既可以通过 `eucli-run` 调用，也可以直接通过仓库内置的零依赖动作执行器运行：

| 命令 | 用途 |
| --- | --- |
| `node scripts/run-eucli-actions.mjs --list` | 查看全部可用动作名 |
| `node scripts/run-eucli-actions.mjs verify-static` | 静态门禁：TS/ESLint/双 Rust crate Clippy + 密钥扫描 + 版本一致性 |
| `node scripts/run-eucli-actions.mjs verify-unit` | 全量单测与属性测试（构建脚本、前端、属性测试、双 Rust crate、密钥扫描与测试数据工具自测） |
| `node scripts/run-eucli-actions.mjs package` | 正式编译并装配 Windows 商店基础成品包（zip） |
| `node scripts/run-eucli-actions.mjs ci-status` | 查看云端 CI 最近 5 次运行状态（`gh run list --limit 5`） |
| `node scripts/run-eucli-actions.mjs ci-watch` | 以 30 秒轮询间隔跟随云端 CI 运行并在失败时返回非零退出码（`gh run watch --interval 30 --exit-status`） |
| `eucli-run run clipboard-history verify-fast` | 本地快速闭环：静态检查 + 属性测试 + 轻量界面验收 |
| `eucli-run run clipboard-history verify-all` | 本地整仓全量验收：静态 + 全部单测 + 界面快检 + 测试数据实机 + 完整静默实机档 |
| `eucli-run run clipboard-history testdata-list` | 查看测试数据生成器预设与主题清单 |

常用单点入口：

```powershell
pnpm run test:build          # 构建与打包脚本单测
pnpm run test:unit           # 前端 Vitest 契约单测（包含属性测试套件）
pnpm run test:property       # 仅运行 TS fast-check 属性测试
pnpm run lint                # 统一静态检查（tsc + eslint + 双 Rust crate clippy）
node .dev-tools/general-verification-tools/verify-secret-scan/run.mjs       # 静态密钥扫描
node .dev-tools/general-verification-tools/verify-static-lint/run.mjs --rust-test  # 双 Rust crate 单测与 proptest

# 测试数据：生成器能力清单与单元测试
node .dev-tools/eucli-testdata/cli.mjs list
node --test ".dev-tools/eucli-testdata/tests/**/*.test.mjs" ".dev-tools/general-verification-tools/verify-testdata/**/*.test.mjs"
```

属性测试默认固定种子，失败可精确复现；需要深度探索时通过环境变量切换：

```powershell
$env:PROPERTY_SEED = '42'; $env:PROPERTY_NUM_RUNS = '1000'; pnpm run test:property
```

## 双模隔离沙箱验证

轻量前端档与完整静默实机档都经本机 `eucli-inst` 申请租约、分配端口与隔离目录，并核验租约释放、端口关闭与源码仓零污染：

```powershell
# 轻量前端档：真实 backend-rs + Vite，无头浏览器验证界面与后台链路
node .dev-tools/general-verification-tools/verify-ui-light/run.mjs

# 随机 UI 属性探索：固定种子驱动随机界面操作，逐步校验时序不变量
node .dev-tools/general-verification-tools/verify-ui-property/run.mjs
node .dev-tools/general-verification-tools/verify-ui-property/run.mjs --seed 42 --steps 80

# 测试数据端到端：生成器自检 + 租约装载 showcase + 故障样本负向核验
node .dev-tools/general-verification-tools/verify-testdata/run.mjs

# 完整静默实机档：隔离桌面副本，CDP 验证 WebView2、侧车、数据落点与无可见窗口
# 未显式指定 --app-dir 时自动选择不陈旧于源码的最新装配包，缺失或陈旧时自动构建 dev 包
node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs
```

`verify-ui-light` 与 `verify-ui-property` 在 backend-rs 源码晚于已编译 sidecar 时会自动重建，避免沿用过旧二进制；`--skip-build` 可显式关闭该行为。

两份清单分别位于 `launch/eucli-inst.toml` 与 `launch/eucli-inst-desktop.toml`；验证全程不向宿主机系统剪贴板写入数据，并跳过 OS 剪贴板轮询。

验证原子的职责、参数与产物落点见 [.dev-tools/general-verification-tools/README.md](../.dev-tools/general-verification-tools/README.md)。

`eucli-run.json` 提供对应的 `atom-*` 原子与 `verify-static` / `verify-unit` / `verify-ui-fast` / `verify-all` / `verify-fast` 薄封装，具体动作清单以该文件为准。`verify-all` 按静态检查、单元测试、轻量界面、测试数据实机与完整静默实机档的顺序串行执行，任一失败立即透传非零退出码。

## Windows 云端 CI 与分支协作流

仓库通过 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 在 GitHub Actions `windows-latest` 上运行薄外壳云端验证（直接调用 `node scripts/run-eucli-actions.mjs`）：

- **云端自动执行**：`verify-static`（静态检查、密钥扫描、版本校验）→ `verify-unit`（全量单测与属性测试）→ `package`（Windows 正式编译、元数据核验与成品 zip 打包，并上传 14 天构建产物）。
- **暂留本地边界**：依赖 `eucli-inst` 租约的界面与静默实机验收（`verify-ui-fast`、`atom-inst-testdata`、`atom-desktop-silent`）暂维持本地执行，不强塞进云端 CI。

推荐日常协作流程：

```powershell
# 1. 从最新 main 开独立开发分支（main 保持干净，不直接提交）
git switch main
git pull --ff-only
git switch -c feat/your-feature

# 2. 本地改完后推分支，自动触发云端 Windows CI 全检与打包
#    推送 feat/**、fix/**、chore/**、ci/** 会自动触发工作流
git push -u origin feat/your-feature
node scripts/run-eucli-actions.mjs ci-status   # 查看最近 5 次云端运行（gh run list --limit 5）
node scripts/run-eucli-actions.mjs ci-watch    # 30 秒轮询跟随云端运行（gh run watch --interval 30 --exit-status）

# 3. 确认云端全绿后发起 PR 合入 main 并删除分支
gh pr create --base main --head feat/your-feature
```

<!-- edm-dep: package.json @ e4529e90af50 -->
<!-- edm-dep: fw-app.json @ d6096cba72a1 -->
