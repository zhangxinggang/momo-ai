# Harness 插件目录与加载

`apps/skill-platform/default/plugins/builtIn` 保存系统桥接与凭证插件，是运行镜像的唯一插件来源。业务页面、动作配置与自定义 AI 工具保存到 `temp/custom-tools`；首次访问按来源标记复制旧 `default/plugins/user` 与 `data/tools`，保留原件。页面动作仅对当前页面开放，不注册全局 Agent 能力。

```mermaid
flowchart LR
  Builtin["default/plugins/builtIn"] --> Build[Harness 构建器]
  Build --> Mirror["momo-harness-runner/plugins<br/>仅系统内置插件"]
  Mirror --> Bundle["dist/plugins + runtime.json"]
  Bundle --> Profile[Harness profile / Cordis]
  Editor[工具箱创建与保存] --> Validate[Schema / 隔离执行测试]
  Validate --> User["temp/custom-tools / 已验证 AI 工具"]
  User --> Catalog[CustomToolWorkspaceService]
  Catalog -->|已验证描述符与注册代码| Bridge[momo-host-bridge]
  Bridge -->|调用 / 热更新 / 撤销| Broker[Main ToolBroker]
  Broker --> Worker[隔离 Worker / VM 执行用户代码]
```

构建只递归包含 builtIn，保持内置插件的稳定运行路径；额外内置 `index.mjs` 入口进入 profile。`--ensure` 同时检查新增、修改和删除。用户插件通过现有宿主校验及热注册进入会话，磁盘上的未验证脚本不会直接作为系统插件执行。构建镜像不能作为第二份可编辑源码。页面与独立执行配置见 [自定义页面](./custom-tool-pages.md)。

## 从本轮问答保存工具

```mermaid
flowchart LR
  Draft[本轮插件定义和 execute 函数] --> Review[用户预览并保存]
  Draft -->|resources_tryTool| Worker[本轮隔离试用]
  Review --> Validate[校验标识与 Schema 并执行测试用例]
  Validate --> Stage[临时插件目录]
  Stage -->|重命名发布| Library[工具箱正式目录]
  Library --> Refresh[刷新 Harness 工具清单]
```

工具定义随本轮草稿持久化，正式目录沿用 `momo-tool.json`、`plugin.json`、`execute.js` 和主进程生成的 `index.mjs`。草稿 ID 用来识别同一次发布的重试。
