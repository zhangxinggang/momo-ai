/** Agent 应用探测命中项 */
export interface DAgentAppDetectionItem {
  platformId: string;
  matchedFolderPaths: string[];
  matchedMarkers: Array<{
    folderPath: string;
    markerPath: string;
    strength: 'primary' | 'supporting';
  }>;
}

/** 文件夹 Agent 探测结果 */
export interface DAgentAppDetectInput {
  requestKey: string;
  folderPaths: string[];
}

export interface DAgentAppDetectResult {
  requestKey: string;
  folderPaths: string[];
  items: DAgentAppDetectionItem[];
  errors: Array<{
    folderPath: string;
    code: 'not-found' | 'not-directory' | 'unreadable' | 'unauthorized';
  }>;
}

/** 规则/技能/命令资源来源 */
export interface DAgentAppResourceSource {
  scope: 'project' | 'global';
  path: string;
  kind: 'rule' | 'skill' | 'command' | 'hook';
}

/** Agent 运行时上下文（供对话注入） */
export interface DAgentAppContext {
  agentAppId: string;
  agentAppName: string;
  systemPrompt: string;
  sources: DAgentAppResourceSource[];
}

/** 斜杠命令列表项 */
export interface DAgentAppSlashItem {
  resourceId: string;
  resourceRevision: string;
  command: string;
  label: string;
  description?: string;
  kind: 'skill' | 'command';
  scope: 'application' | 'project' | 'global';
  category?: string;
  tags?: string[];
  hasArgs?: boolean;
  agentAppId?: string;
  agentAppName?: string;
  /** Agent 资源根目录与相对位置，供桌面资源编辑入口使用。 */
  rootPath?: string;
  directoryPath?: string[];
  entryFile?: string;
}

export interface DAgentAppListSlashInput {
  /** 未选择 Agent 时仍可列出 momo-ai 应用技能。 */
  agentAppId?: string;
  agentAppIds?: string[];
  folderPaths: string[];
  query?: string;
}

export interface DAgentAppListSlashResult {
  items: DAgentAppSlashItem[];
  warning?: string;
}

export interface DAgentAppSlashInvocation {
  resourceId: string;
  resourceRevision: string;
  command: string;
  label?: string;
  kind: 'skill' | 'command';
  scope: 'application' | 'project' | 'global';
  category?: string;
  tags?: string[];
  agentAppId?: string;
  agentAppName?: string;
  /** 对应消息正文中的行内序列化 token。 */
  token?: string;
}

export interface DAgentAppPrepareSubmitInput {
  agentAppId?: string;
  agentAppIds?: string[];
  folderPaths: string[];
  content: string;
  displayContent: string;
  invocation?: DAgentAppSlashInvocation;
  invocations?: DAgentAppSlashInvocation[];
}

export interface DAgentAppPrepareSubmitResult {
  action: 'allow' | 'deny';
  content?: string;
  displayContent?: string;
  reason?: string;
  invocation?: DAgentAppPrepareSubmitInput['invocation'];
  invocations?: DAgentAppSlashInvocation[];
}
