# Windows x64 基座打包

```mermaid
flowchart LR
  Root["pnpm electron:build:win"] --> Prod["构建 utils、server 和 electron"]
  Prod --> D["dist 下的主进程、preload、路由和静态文件"]
  D --> EB["electron-builder-win.json"]
  EB --> A["app.asar 入口 dist/src/main/production.cjs"]
  EB --> Hook["afterPack.cjs"]
  Hook --> Files["应用目录的 static、server、appConf.cjs"]
  A --> NSIS["out 下的 NSIS 安装包"]
  Files --> NSIS
```

保留 `packageManager` 供 electron-builder 识别 pnpm。Windows x64 随源码提供 better-sqlite3 12.9.0 的 Electron ABI 140 绑定。更换 Electron、SQLite 或 CPU 架构前，核对 `getDbConfig`、原生文件名与实际加载结果。Harness 单独构建，不随基座分发。
