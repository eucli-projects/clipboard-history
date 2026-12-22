> 归属：[通用验证原子](../README.md)

# verify-ui-light：轻量前端档隔离验证

在仓内 `localinst` 隔离会话内托管「真实 backend-rs + Vite 前端」，用原生 CDP 无头浏览器直连真实后台执行界面核心链路，再硬核验端口关闭、哨兵用户主目录全空与源码仓零污染。纯 Node ESM、零第三方依赖。

## 命令

```powershell
# 默认：缺少 backend-rs 可执行文件时先构建，再执行完整验证
node .dev-tools/general-verification-tools/verify-ui-light/run.mjs

# 不自动构建，仅使用已有 backend-rs 可执行文件
node .dev-tools/general-verification-tools/verify-ui-light/run.mjs --skip-build
```

## 参数

| 参数 | 作用 | 缺省 |
| --- | --- | --- |
| `--skip-build` | backend-rs 可执行文件缺失时直接失败，且不触发重建 | 优先复用已装配/预编译未陈旧侧车，缺失或源码晚于二进制时自动运行 `pnpm run build:backend` |
| `-h` / `--help` | 显示帮助 | — |

## 验证链路

1. 定位 `backend-rs` 二进制（`CLIPBOARD_HISTORY_BACKEND_BIN` > 已装配包内 sidecar > `src-tauri/binaries`）；缺失或陈旧时自动构建；
2. 创建 `localinst` 临时隔离会话，动态分配 Web 端口，通过 `scripts/dev-web-harness.mjs` 拉起隔离 `backend-rs`（开启 `-disable-os-monitor`）与 Vite；
3. 经原生 CDP 驱动本机 Chrome/Edge：
   - 页面挂载并连上真实 backend-rs，无启动失败提示、0 console error、0 uncaught pageerror；
   - 通过真实界面新建收藏夹、新建条目、检索过滤、设置面板开关与视图切换；
   - 通过后台 WebSocket API 新建收藏夹与条目并重新读取，确认设置已持久化；
   - 全程不调用任何剪贴板写入接口，也不向宿主机剪贴板写入数据；
4. 停止进程树并硬核验全部端口关闭、哨兵用户主目录全空、`git status` 前后一致。

## 产物与证据

- 报告写入临时会话的 `evidence` 目录（`ui-light-report.json`），不落源码树；
- Vite 依赖预构建缓存与浏览器配置目录均位于临时会话 `temp` 目录，成功结束后自动回收，失败时保留留证。

## 退出码

全部通过 `0`，验证失败 `1`，参数或环境错误 `2`。
