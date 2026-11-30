// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ChatWorkspacePanel } from './index';

vi.mock('@renderer/components/Skill/SkillFileEditor', () => ({ SkillFileEditor: () => null }));
vi.mock('@renderer/services/agent-runtime/client', () => ({ harnessSourceStore: {} }));
vi.mock('@momo/file-editor', () => ({
  BinaryFilePreview: () => null,
  downloadFileBuffer: vi.fn(),
}));
vi.mock('../ChatFileChanges/ReviewPanel', () => ({ ReviewPanel: () => null }));

it('focuses the exact existing page and retains both guest elements when requesting another tab', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const visit = async (id: number, url: string) =>
    act(async () => {
      root.render(
        createElement(ChatWorkspacePanel, {
          activeTab: 'browser',
          messages: [],
          tabs: [{ id: 'browser', label: '浏览器' }],
          roots: [],
          request: { id, tab: 'browser', url },
          onOpenTab: vi.fn(),
          onActiveTabChange: vi.fn(),
        }),
      );
    });
  try {
    await visit(1, 'https://example.com/detail?id=1');
    const original = host.querySelector('webview[src*="id=1"]');
    expect(original).toBeTruthy();
    await visit(2, 'https://example.com/detail?id=2');
    const second = host.querySelector('webview[src*="id=2"]');
    const count = host.querySelectorAll('webview').length;
    await visit(3, 'https://EXAMPLE.com:443/detail?id=1');
    expect(host.querySelectorAll('webview')).toHaveLength(count);
    expect(host.querySelector('webview[src*="id=1"]')).toBe(original);
    expect(host.querySelector('webview[src*="id=2"]')).toBe(second);
    expect(original?.parentElement?.getAttribute('aria-hidden')).toBe('false');
    expect(second?.parentElement?.getAttribute('aria-hidden')).toBe('true');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
