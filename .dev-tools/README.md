> 归属：[仓库总入口](../README.md)

# .dev-tools：开发工具与分支适配器

本目录存放仓库级长期开发工具与分支适配器配置，与产品源码分离。

## 导航

| 内容 | 干嘛的 | 什么时候必读 |
| --- | --- | --- |
| [本地隔离预览启动器 (`dev-preview/`)](dev-preview/README.md) | 一键拉起零污染隔离桌面预览实例：按需构建、按预设灌数、分配 CDP 端口、支持静默模式并在退出时自动回收 | 本地看桌面效果、人工/AI 界面目检或联调时 |
| [测试数据生成器](eucli-testdata/README.md) | 零依赖 Node ESM 生成器：必备基底 + 独立主题原子 + 场景预设，支持固定种子、防重追加与安全重置 | 需要人工/AI 界面目检、性能压力或负向验收样本时 |
| [自隔离与原生 CDP 共享底座 (`common/`)](common/README.md) | 零第三方依赖的 `localinst/` 共享底座（端口预占、临时隔离会话、哨兵主目录、工作区污染守卫、原生 CDP 与进程树回收） | 维护或新增隔离验证与界面自动化原子时 |
| [云端 CI 路由器 (`ci-route/`)](ci-route/README.md) | 把重型验证入口（`verify-all`、`verify-instances`）默认路由到 GitHub Actions 云端 CI 并保留 `*-local` 本机兜底 | 调整默认云端验证路由、防递归守卫或离线测试时 |
| [通用验证原子](general-verification-tools/README.md) | 静态检查、静态密钥扫描、双模隔离沙箱等验证原子，以及 `eucli-run.json` 的原子与薄封装声明 | 执行或调整仓内验证命令时 |
| `adapter.toml`（契约 4） | 供 `eucli-cf` 在开分支时读取，按模板 `launch/launch.example.json` 渲染生成当前分支专用的 `launch/launch.local.json`（不进 Git）。配置项语义见 [launch/README.md](../launch/README.md) | 调整开分支自动生成规则时 |

<!-- edm-dep: .dev-tools/adapter.toml @ 3cf1ecd62b72 -->
