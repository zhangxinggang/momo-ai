# Momo Base

工作区包含 Electron 基座、Node 服务、独立 Harness 和可复用的 React 组件。先看[系统总览](docs/architecture/system-overview.md)和[包复用指南](docs/architecture/package-guide.md)。

使用 pnpm 10.33.2。构建 Harness 需要 Node `^24.22.3 || >=26.13.1` 和 npm。建议统一用 Node 24.24.0。

```sh
pnpm install --frozen-lockfile --strict-peer-dependencies
pnpm dev:electron
```

- `pnpm dev:server` 单独启动服务示例。
- 使用 HTTPS、授权或跨重启会话前，先配置[本地服务凭据](packages/momo-server/README.md#运行凭据)。
- `pnpm electron:build:win` 构建 Windows x64 基座安装包。
- `pnpm harness:test` 准备独立运行目录并执行本地模型冒烟测试，首次运行需要下载依赖。
- `pnpm -r test` 运行所有定义了 test 的包。单包用 `pnpm --filter @momo/aichat test`。

桌面基座默认运行自己的静态页面。要接入聊天，需要宿主提供运行时端口和存储适配器，见 [Harness 集成](docs/architecture/ai-chat-harness-integration-design.md)。
