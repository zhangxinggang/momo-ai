# 聊天与 Harness 集成

```mermaid
flowchart LR
  UI["AiChatView"] --> Stream["createRuntimeChatStream"]
  Stream --> Turn["executeRuntimeTurn"]
  Turn --> Port["ChatRuntimePort"]
  Port -.->|由消费方实现| Host["宿主适配器"]
  Host -->|校验输入、解析模型和工具| Proc["HarnessProcess"]
  Proc <-->|标准输入输出逐行 JSON| Bridge["dsh 内的 momo-host-bridge"]
  Bridge -->|host.authorize / host.tool / host.cancel| Proc
  Host -->|补齐事件序号并提供回放| Port
  Port -->|RunEvent| View["projection 与 RunTimeline"]
```

渲染端仅引用 `@momo/harness/contracts`。消费方负责实现端口，管理凭据、工具权限、持久化和事件序号。进程适配器只提供请求、回调和事件传输。Electron 基座没有预接这条链路。

```mermaid
flowchart LR
  Lock["core-lock.json"] --> Build["scripts/build.mjs"]
  Deps["runtime-package-lock.json"] --> Build
  Policy["policies 运行策略"] --> Build
  Source["profile 与 plugins"] --> Build
  Build --> Bundle["dist 内的 Node、dsh、插件、profile 与 runtime.json"]
  Bundle --> Home["独立 DSH_HOME 下的 profiles/momo"]
  Home --> CLI["dsh --profile momo"]
  CLI --> Sessions["MOMO_SESSION_ROOT 下的 JSONL"]
  CLI --> Cred["内存凭据提供器"]
```

构建将策略写入产物，源码目录保持只读。启动时按[冒烟测试](../../packages/momo-harness/tests/smoke.mjs)设置会话路径和插件路径。协议变化时联动检查 [contracts](../../packages/momo-harness/src/contracts.ts) 与 [projection](../../packages/momo-aichat/src/runtime/projection.ts)。
