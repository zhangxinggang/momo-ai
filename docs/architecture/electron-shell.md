# Electron 基座授权与窗口配置

```mermaid
flowchart LR
  Conf["appConf.cjs"] -->|appName| Server["主进程内的 momo-server"]
  Issue["setAuth.html"] -->|generateAuth| Server
  Server -->|加密授权码| Issue
  Activate["license.html"] -->|checkAuth| Server
  Server --> Claims["有效期、可选设备和应用名校验"]
  Activate -->|license:save| Service["LicenseService"]
  Conf -->|appName| Service
  Service --> Claims
  Service <-->|激活写入、启动读取| DB["SQLite"]
  Conf -->|browserWindow 原生构造参数| Window["BrowserWindow 主窗口"]
  Renderer["主窗口渲染页"] -->|window:setBackgroundColor| Window
  Window -->|页面加载及换色| Renderer
  Window -->|覆盖模式下发送窗口标题、图标、菜单和覆盖层样式| Bar["标题栏 preload"]
  Bar -->|window:openMenu| NativeMenu["主进程弹出原生子菜单"]
```

设备标识与应用名独立选填。两项都留空时，仅检查当前时间是否在授权区间内。旧设备授权码继续按设备和有效期校验。

窗口构造参数直接决定菜单自动隐藏、标题栏样式、覆盖层颜色和原生透明背景。覆盖模式下，标题栏 preload 在原生窗口按钮旁显示窗口图标、标题和菜单入口。标准标题栏由系统绘制。

```mermaid
flowchart LR
  Routes["Electron 系统路由 TS"] -->|prepare.cjs| System["dist/src/main/server/system/*.cjs"]
  Icon["static/favicon.ico"] --> Edit["electron-builder 调用 resedit 写入图标和版本资源"]
  Edit --> Exe["Windows 主程序"]
  Exe -->|完成签名步骤后打包| Installer["NSIS 安装包"]
  Icon -->|启动时优先读取| Chrome["Windows 窗口和托盘"]
  Examples["momo-server 示例 TS"] -->|compile-example.cjs| Example["dist/example/**/*.cjs"]
  System --> Loader["momo-server 路由加载器"]
  Example --> Loader
  Loader -->|去掉方法标记及文件后缀| URL["原 HTTP 路径"]
```

Windows x64 基座包保留 dist 目录结构。业务目录中已有的 CommonJS .js 路由和自动任务也可继续加载。
