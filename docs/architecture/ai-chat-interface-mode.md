# AI 对话界面模式

所有 AI 输入框的“+ → 模式”统一显示计划和界面，未注入界面生成能力时禁用界面选项。计划沿用 Harness plan-mode。界面模式中显式选择的 Skill/Command 优先进入原有执行链路，遵循技能的资源、脚本、模板和输出契约；没有显式资源调用时才使用宿主注入的 `IAiChatServices.viewGeneration`。

生成界面右上角提供全屏按钮。`ViewportPortal` 移动同一预览节点，保留表单和 iframe 状态；仅当前选中的消息拥有全屏展示状态，退出或卸载时释放系统全屏。

```mermaid
flowchart LR
  View[ChatGeneratedView] --> Portal[ViewportPortal / 保留预览实例]
  View --> Window[desktop.setWindowFullscreen]
  Window --> Main[Preload / BrowserWindow]
  Main -->|退出事件| View
  Esc[Esc / 关闭当前消息] --> Window
```

```mermaid
flowchart LR
  Input["ChatInputPanel<br/>+ → 模式"] --> State["@momo/aichat<br/>useChatSessions"]
  State -->|计划 / 普通问答 / 显式 Skill 或 Command| Harness[ChatRuntimePort / Harness]
  Resources[选中资源的正文 / 技能目录] --> Harness
  Harness --> SkillOutput[技能规定的分析 / 产物 / OpenUI 围栏]
  State -->|技能界面轮次注入| RuntimeContract[通用组件与输出契约]
  RuntimeContract --> Harness
  SkillOutput -->|viewRequested| RuntimeProjector[projectRuntimeView / 通用校验]
  RuntimeProjector --> Message
  State -->|未调用技能或命令的界面请求| Adapter[createChatViewGenerator]
  Adapter -->|创建标书审查工具| BidTemplate[内置标书审查页面]
  BidTemplate --> Message
  Upload[uploadHarnessAttachments] --> Sources[原文件 Source Store / 显式引用快照]
  Sources --> Harness
  Harness --> Temp[应用 temp / sessionId 中的生成文件]
  Temp -->|artifact_create path| Artifact[产物快照与 sourceRef]
  Artifact --> Sources
  Artifact -->|artifact.created| Message
  Sources -->|按需提取全文 / 参考图片| Adapter
  Previous[本会话此前最近成功界面] --> Adapter
  Adapter -->|context=chat 生成与修复| Generator[generateCustomToolView]
  Toolbox[工具箱 CustomToolAiComposer] --> Generator
  ChatDesign[chat-view-generation 普通展示规则] --> Adapter
  ToolDesign[工具箱视觉规则] --> Toolbox
  Generator --> Model[AI HTTP IPC / 配置的对话模型]
  Model --> Validator[Renderer 视图校验]
  Validator -->|OpenUI 失败时一次| Repair[定向修复]
  Repair --> Model
  Generator -->|流式投影与最终结果| Message[本轮助手消息 generatedView]
  Message --> History[完整聊天列表 / 每轮界面快照]
  History --> Storage[既有会话 localStorage / session.json 导出]
  Message --> Preview[ChatGeneratedView]
  Preview --> OpenUI[CustomToolOpenUIPreview]
  Preview --> HTML[sandbox HTML iframe]
  HTML -->|声明的执行动作| PageRuntime[CustomToolPagePreview]
  Preview -->|选择目录与名称| Template[按消息版本提取空白模板]
  Template -->|createFile / template| ToolboxFiles[工具箱目录与执行配置]
  Library[momoOpenuiLibrary<br/>生成与校验共用 schema] --> Generator
  Library --> RuntimeProjector
  Library --> OpenUI
  OpenUI --> FileInput[FileInput / 文件选择按钮]
  FileInput -->|attachFiles / 原文件| Composer[对话输入框待发送附件]
  Composer --> Upload
  Composer -->|显式 Skill/Command 与 sourceRefs| Harness
  OpenUI -->|onAction / 按钮说明与表单值| Submit[viewGeneration.render / submit]
  Submit --> State
  History -->|原任务资源与最近附件 / continuationOf| State
  OpenUI --> FilePreview[FilePreview / momo-file-editor]
  Sources -->|generatedView 准入 sourceRefs| FilePreview
  Toolbox -->|显式 Skill/Command 与附件 sourceRefs| Harness
  OpenUI -->|整图选取首个 ExportDocx| Toolbar[ChatGeneratedView 界面工具栏]
  PageRuntime -->|报告导出 / 历史报告| Toolbar
  Toolbar --> ExportDocx[ExportDocx 完整报告导出]
  ExportDocx --> ExportGraph[解析完整 OpenUI 图 / 全页签与全表格]
  ExportGraph --> DocxBlob[格式化 DOCX Blob 下载]
```

界面生成完成后 `ChatGeneratedView` 直接显示 OpenUI 或 HTML 预览，不再提供源码标签或完成态提示；生成中、失败和停止状态仍保留必要反馈。工具箱自定义界面中的 `FileInput` 将所选原文件加入界面编辑器输入框；明确调用 Skill/Command 时，输入框把调用、附件元数据和 SourceRef 交给 `ChatProvider.sendMessage`，进入现有 Harness 执行链。界面声明 `ExportDocx` 时，宿主把按钮放到内容框外；导出从完整组件图及静态编辑覆盖值构建语义文档，包含未选中的嵌套 Tab 与表格全部行，保持标题、换行和独立列。导出不切换 UI、不执行附加任务或读取原文件；嵌入式文件预览保留原版式文件的独立下载能力。

普通界面生成默认 OpenUI，用户明确要求 HTML 时生成单文件 HTML。`context=chat` 让生成和修复都读取 `builtIn/chat-view-generation/SKILL.md` 的简洁展示规则，工具箱继续使用自身视觉规范。附件正文不参与格式选择；提取的全文和参考图片作为材料进入生成请求，无法读取时报错，不能用示例数据代替。此纯界面生成分支不调用 Harness、知识库检索或宿主 tools。

主对话在所有模式中通过 `uploadHarnessAttachments` 保留原文件；仅普通界面分支按需提取文本。显式资源请求由 Main 展开正文及技能目录，在 Harness 执行。技能界面轮次冻结 `agentMode=ask`、`viewRequested=true` 和通用输出提示；Renderer 将唯一 OpenUI 围栏投影为该轮 `generatedView`，不另调用纯界面生成器。校验失败保留源码并支持按冻结请求重试。

生成、最终校验和实际预览共用 `momoOpenuiLibrary`。通用能力包括支持嵌套及稳定选择的 Tabs、独立滚动的 SplitPane、字面 PlainText 和 FilePreview；业务页签、字段及显隐由技能约束。聊天预览采用浅色呈现，工具箱保留自身主题。FilePreview 只从本轮界面准入的附件或生成产物引用中选取 sourceId，经 Source Store 读取实际文件字节，交给 momo-file-editor；Worker/WASM 根地址使用系统配置。

`ChatGeneratedView` 为 OpenUI 和 HTML 报告提供同一工具栏。OpenUI 从完整组件图读取首个导出声明，嵌套任务结果复用外层工具栏。HTML 从校验后的结构化报告导出。Word 导出与全屏同列，独立工作台的 HTML 报告在标题旁提供导出。每个 OpenUI 预览以 `useId` 生成独立主题作用域，ThemeProvider 仅向该实例注入颜色变量。

文件上传字段使用 `FileInput`，经 `viewGeneration.render` 注入的 `attachFiles` 回调加入聊天待发送附件；历史上传文本字段兼容转为文件选择器。生成界面的 Button/Form 动作经 `onAction → submit` 进入聊天发送流程，携带表单值、原界面消息 ID 和待发送附件。上传或生成中按钮禁用，失败显示可重试提示。详见 [文件选择与执行续接](./chat-file-interactions.md)。

纯界面生成的每轮用户请求冻结 `agentMode=ui`，助手消息保存独立的 `generatedView`（类型、源码、生成状态及附件 sourceRefs）。后续修改携带此前历史、最近成功的界面源码和最近一批附件正文，只更新本轮助手消息。“请继续”和界面动作会恢复原任务资源；原任务为技能或命令时继续 Harness 执行，不会被重新路由为纯界面生成。请求快照保存 `continuationOf` 和实际复用的附件引用；显式新任务、新附件、切换会话及清除上下文保持各自边界。切换模式不清空或筛选聊天记录；历史预览与源码随原会话持久化，仍可复制和导出。

助手消息同时冻结本轮 requestSnapshot。`ChatFileChanges` 对 `agentMode=ui`、`viewRequested=true` 或已有 generatedView 的消息不加载或显示“已编辑 X 个文件”及修改记录；普通问答继续显示工作区变更。生成产物的 sourceRef 从宿主 artifact.created 事件进入当前预览及历史快照，重试、刷新与后续界面修改继续使用对应引用。

停止生成通过 AbortSignal 和会话 generation 令牌保留部分预览、拒绝延迟更新，并持久化停止状态。刷新遇到未完成界面时保留该轮记录并显示停止状态。失败重试复用首次请求的模式和附件，仅使用该轮之前的历史及界面，不新增或覆盖其他轮次。

## OpenUI 参数规范化

```mermaid
flowchart LR
  Generated[模型流 / Harness OpenUI 围栏 / 历史源码] --> Normalize[normalizeOpenuiSource]
  Schema[momoOpenuiLibrary 组件参数顺序] --> Normalize
  Normalize --> Validate[共享 Parser 校验]
  Validate --> Preview[Renderer 预览]
  Validate -->|聊天 Form 缺少按钮组| FormFallback[保留字段并补齐空 Buttons]
  FormFallback -->|修复后重新校验| Validate
```

规范化按组件 Schema 将 `gap="m"` 或 `gap: "m"` 等命名参数转换为位置参数，缺失的可选位置填 null。字符串、对象内容、嵌套组件、变量引用及未结束的流式调用保留各自语义。未知属性或重复赋值由 Parser 校验，未声明引用去重显示。

已结束的聊天界面中，如果 `Form` 的按钮组位置为 null 或引用未声明，宿主可补齐 `Buttons([])` 并重新校验整份界面，保留原字段。历史界面预览也按同一规则恢复。

成功的界面只展示预览和界面操作。保存到工具箱从该条消息的定义提取可复用模板，已有业务结果改为可重新填写和执行的输入界面，生成校验完成后创建工具。运行快照和 Source Store 引用保留在原会话。
