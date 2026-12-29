# 系统总览

pnpm 只发现 `packages/*` 下的十个包。实线代表工作区依赖，虚线表示仅引用协议类型。无连线的组件可以独立使用。

```mermaid
flowchart LR
  subgraph Desktop["桌面与服务"]
    E["@momo/electron"] --> S["@momo/server"]
  end
  subgraph UI["可组合的 React 组件"]
    A["@momo/aichat"] --> M["@momo/markdown"]
    F["@momo/file-editor"] --> M
    T["@momo/tree"]
    K["@momo/knowledge"]
    R["@momo/api-request"]
  end
  E --> U["@momo/utils"]
  F --> U
  A -.->|contracts| H["@momo/harness"]
```

Electron 负责窗口、数据库和本地服务。聊天与编辑组件由消费方组装，基座没有内置聊天宿主。各包入口、扩展方式和验证命令见[包复用指南](package-guide.md)。

```mermaid
flowchart LR
  P["pnpm-lock.yaml"] --> W["工作区依赖"]
  W --> B["Electron 生产构建"]
  B --> D["基座安装包"]
  L["core-lock.json 和 runtime-package-lock.json"] --> N["npm ci"]
  N --> H["momo-harness/dist"]
  C["profile、plugins、policies 和 Node"] --> H
  H --> X["宿主按需启动 dsh 子进程"]
```

两套锁文件分别服务于工作区和可分发的运行目录。详见 [Electron 构建](electron-windows-packaging.md)和 [Harness 边界](ai-chat-harness-integration-design.md)。
