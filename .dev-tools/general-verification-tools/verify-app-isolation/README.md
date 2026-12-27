> 归属：[应用验证插件](../README.md)

# verify-app-isolation：真实侧车与桌面双开隔离自检

`clipboard-history` 完整应用级自隔离自检器（纯 Node ESM、零外部依赖，直接基于仓内 `.dev-tools/common/node-cdp/` 运行，与 Go 底座 `.dev-tools/cmd/verify-isolation` 互补）。

## 验证项

1. **双实例并发隔离**：并发启动两份 `backend-rs` 侧车（并在 Windows 上并发启动两份静默桌面客户端），验证独立端口、独立数据目录、独立 WebView2 数据目录、独立 `single-instance.json`、跨实例令牌拒绝与零可见窗口。
2. **数据目录独占锁冲突**：向已运行侧车的 `dataDir` 再次启动第二份侧车，断言非零退出、stderr 包含 `CLIPBOARD_HISTORY_DATA_DIR_IN_USE` 且不输出 `ready` 帧，原实例不受影响。
3. **端口冲突显式失败**：向已占用 loopback 端口启动侧车，断言非零退出且不输出 `ready` 帧。
4. **参数覆盖优先级**：端到端验证 `CLI > Env > launch.local.json > 默认值`（覆盖侧车与桌面壳）。
5. **零越界与停机清零**：停机后核验全部跟踪端口关闭、Windows 残留进程数为 0、哨兵用户主目录全空、源码工作区零污染。

## 运行方式

```powershell
# 完整验收（优先复用已装配包中的侧车与应用包）
node .dev-tools/general-verification-tools/verify-app-isolation/run.mjs

# 仅校验 backend-rs 侧车隔离
node .dev-tools/general-verification-tools/verify-app-isolation/run.mjs --sidecar-only

# 运行自检器单测与 node-cdp 单测
node --test ".dev-tools/common/node-cdp/**/*.test.mjs" ".dev-tools/general-verification-tools/verify-app-isolation/**/*.test.mjs"
```
