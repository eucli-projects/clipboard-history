> 归属：[仓库总入口](../README.md)

# launch：启动配置

让同一个 App 在一台机器上同时跑多份、互不干扰。

## 优先级

启动参数严格遵循 `CLI > Env > launch.local.json > 默认值`，任何显式传入的非法值一律快速失败、不静默回落默认值。

## 文件

- `launch.example.json`：示例，进 git。花括号里的是占位，开分支时由 eucli-cf 替换成这个分支的值。
- `launch.local.json`：真正生效的那份，不进 git。开分支时自动生成；手工使用时把示例复制过来，把占位换成实际的值。

## 桌面客户端配置项

| JSON 键 | 环境变量 | CLI 参数 | 作用 | 不写时 |
| --- | --- | --- | --- | --- |
| `instance` | `CLIPBOARD_HISTORY_INSTANCE` | `--instance` | 实例名，追加到程序标识后，单实例锁与托盘文案按它区分 | 用默认标识 |
| `dataDir` | `CLIPBOARD_HISTORY_DATA_DIR` | `--data-dir` | 实例根目录（绝对路径），其下放 `data`、`webview2` 与隔离态 `single-instance.json` | 程序本体旁边 |
| `backendPort` | `CLIPBOARD_HISTORY_BACKEND_PORT` | `--backend-port` | 固定 `backend-rs` 侧车 WebSocket 监听端口（`0` 或 `1024-65535`） | `0`（动态分配） |
| `cdpPort` | `CLIPBOARD_HISTORY_CDP_PORT` | `--cdp-port` | 主窗口 WebView2 远程调试端口（`1024-65535`，经 Host API 注入，兼容提权环境） | 不开启 CDP |
| `devServerPort` | — | — | 开发时前端开发服务器的端口 | `1433` |

## `backend-rs` 侧车参数

侧车同样支持严格 `CLI > Env > 默认值`，并持有基于 `std::fs::File::try_lock()` 的数据目录独占锁（冲突返回 `CLIPBOARD_HISTORY_DATA_DIR_IN_USE`）：

| CLI 参数 | 环境变量 | 作用 | 默认值 |
| --- | --- | --- | --- |
| `-data-dir` / `--data-dir` | `FW_APP_DATA_DIR` | 数据目录（必填） | 无 |
| `-token` / `--token` | `FW_APP_SESSION_TOKEN` | 会话认证令牌（必填） | 无 |
| `-port` / `--port` | `FW_APP_PORT` | WebSocket 监听端口（`0` 或 `1024-65535`） | `0` |
| `-image-port` / `--image-port` | `FW_APP_IMAGE_PORT` | 本地图片 HTTP 监听端口（`0` 或 `1024-65535`） | `0` |
| `-disable-os-monitor` / `--disable-os-monitor` | `CLIPBOARD_HISTORY_DISABLE_OS_MONITOR=1` | 关闭宿主机 OS 剪贴板轮询（隔离验证专用） | 关闭 |

## 生效路径

- `pnpm run build:resources`（开发启动与开发构建都会执行）把 `launch.local.json` 复制到开发程序本体旁边；本地没有这份文件时，同时清掉本体旁边残留的旧副本。
- App 启动时只读本体旁边的这一份，再叠加环境变量与 CLI 参数，与当前工作目录无关。
- `pnpm run dev`（vite 配置）与 `pnpm run tauri:dev` 都按 `devServerPort` 对齐前端开发服务器端口。
- 正式发版包从不包含 `launch.local.json`。
- 自动化验证通过仓内 `.dev-tools/common/localinst/` 直接创建临时隔离会话，无需外部租约守护进程。

<!-- edm-dep: launch/launch.example.json @ 3cf1ecd62b72 -->
