# 桌面基座与服务边界

```mermaid
flowchart LR
  Entry["主进程 init"] --> Lock{"单实例锁"}
  Lock -->|已有进程| Quit["退出并通知首个实例"]
  Lock -->|获得| Ready["app.whenReady"]
  Ready --> UI["注册 IPC、构建菜单和窗口"]
  UI --> Page["加载页面并调用 onAppReady"]
  Ready --> Server["合并 serverConfig 后启动本地 HTTP 服务"]
  Page <-->|preload 和 IPC| UI
  UI --> DB["DatabaseManager 与 TypeORM"]
  DB --> SQLite[("本地 SQLite 文件")]
```

桌面主进程拥有窗口和数据库。窗口初始化和服务启动各自异步执行。需要请求服务的页面要处理服务尚未就绪的情况。

```mermaid
flowchart LR
  App["electron/src/main/server"] --> Start["@momo/server 默认导出"]
  Example["server/example/start.ts"] --> Start
  Start --> Init["合并配置、初始化日志与全局工具"]
  Init --> HTTP["已启用的 httpServer"]
  Env["MOMO_JWT_SECRET 或进程临时密钥"] --> Init
  Keys["用户目录或 MOMO_SERVER_KEY_DIR"] -->|server.key| License["授权操作"]
  Keys -->|server.key 与 server.crt| TLS["HTTPS 默认凭据"]
  TLS --> HTTP
  HTTP --> Routes["路由发现与权限检查"]
  HTTP --> Assets["静态资源与代理"]
  Routes --> Sys["桌面系统路由或宿主业务路由"]
```

服务注册表当前只包含 HTTP 服务。动态加载的目录与构建输入共用 `src/require-alias.ts`。桌面资源组织见 [Windows 构建](electron-windows-packaging.md)。

服务启动时优先使用宿主显式传入的 HTTPS 配置。缺少本地密钥对且没有显式配置时，跳过 HTTPS 并记录警告。HTTP 是否启动由独立配置控制。授权操作按需读取本机私钥。部署配置见[服务说明](../../packages/momo-server/README.md)。
