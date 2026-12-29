# 包复用指南

先按任务选包，再打开下方链接核对导出和参数。引用设计时用本页的章节链接，例如 [聊天运行端口](#momo-aichat)。依赖方向见[系统总览](system-overview.md)。

| 需求 | 入口 | 由调用方提供 |
| --- | --- | --- |
| 桌面生命周期与 IPC | [@momo/electron](#electron) | 窗口配置、页面 |
| 本地服务与动态路由 | [@momo/server](#momo-server) | 服务配置、业务路由 |
| 运行协议、进程与插件 | [@momo/harness](#momo-harness) | 凭据、工具授权、会话目录 |
| 会话与流式 UI | [@momo/aichat](#momo-aichat) | 运行端口、存储、同步 |
| HTTP 请求调试 | [@momo/api-request](#momo-api-request) | 请求配置、可选 fetch 实现 |
| 文档采集与分段 | [@momo/knowledge](#momo-knowledge) | 预览与入库函数 |
| 树操作 | [@momo/tree](#momo-tree) | 节点、操作适配器 |
| 文件读写与预览 | [@momo/file-editor](#momo-file-editor) | 文件适配器 |
| Markdown 编辑与渲染 | [@momo/markdown](#momo-markdown) | 内容、上传与外部编辑器配置 |
| 通用函数与 Worker | [@momo/utils](#momo-utils) | 数据与执行环境 |

## electron

[入口](../../packages/electron/src/index.ts)的 `init` 延迟加载主进程，开发与生产入口均调用它。复用 `getMainWindow`、托盘行为和数据库初始化，避免重复创建窗口或连接。新增跨进程操作时同步核对 `src/main/ipc` 与 `src/preload` 的参数和返回值。业务页面由消费方组装。

验证用 `pnpm --filter @momo/electron test` 和 `pnpm --filter @momo/electron build`。原生绑定与打包见 [Windows 构建](electron-windows-packaging.md)。

## momo-server

[默认导出](../../packages/momo-server/src/services/index.ts)合并配置并启动启用的服务。HTTP 路由按目录和文件名发现，沿用 `名称.{方法}.{m}.ts` 的现有示例。新增动态加载目录时核对 `src/require-alias.ts` 与 `scripts/discover-rollup-input.ts`，确保 CJS 产物中保留对应路径。服务启动会初始化全局配置，避免在同一进程反复启动。

验证用 `pnpm --filter @momo/server build`，检查 `dist` 内路由与静态资源。

## momo-harness

[协议](../../packages/momo-harness/src/contracts.ts)通过 `@momo/harness/contracts` 提供，包含 `validateTurn`、`ChatRuntimePort`、`RunEvent`。Node 端从 [根入口](../../packages/momo-harness/src/index.ts) 获取 `HarnessProcess`。先做 `describe()` 握手，退出时 `dispose()`。协议变更同时检查聊天投影、桥接事件与冒烟测试。上游对象只在运行目录的插件中使用。

验证用 `pnpm harness:test`。升级流程见 [Harness 说明](../../packages/momo-harness/README.md)。

## momo-aichat

[入口](../../packages/momo-aichat/src/index.ts)提供整页 `AiChatView` 与输入框、引用卡片、时间线等组件。通过 `IAiChatServices`、`IChatStorageAdapter` 和 `IChatSyncAdapter` 接入宿主。复用 `createRuntimeChatStream` 与 `executeRuntimeTurn` 消费事件，新增事件在 `runtime/projection.ts` 统一归并。不要在组件内启动进程或保存模型密钥。

宿主入口引入 `@momo/aichat/styles.css` 和 `@momo/aichat/markdown-styles`。后者转发到 Markdown 包解析主题资源。验证用 `pnpm --filter @momo/aichat test`，覆盖增量消息、回放、失败和取消。

## momo-api-request

[UI 入口](../../packages/momo-api-request/src/index.ts)提供 `ApiRequestWorkbench`。脚本或服务直接用 [@momo/api-request/core](../../packages/momo-api-request/src/core.ts)。外部输入先经 `assertApiRequestConfig`，预览和执行共用 `prepareApiRequest`。新增认证或正文格式时同步更新校验和表单，执行复用 `executeApiRequest` 的超时与响应大小限制。

验证用 `pnpm --filter @momo/api-request test`，注入 fetch 模拟响应和异常。

## momo-knowledge

[入口](../../packages/momo-knowledge/src/index.ts)提供文档表格、三步向导和分段设置。复用 `DEFAULT_SEGMENT_SETTINGS` 和 `ISegmentSettings`，保证 `onPreviewSegments` 和 `onUploadAndIngest` 使用同一配置。预览使用首个文件，提交传全部文件。解析、向量化和持久化由宿主处理。

验证用 `pnpm --filter @momo/knowledge typecheck`。交互变更另测取消重开、多文件与提交失败。

## momo-tree

[入口](../../packages/momo-tree/src/index.ts)提供 `MomoTree`、工具栏与树操作函数。以稳定 id 标识节点，`IMomoTreeAdapter` 提交增删改移，宿主回传更新后的树。复用 `hasDuplicateSiblingName`、`isDescendantOf` 和 `countNonFolderDescendants` 做同级校验、移动约束和删除提示。

验证用 `pnpm --filter @momo/tree exec tsc --noEmit`，重点检查根目录与空目录。

## momo-file-editor

[UI 入口](../../packages/momo-file-editor/src/index.ts)通过 `IFileEditorAdapter` 访问文件。只需要编辑单个文件时直接用 `CodeFileEditor` 或 `BinaryFilePreview`。主进程通过 [@momo/file-editor/node](../../packages/momo-file-editor/src/node.ts) 复用 `decodeEditableFile`、`buildFileTree` 与相对路径函数。相对路径规范化之后，宿主仍需校验实际文件是否在授权目录内。

验证用 `pnpm --filter @momo/file-editor build`，检查两个入口和[文本分流](file-editor.md)。

## momo-markdown

[入口](../../packages/momo-markdown/src/index.ts)导出 `MdEditor`、`MdPreview`、目录、主题与扩展。渲染统一走预览管线，工具栏优先扩展 `src/editor-extensions`。源码消费时配置 `~~` 指向本包 src、`~` 指向 src/components/MdEditor，加载 `@momo/markdown/styles.less`。聊天和文件编辑器共享同一渲染实现。

验证用 `pnpm --filter @momo/markdown build`。改动语法时检查预览、富文本往返和[本地图表导出](markdown-rendering.md)。

## momo-utils

[入口](../../packages/momo-utils/src/index.ts)共享文件名、URL、深合并、全屏和 `richWorker`。单一能力可用 `@momo/utils/tools/file` 等公开子路径。`mergeDeep` 修改目标并拼接数组，保留默认值时传入副本。浏览器 API 在调用时读取，避免主进程导入就访问 DOM。业务规则留在对应包。

验证用 `pnpm --filter @momo/utils build`，同时检查 Node 的 require 入口和源码 import 入口。

## 更新约定

1. 先查本页和包的 `exports`，确认没有现成实现。通用逻辑在所属包维护，环境差异用适配器注入。
2. 增加跨包引用时声明 `workspace:*`，在本页补入口、用途和验证命令，更新总览中的边。React、React DOM 与 antd 由组件消费方提供。
3. 修改依赖后提交对应锁文件，运行 `pnpm install --frozen-lockfile --strict-peer-dependencies`，再验证所有受影响的消费方。改动 Harness 运行依赖还需独立验证 CLI。
