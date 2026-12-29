# @momo/server

从仓库根执行 `pnpm dev:server` 启动 [示例](example/start.ts)。构建用 `pnpm --filter @momo/server build`。宿主通过默认导出启动配置中启用的 HTTP 服务。

```ts
import startServices from '@momo/server';

startServices({ services: { httpServer: { start: true } } });
```

先核对 [默认配置](src/config.ts) 的端口、路由和权限。新增动态路由时参照 [路由加载器](src/services/http-server/routes.ts)，配置路径要指向部署后实际存在的文件。桌面宿主接入见[基座与服务边界](../../docs/architecture/electron-shell.md)。

## 运行凭据

- 服务和 Electron 默认在当前用户的 `.momo-base` 目录读取 PEM 文件。可用 `MOMO_SERVER_KEY_DIR` 指向独立的凭据目录。私钥及证书留在本机，不加入代码库或安装包。
- 授权功能需要 RSA 私钥 `server.key`。HTTPS 还需要匹配的 `server.crt`，也可以通过宿主的 `protocols.https` 提供密钥和证书。未配置且本地文件不齐时会跳过 HTTPS。HTTP 由自身配置决定是否启动。
- 设置 `MOMO_JWT_SECRET` 可以让令牌在进程重启后继续有效。未设置时默认每次启动生成新密钥。宿主显式传入的 `security.secret` 优先。
