# @momo/electron

从仓库根执行 `pnpm dev:electron`，或用 `pnpm electron:build:win` 生成 Windows x64 基座安装包。消费方引入本包前先执行 `pnpm --filter @momo/electron build`。

- 从 [src/index.ts](src/index.ts) 导入 `init`，传入窗口配置、服务配置和可选的 `onAppReady` 回调。
- [appConf.cjs](appConf.cjs) 定义应用名称、加载地址和窗口参数。没有指定页面地址时使用静态入口。覆盖式标题栏由 preload 处理。
- 主进程通过 `getDbConfig` 选择和 Electron ABI 匹配的 SQLite 绑定。运行时资源位置见 [Windows 打包](../../docs/architecture/electron-windows-packaging.md)。

窗口行为与包管理器检测用 `pnpm --filter @momo/electron test` 验证。参阅[基座与服务边界](../../docs/architecture/electron-shell.md)。
