> 归属：[应用验证插件](../README.md)

# verify-app-lint：前端与双 Rust crate 静态检查插槽

把本仓库的应用栈四项静态检查串成一个插件原子：TypeScript 类型检查、类型感知 ESLint、`src-tauri` 与 `backend-rs` 双 Rust crate `cargo clippy`（Go 静态门禁由 `.dev-tools/cmd/verify-static-lint` 独立承担）。任一项失败立即非零退出。`--rust-test` 模式改为执行双 crate 单元测试。纯 Node ESM、零第三方依赖。

## 命令

```powershell
# 默认：四项静态检查串行执行，全部通过才算通过
node .dev-tools/general-verification-tools/verify-app-lint/run.mjs

# 仅执行双 Rust crate 单元测试
node .dev-tools/general-verification-tools/verify-app-lint/run.mjs --rust-test
```

## 检查项

| 顺序 | 检查 | 命令 |
| --- | --- | --- |
| 1 | TypeScript 类型检查 | `pnpm exec tsc --noEmit` |
| 2 | TypeScript / React 广义 Lint | `pnpm exec eslint .` |
| 3 | 桌面外壳广义 Lint | `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` |
| 4 | 本地侧车广义 Lint | `cargo clippy --manifest-path backend-rs/Cargo.toml --all-targets -- -D warnings` |

`--rust-test` 模式对两个 crate 分别执行 `cargo test --manifest-path <Cargo.toml>`。

## 读写范围与产物落点

- 只读取源码与构建配置，不修改产品源码；
- Rust 检查前快照 `src-tauri/gen/schemas/*.json`，结束后按字节恢复，删除本次新生成的 schema；
- 仅当 `dist/index.html` 或 `src-tauri/binaries/clipboard-history-backend-<hostTriple>.exe` 缺失时创建最小临时占位，结束后清理自建文件与空目录；
- 当默认 `*/target` 路径过长且外部未设置 `CARGO_TARGET_DIR` 时，改道系统临时目录，仓库内不残留编译缓存；
- 子进程输出直通终端，失败时给出 `FAIL | <检查项> | exit=<code>` 与通过计数；
- 退出码：全部通过 `0`，检查失败 `1`，参数或环境错误 `2`。
