> 归属：[通用验证原子](../README.md)

# verify-desktop-silent：完整静默实机档验证

在仓内自隔离会话（`.dev-tools/common/localinst/`）内启动桌面客户端隔离副本，用原生 CDP 校验 WebView2 页面、backend-rs 侧车、隔离数据落点、`single-instance.json` 收口与无可见窗口，再硬核验进程树退出、端口关闭、哨兵用户主目录全空与源码仓零污染。纯 Node ESM、零第三方依赖。

## 命令

```powershell
# 指定构建通道的装配包（尊重调用方指定目录，不做陈旧判定与自动构建）
node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs --app-dir dist-app/v5-windows-dev/package

# 默认：在 release / dev 候选中选用不陈旧于源码的最新装配包；
# 全部缺失或均已陈旧时自动运行 pnpm run build:app:dev 后再验收
node .dev-tools/general-verification-tools/verify-desktop-silent/run.mjs
```

## 参数

| 参数 | 作用 | 缺省 |
| --- | --- | --- |
| `--app-dir <dir>` | 装配包目录，可传 `package` 本体或其上一级 stage 目录；显式指定时直接验收 | 自动选择最新且不陈旧于源码的 release / dev 候选 |
| `--build-if-missing` | 兼容选项：未显式指定 `--app-dir` 时，缺失或陈旧都会自动构建 | 自动判定并构建 |
| `-h` / `--help` | 显示帮助 | — |

## 装配包选择与陈旧判定

未显式指定 `--app-dir` 时：

- 同时检查 release（`dist-app/v5-windows/package`）与 dev（`dist-app/v5-windows-dev/package`）两个通道；
- 以应用本体与 backend sidecar 两个关键二进制中较旧的修改时间为准；
- 与 `src/`、`src-tauri/src/`、`backend-rs/src/`、`backend-rs/Cargo.toml`、`src-tauri/Cargo.toml` 的最新修改时间比较；
- 优先选用不陈旧于源码且关键二进制最新的一份；
- 全部缺失或均已陈旧时自动执行 `pnpm run build:app:dev`，构建完成后再按同一规则选取。

## 验证链路

1. 定位装配包（`clipboard-history-app.exe` 与 `clipboard-history-backend.exe` 必须齐备）；
2. 创建 `localinst` 临时隔离会话，复制应用包到隔离临时目录，动态分配 loopback CDP 端口，并通过 `--instance`、`--data-dir`、`--cdp-port`、`--fw-launched`、`--fw-action hide` 静默启动（同时注入毒化 `WEBVIEW2_USER_DATA_FOLDER` 以反证隔离有效，并设置 `CLIPBOARD_HISTORY_DISABLE_OS_MONITOR=1`）；
3. 经原生 CDP：
   - 重新加载 WebView2 页面并采集诊断，要求页面挂载、0 console error、0 uncaught pageerror；
   - 通过 Tauri 命令读取真实 `data_dir_status` 与 `backend_endpoint`，要求数据目录严格落在 `<dataDir>/data`、`webview2/` 落在 `<dataDir>/webview2`、`single-instance.json` 收口于 `<dataDir>/single-instance.json`、后台为直连通道；
   - 枚举 Win32 进程树，确认 backend-rs 侧车在运行、应用与侧车可执行文件均来自隔离副本、没有从源码仓启动的可执行文件；
   - 多次采样可见顶层窗口，要求目标进程树不存在可见窗口；
4. 停机后硬核验进程树退出、CDP 与侧车端口全部关闭、哨兵用户主目录全空、`git status` 前后一致。

## 构建通道

`--app-dir` 与本脚本的默认候选同时支持：

- release 通道：`dist-app/v5-windows/package`；
- dev 通道：`dist-app/v5-windows-dev/package`。

CDP 端口统一通过 `--cdp-port` / `CLIPBOARD_HISTORY_CDP_PORT` 经 Tauri `WebviewWindowBuilder::additional_browser_args` 注入，在 Windows 提权 CI 环境中也稳定生效，保证多实例并行互不抢占。

## 产物与证据

- 失败时保留临时会话与留证报告（`<session>/evidence/desktop-silent-report.json`），成功时自动清理临时会话；
- 装配副本、WebView2 用户数据与单实例状态全部位于临时会话隔离目录，原装配目录与源码树只读不改。

## 退出码

全部通过 `0`，验证失败 `1`，参数或环境错误 `2`。
