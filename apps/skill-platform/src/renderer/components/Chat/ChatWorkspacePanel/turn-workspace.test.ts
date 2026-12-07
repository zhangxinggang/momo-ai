import type { RunEvent } from '@momo/agent-contracts';
import type { IChatMessage, ISlashInvocation } from '@momo/aichat';
import { expect, it } from 'vitest';
import {
  selectWorkspaceTurn,
  workspaceTurnActivity,
  workspaceTurnFailure,
  workspaceTurnResources,
  turnToolActivities,
  turnDrafts,
} from './turn-workspace';

const user = (id: string, extra: Partial<IChatMessage> = {}): IChatMessage => ({
  id,
  content: id,
  timestamp: 0,
  role: 'user',
  ...extra,
});
const reply = (id: string, extra: Partial<IChatMessage> = {}): IChatMessage => ({
  id,
  content: id,
  timestamp: 0,
  role: 'assistant',
  ...extra,
});
const skill: ISlashInvocation = {
  resourceId: 'application-skill:review',
  resourceRevision: 'first',
  command: '/review',
  kind: 'skill',
  scope: 'application',
};

function events(items: Pick<RunEvent, 'type' | 'payload'>[]): RunEvent[] {
  return items.map((item, seq) => ({
    ...item,
    eventSchemaVersion: '1',
    eventId: String(seq),
    projectId: 'project',
    sessionId: 'session',
    turnId: 'turn',
    runId: 'run',
    seq,
    timestamp: seq,
  }));
}

it('binds historical actions and resources to the selected turn', () => {
  const first = user('first', { invocation: skill });
  const failed = reply('failed', {
    isError: true,
    runtimeEvents: events([
      {
        type: 'runtime.event',
        payload: { kind: 'resource.used', resource: { ...skill, resourceRevision: 'second' } },
      },
      { type: 'tool.started', payload: { toolId: 'custom.review', title: '审查', callId: 'review' } },
      { type: 'tool.failed', payload: { toolId: 'custom.review', callId: 'review' } },
      { type: 'run.failed', payload: { message: '模型服务请求过于频繁' } },
    ]),
  });
  const second = user('second');
  const messages = [first, failed, second, reply('success')];
  expect(selectWorkspaceTurn(messages).user).toBe(second);
  const turn = selectWorkspaceTurn(messages, failed.id);
  expect(turn).toEqual({ user: first, reply: failed });
  expect(workspaceTurnFailure(turn.reply)).toBe('模型服务请求过于频繁');
  expect(workspaceTurnResources(turn.user, turn.reply)).toEqual({
    skills: [{ ...skill, resourceRevision: 'second' }],
    tools: [{ id: 'custom.review', title: '审查', count: 1, failed: true }],
  });
});

it('separates nested and independent calls of the same tool and deduplicates draft events', () => {
  const draft = { id: 'new', kind: 'skill', status: 'pending' };
  const turn = reply('turn', {
    runtimeEvents: events([
      {
        type: 'tool.started',
        payload: { toolId: 'execution.run', callId: 'inside', ownerSkillId: skill.resourceId },
      },
      { type: 'tool.completed', payload: { toolId: 'execution.run', callId: 'inside' } },
      { type: 'tool.completed', payload: { toolId: 'execution.run', callId: 'outside' } },
      { type: 'runtime.event', payload: { kind: 'resource.draft', draft } },
      { type: 'runtime.event', payload: { kind: 'resource.draft', draft } },
    ]),
  });
  expect(workspaceTurnResources(undefined, turn).tools).toMatchObject([
    { id: 'execution.run', count: 1 },
  ]);
  expect(turnToolActivities(turn, skill.resourceId).map((t) => t.key)).toEqual(['inside']);
  expect(turnDrafts(turn)).toEqual([{ runId: 'run', draft }]);
});

it('shows the latest real checklist and previewable artifacts', () => {
  const sourceRef = { sourceId: 'artifact:report', name: '审查报告.docx' };
  const task = { id: 'review', title: '核对投标响应' };
  const run = reply('report', {
    runtimeEvents: events([
      { type: 'runtime.event', payload: { kind: 'session.workspace', directory: 'C:/workspace' } },
      {
        type: 'runtime.event',
        payload: { kind: 'tasks.updated', tasks: [{ ...task, status: 'running' }] },
      },
      {
        type: 'runtime.event',
        payload: { kind: 'tasks.updated', tasks: [{ ...task, status: 'completed' }] },
      },
      { type: 'artifact.created', payload: { sourceRef } },
    ]),
  });
  expect(workspaceTurnActivity(run)).toEqual({
    directory: 'C:/workspace',
    tasks: [{ ...task, status: 'completed' }],
    artifacts: [sourceRef],
  });
});
