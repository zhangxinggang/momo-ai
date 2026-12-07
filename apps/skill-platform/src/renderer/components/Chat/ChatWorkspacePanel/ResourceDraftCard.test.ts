// @vitest-environment jsdom
import { App, ConfigProvider } from 'antd';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { TurnResourceDraft } from '@/shared/turn-resources';
import { ResourceDraftCard } from './ResourceDraftCard';

vi.mock('@renderer/store', () => ({
  useSkillStore: { getState: () => ({ loadSkills: async () => {} }) },
}));
vi.mock('@renderer/components/Skill/SkillFileEditor', () => ({ SkillFileEditor: () => null }));

it('previews a changed system skill and restores its committed status when reopening the reply', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const draft: TurnResourceDraft = {
    id: 'draft',
    kind: 'skill',
    name: '标书解析',
    reason: '评分项单列',
    sourceId: 'application-skill:review',
    scope: 'system',
    status: 'pending',
  };
  let saved = draft;
  const api = {
    resourceDraftStatus: async () => saved,
    reviewResourceDraft: async () => ({
      summary: saved,
      files: [{ path: 'references/template.md', before: '旧模板', after: '新模板' }],
    }),
    commitResourceDraft: vi.fn(async () => (saved = { ...draft, status: 'replaced' })),
  };
  Object.defineProperty(window, 'api', { configurable: true, value: { agentRuntime: api } });
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  }));
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  const render = () =>
    root.render(
      createElement(
        ConfigProvider,
        { theme: { token: { motion: false } } },
        createElement(App, null, createElement(ResourceDraftCard, { draft, runId: 'run' })),
      ),
    );
  const button = (s: string) =>
    [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(s))!;
  try {
    await act(async () => render());
    expect(node.textContent).toContain('已更改 · 待处理');
    await act(async () => button('查看差异').click());
    expect(document.body.textContent).toContain('references/template.md');
    expect(document.body.textContent).toContain('新模板');
    await act(async () => button('替换系统技能').click());
    expect(api.commitResourceDraft).toHaveBeenCalledWith('run', 'draft', 'replace', undefined);
    await act(async () => root.render(null));
    await act(async () => render());
    expect(node.textContent).toContain('已更改 · 已替换');
  } finally {
    await act(async () => root.unmount());
    node.remove();
    Reflect.deleteProperty(window, 'api');
    vi.unstubAllGlobals();
  }
});
