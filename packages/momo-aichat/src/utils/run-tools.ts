import type { RunEvent } from '@momo/harness/contracts';

export interface IToolActivity {
  key: string;
  toolId: string;
  status: 'running' | 'completed' | 'failed';
  title: string;
  arguments?: unknown;
  message?: string;
  preview?: string;
  unknownOutcome?: boolean;
}

export function getToolActivities(events: RunEvent[]): IToolActivity[] {
  const calls = new Map<string, IToolActivity>();
  for (const event of events) {
    if (!['tool.started', 'tool.completed', 'tool.failed'].includes(event.type)) continue;
    const { payload } = event;
    const toolId = String(payload.toolId ?? '');
    if (toolId === 'tasks.update' || toolId === 'tasks_update') continue;
    const callId = typeof payload.callId === 'string' ? payload.callId : event.eventId;
    const activity = calls.get(callId) ?? {
      key: callId,
      toolId,
      status: 'running' as const,
      title: String(payload.title ?? payload.toolId ?? '工具'),
    };
    if (event.type === 'tool.completed') activity.status = 'completed';
    if (event.type === 'tool.failed') activity.status = 'failed';
    if (typeof payload.title === 'string') activity.title = payload.title;
    if (payload.arguments !== undefined) activity.arguments = payload.arguments;
    if (typeof payload.message === 'string') activity.message = payload.message;
    if (typeof payload.preview === 'string') activity.preview = payload.preview;
    if (payload.unknownOutcome === true) activity.unknownOutcome = true;
    calls.set(callId, activity);
  }
  return Array.from(calls.values());
}

const labels: Record<string, string> = {
  'execution.run': '运行代码',
  'resources.load': '加载资源',
  'resources.list': '浏览资源',
  'workspace.read': '读取文件',
  'workspace.write': '写入文件',
  'workspace.list': '浏览工作区',
  'workspace.search': '搜索工作区',
  'notes.read': '读取笔记',
  'attachments.list': '浏览附件',
  'attachments.readFile': '读取附件',
  'attachments.read': '读取附件',
  'attachments.extract': '提取附件内容',
  'attachments.search': '搜索附件',
  'knowledge.search': '检索知识库',
  'knowledge.chunk': '读取知识片段',
  'artifact.create': '生成文件',
  'artifact.open': '显示文件',
  'model.generate': '调用模型',
  'browser.capture': '读取参考页面',
};

export function toolLabel(tool: Pick<IToolActivity, 'toolId' | 'title'>): string {
  return labels[tool.toolId] ?? tool.title;
}
