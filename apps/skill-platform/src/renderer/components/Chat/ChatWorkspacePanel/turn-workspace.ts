import type { RunEvent } from '@momo/agent-contracts';
import {
  getToolActivities,
  toolLabel,
  type IChatMessage,
  type IChatSourceRef,
  type ISlashInvocation,
} from '@momo/aichat';

export function selectWorkspaceTurn(messages: IChatMessage[], replyId?: string) {
  const replyIndex = replyId ? messages.findIndex((message) => message.id === replyId) : -1;
  const user = messages
    .slice(0, replyIndex < 0 ? messages.length : replyIndex)
    .reverse()
    .find((message) => message.role === 'user');
  const next = user ? messages[messages.indexOf(user) + 1] : undefined;
  return { user, reply: next?.role === 'assistant' ? next : undefined };
}

export function workspaceTurnResources(user?: IChatMessage, reply?: IChatMessage) {
  const skills = new Map<string, ISlashInvocation>();
  for (const resource of user?.invocations ?? (user?.invocation ? [user.invocation] : []))
    skills.set(resource.resourceId, resource);

  for (const event of reply?.runtimeEvents ?? []) {
    const { payload } = event;
    if (event.type === 'runtime.event' && payload.kind === 'resource.used') {
      const resource = payload.resource as ISlashInvocation | undefined;
      if (resource?.resourceId && (resource.kind === 'skill' || resource.kind === 'command'))
        skills.set(resource.resourceId, resource);
    }
  }
  const tools = new Map<string, { id: string; title: string; count: number; failed: boolean }>();
  for (const tool of getToolActivities(reply?.runtimeEvents ?? [])) {
    const id = tool.toolId;
    if (!id) continue;
    const previous = tools.get(id);
    tools.set(id, {
      id,
      title: toolLabel(tool),
      count: (previous?.count ?? 0) + 1,
      failed: tool.status === 'failed' || (previous?.failed ?? false),
    });
  }
  return { skills: [...skills.values()], tools: [...tools.values()] };
}

type WorkspaceTask = { id: string; title: string; status: 'pending' | 'running' | 'completed' };

export function workspaceTurnActivity(reply?: IChatMessage) {
  let tasks: WorkspaceTask[] = [];
  let directory = '';
  const artifacts = new Map<string, IChatSourceRef>();
  for (const { type, payload } of reply?.runtimeEvents ?? []) {
    if (
      type === 'runtime.event' &&
      payload.kind === 'tasks.updated' &&
      Array.isArray(payload.tasks)
    )
      tasks = payload.tasks as WorkspaceTask[];
    if (
      type === 'runtime.event' &&
      payload.kind === 'session.workspace' &&
      typeof payload.directory === 'string'
    )
      directory = payload.directory;
    if (type === 'artifact.created') {
      const ref = payload.sourceRef as IChatSourceRef | undefined;
      if (ref?.sourceId && ref.name && ref.originalAvailable !== false)
        artifacts.set(ref.sourceId, ref);
    }
  }
  return { tasks, directory, artifacts: [...artifacts.values()] };
}

export function workspaceFailureReason(events?: RunEvent[], fallback?: string) {
  const failure = events
    ?.slice()
    .reverse()
    .find((event) => event.type === 'run.failed')?.payload;
  if (failure?.errorCode === 'TRANSPORT' && !failure.status)
    return '模型请求在传输时中断，请检查网络与接口地址后重试。';
  if (typeof failure?.message === 'string' && failure.message.trim()) return failure.message;
  if (failure?.stopReason === 'max-tokens') return '已达到模型的最大输出长度。';
  return fallback || '本轮问答未完成。';
}

export function workspaceTurnFailure(reply?: IChatMessage): string | undefined {
  if (!reply?.isError && reply?.runStatus !== 'failed') return;
  return (
    reply.generatedView?.errorMessage || workspaceFailureReason(reply.runtimeEvents, reply.content)
  );
}
