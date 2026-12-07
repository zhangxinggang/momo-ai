// @vitest-environment jsdom
import type { IChatMessage } from '@momo/aichat';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TurnSkills, TurnTools } from './TurnWorkspace';

const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  tools: vi.fn(),
  selectFile: vi.fn(),
  switchView: vi.fn(),
  enterEditMode: vi.fn(),
  syncSkill: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@renderer/services/agent-app/api', () => ({ listAgentAppSlashCommands: mocks.catalog }));
vi.mock('@renderer/services/custom-tool/api', () => ({ listCustomToolTree: mocks.tools }));
vi.mock('@renderer/store', () => ({
  isCustomToolDirty: () => false,
  useCustomToolStore: { getState: () => ({
    selectFile: mocks.selectFile,
    document: { id: 'folder/review-current' },
    enterEditMode: mocks.enterEditMode,
  }) },
  useUIStore: { getState: () => ({ setViewMode: mocks.switchView }) },
  useSkillStore: { getState: () => ({ syncSkillFromRepo: mocks.syncSkill }) },
}));
vi.mock('@renderer/store/chat', () => ({
  useChatProjectStore: (selector: any) => selector({ activeAgentAppIds: ['cursor'] }),
}));
vi.mock('antd', () => {
  const message = { error: mocks.error };
  return {
    App: { useApp: () => ({ message }) },
    Switch: (props: { checked: boolean; disabled: boolean; onChange: (v: boolean) => void }) =>
      createElement('input', {
        type: 'checkbox',
        checked: props.checked,
        disabled: props.disabled,
        onChange: () => props.onChange(!props.checked),
      }),
  };
});
vi.mock('@renderer/components/Skill/SkillFileEditor', () => ({
  SkillFileEditor: ({ skillId, requestedPath, onSave }) =>
    createElement('button', { onClick: onSave }, `保存 ${skillId}/${requestedPath.path}`),
}));

it('opens the current skill and plugin by stable identifiers from the selected turn', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const skillEvolution = vi.fn(async (_id: string, enabled = false) => enabled);
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { agentRuntime: { skillEvolution } },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const invocation = {
    resourceId: 'application-skill:skill-review',
    resourceRevision: 'old',
    command: '/review',
    label: '审查技能',
    kind: 'skill' as const,
    scope: 'application' as const,
  };
  mocks.catalog.mockResolvedValue({
    items: [{ ...invocation, resourceRevision: 'current' }],
  });
  mocks.tools.mockResolvedValue([
    { id: 'folder', kind: 'folder', children: [{ id: 'folder/review-current', toolIdentifier: 'review' }] },
  ]);
  const user: IChatMessage = {
    id: 'user', role: 'user', content: '审查文件', timestamp: 0, invocation,
  };
  const reply: IChatMessage = {
    id: 'assistant', role: 'assistant', content: '审查结果', timestamp: 1,
    runtimeEvents: [{
      type: 'tool.completed', eventSchemaVersion: '1', eventId: 'tool', projectId: 'project',
      sessionId: 'session', turnId: 'turn', runId: 'run', seq: 1, timestamp: 1,
      payload: { toolId: 'custom.review', callId: 'review', title: '审查工具' },
    }],
  };
  try {
    await act(async () => root.render(createElement(TurnSkills, { user, roots: ['G:/project'] })));
    const evolution = host.querySelector('input')!;
    expect(evolution.checked).toBe(false);
    await act(async () => evolution.click());
    expect(evolution.checked).toBe(true);
    expect(skillEvolution).toHaveBeenCalledWith(invocation.resourceId, true);
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('保存 skill-review/SKILL.md');
    await act(async () => [...host.querySelectorAll('button')].at(-1)!.click());
    expect(mocks.syncSkill).toHaveBeenCalledExactlyOnceWith('skill-review');
    await act(async () => root.render(createElement(TurnTools, { user, reply, onBidReview: vi.fn() })));
    await act(async () => host.querySelector('button')!.click());
    expect(mocks.selectFile).toHaveBeenCalledExactlyOnceWith('folder/review-current');
    expect(mocks.switchView).toHaveBeenCalledExactlyOnceWith('toolbox');
    expect(mocks.enterEditMode).toHaveBeenCalledOnce();
    expect(mocks.error).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(window, 'api');
    vi.unstubAllGlobals();
  }
});
