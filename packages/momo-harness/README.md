# @momo/harness

Node 宿主从 `@momo/harness` 导入 `HarnessProcess`，渲染端使用 `import type { ChatRuntimePort, RunEvent } from '@momo/harness/contracts'`。协议层无 Node 依赖。接入时参照[数据流与宿主职责](../../docs/architecture/ai-chat-harness-integration-design.md)。

## 本地构建

从工作区根运行 `pnpm harness:build`。Node 版本要求见 [core-lock.json](core-lock.json)。运行目录 `dist` 独立使用 npm 锁文件，包含当前平台的 Node、dsh、profile、插件、依赖许可清单和文件摘要。分发前核对 Node 许可证和目标平台。

- `pnpm harness:check` 在核心版本、锁文件、平台、Node 或源码资源变化时重新准备运行目录。
- `pnpm harness:test` 使用临时会话目录和本地 HTTP 模型检验真实 CLI，不需要外部 API 密钥。
- 内置桥接和凭据插件在 `plugins/`，四份提示策略在 `policies/`。增加插件要同时更新 profile、直接依赖和测试。工具授权由宿主处理。

## 升级

1. 用 `npm view @deepseek-ai/dsh@latest version engines` 查官方发布标签。核对同版本插件的注入项和 API，修改核心锁与构建脚本，并同步 package.json 的 engines。
2. 运行 `pnpm harness:build` 更新独立锁文件。审阅锁文件、profile 和插件差异，再次构建验证 npm ci。
3. 执行 `pnpm harness:test` 与 `pnpm --filter @momo/aichat test`。对外契约变化时更新协议版本、消费方和架构图。
