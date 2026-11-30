// @vitest-environment jsdom
import { act, createElement, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { BinaryFilePreview } from '../../../../../../../packages/momo-file-editor/src/components/BinaryFilePreview';

it('covers the viewer until it renders the requested file and keeps unsupported files distinct', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const bytes = new TextEncoder().encode('Example file content').buffer;
  let finishRead!: (bytes: ArrayBuffer) => void;
  const read = vi.fn(
    () => new Promise<ArrayBuffer>((resolve) => { finishRead = resolve; }),
  );
  vi.stubGlobal('File', class extends File { arrayBuffer = read; });

  const render = (relativePath: string, isLoading: boolean) =>
    act(async () =>
      root.render(
        createElement(
          StrictMode,
          {},
          createElement(BinaryFilePreview, { relativePath, isLoading, buffer: isLoading ? null : bytes }),
        ),
      ),
    );

  try {
    await render('example.txt', true);
    expect(host.querySelector('[role="status"]')?.textContent).toContain('正在加载预览');
    await render('example.txt', false);
    expect(read).toHaveBeenCalledOnce();
    const viewer = host.querySelector<HTMLElement>('.momo-file-editor__binary-preview-viewer > div')!;
    expect(viewer.style.visibility).toBe('hidden');
    expect(host.querySelector('[role="status"]')).not.toBeNull();
    await act(async () => {
      finishRead(bytes);
      await vi.waitFor(() => expect(viewer.textContent).toContain('Example file content'));
    });
    expect(viewer.style.visibility).toBe('visible');
    expect(host.querySelector('[role="status"]')).toBeNull();

    await render('example.unknown-format', false);
    expect(host.textContent).toContain('当前环境不支持预览此文件');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
