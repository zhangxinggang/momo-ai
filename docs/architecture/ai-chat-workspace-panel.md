# AI 对话工作区面板

AI 对话页由 `ChatManager` 统一编排对话区和右侧工作台。固定导航依次提供本轮、审阅、浏览器、文件管理器、技能和工具。各回复的「本轮」按钮可定位到历史问答的待办、产物和实际使用的资源。

```mermaid
flowchart LR
  ChatManager[ChatManager] --> Chat[AiChatView]
  ChatManager --> Panel[ChatWorkspacePanel]
  Chat -->|artifact.created / sourceRef| ArtifactCard[交付文件卡片]
  Chat -->|已上传附件 sourceRef| AttachmentCard[输入框与历史消息附件卡片]
  AttachmentCard -->|点击预览 / sourceRef| Navigation[工作面板导航状态]
  ArtifactCard -->|点击预览 / sourceRef| Navigation[工作面板导航状态]
  Navigation --> ChatManager
  Panel --> Review[审阅]
  Panel --> Browser[浏览器]
  Browser -->|用户提交或工作区打开的地址| BrowserHistory[(localStorage 最近地址)]
  BrowserHistory -->|选择地址| Browser
  Panel --> Files[文件管理器]
  Panel --> Turn[本轮任务监控]
  Panel --> Skills[技能编辑入口]
  Panel --> Tools[工具编辑与标书审查入口]
  Files --> SkillEditor[SkillFileEditor]
  SkillEditor --> FileEditor[momo-file-editor]
  Files --> SourcePreview[原文件预览]
  SourcePreview -->|"loadSources(sourceRef)"| SourceIPC[Agent Runtime IPC]
  SourceIPC --> SourceStore[AgentSourceStore]
  SourceStore -->|原件字节| SourcePreview
  SourcePreview --> BinaryPreview[BinaryFilePreview / momo-file-editor]
  FileEditor --> Adapter[Skill File Adapter]
  Adapter --> SkillPreload[Preload Skill API]
  SkillPreload --> SkillIPC[Skill 文件 IPC]
  SkillIPC --> LazyList[目录直接子项加载]
  SkillIPC --> Search[全项目文件搜索]
  Search --> SearchFilter[依赖/构建/缓存目录剪枝]

  Review --> WorkspaceAPI[workspace.reviewFile]
  WorkspaceAPI --> Preload[Preload workspace API]
  Preload --> MainIPC[Main workspace IPC]
  MainIPC --> CurrentFile[工作区当前文件]
  MainIPC --> GitBase[Git HEAD 基线]
  Review --> SaveCorrection[写回校正内容]
  SaveCorrection --> SkillIPC
```

面板左边界负责调整宽度；最大宽度受容器宽度和对话区 400px 最小宽度共同约束。窄屏下，面板以覆盖层方式展示。浏览器标签页通过持久分区的 Electron webview 展示页面；文件管理器复用 Skill 文件编辑组件，首次只请求根目录直接子项，展开目录时再通过同一 IPC 契约按需加载。搜索使用独立的有界递归扫描，不依赖已展开节点，并跳过常见依赖、构建产物与缓存目录。审阅页根据当前对话中的 `workspace.write` 成功事件收集文件，并通过受工作区根目录约束的 IPC 获取当前内容和 Git 基线。

用户可从输入框、历史消息附件和交付文件卡片打开右侧文件管理器预览。宿主从 Harness Source Store 按 `sourceRef` 加载原件字节，交给 `@momo/file-editor` 的 `BinaryFilePreview` 渲染；等待文件和预览器时显示加载状态。交付文件卡片的保存操作通过产物 ID 写入用户选择的位置。

```mermaid
flowchart LR
  Reply[当前或选中的历史回复] --> Monitor[本轮任务监控]
  Harness[Harness 执行] -->|tasks.updated / resource.used / tool.*| Reply
  Harness -->|会话目录及 artifact.created| Reply
  Monitor -->|原件 sourceRef| Preview[文件管理器原件预览]
  Monitor -->|资源 ID| Catalog[当前项目 Agent 资源目录]
  Catalog --> SkillEditor[技能文件编辑器]
  Monitor -->|实际工具 ID| Plugin[工具箱插件编辑 / MCP 配置]
  Monitor -->|失败原因 / 原模型与可选模型| Retry[重试冻结请求]
  Retry --> Harness
```

复杂任务由模型通过 `tasks_update` 写入待办的完整快照，完成状态随执行事件持久化。资源编辑时按稳定 ID 查询当前目录，应用技能保存在原技能仓库，项目和全局资源使用 Agent 文件编辑器。自定义工具通过插件标识打开工具箱编辑器，MCP 工具打开相应服务器配置。失败面板可切换模型重试原问题和原附件，也提供模型设置与对话日志。嵌入界面的独立任务通过本条回复关联其执行快照，并提供返回对应任务界面的入口。标书业务流程见 [标书审查工作台](./bid-review-workbench.md)。

## 电源设置链路

常规设置中的电源选项通过桌面生命周期服务发送到主进程，由 Electron `powerSaveBlocker` 管理对应的系统阻止器。

```mermaid
flowchart LR
  Settings[常规设置电源开关] --> Store[Settings Store]
  Store --> Service[Desktop Lifecycle Service]
  Service --> DesktopAPI[Preload Desktop API]
  DesktopAPI --> PowerIPC[app:setPowerSaveMode]
  PowerIPC --> Blocker[Electron powerSaveBlocker]
  Blocker --> AppMode[prevent-app-suspension]
  Blocker --> DisplayMode[prevent-display-sleep]
```

两个选项持久化在设置存储中，并在设置初始化时重新同步到主进程。

## 技能使用右侧页面

```mermaid
flowchart LR
  Turn[聊天或工具箱显式 REA 技能] --> Request[打开或定位 URL]
  Request --> Tabs[按完整 URL 复用 Tab]
  Tabs --> Guest[稳定的 Electron webview]
  Guest -->|登录完成 / 页面实例 ID| Main[主进程校验宿主和持久分区]
  Main -->|本轮 browser.capture| REA[REA 读取该页面]
```

浏览器为每个打开的标签保留独立 webview，切换标签仅切换可见性。地址栏历史记录最近 50 个用户提交或工作区请求打开的 HTTP/HTTPS 地址，按规范化 URL 去重，重启后可重新选择。站点内部重定向不写入这份历史；当前仍有同一地址的标签时直接切换。跳转或检测到登录表单时等待用户在同一标签确认。关闭标签取消等待，已开始的采集不能改选其他同源页面。

## 本轮技能和工具草稿

```mermaid
flowchart LR
  Model[Harness 问答] -->|resources_skillCall| Broker[ToolBroker 按当前权限派发]
  Broker -->|ownerSkillId 与 callId| Panel[本轮资源面板]
  Direct[独立工具调用] -->|callId| Panel
  Model -->|resources_draft| Drafts[Main ResourceDrafts]
  Drafts -->|摘要事件| Panel
  Drafts --> DB[(Agent SQLite 草稿)]
  Panel -->|受 runId 约束的预览与提交 IPC| Drafts
  Drafts --> Skills[技能目录与 SkillDB]
  Drafts --> Toolbox[已验证工具箱插件]
```

面板按所选回复重放事件。技能内部调用按所属资源展开。草稿正文、引用基线和处理结果保存在 `agent_resource_drafts` 中，清除会话时一起移除。
