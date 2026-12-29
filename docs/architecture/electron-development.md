# Electron 开发启动

```mermaid
flowchart LR
  Root["pnpm dev:electron"] --> Dev["packages/electron/scripts/dev.cjs"]
  Dev --> U["构建 utils"] --> S["构建 server"] --> P["prepare.cjs"]
  P --> V["Vite 编译主进程和 preload"]
  V --> C["编译系统路由并复制资源"]
  C --> E["Electron 加载 dist/src/main/dev.cjs"]
  E --> I["init 创建窗口及服务"]
  Dev -->|监听源码| P
```

开发入口与生产入口共用 `init`。修改桌面窗口、托盘或 IPC 时先看 [Electron 基座](electron-shell.md)，运行 `pnpm --filter @momo/electron test`。
