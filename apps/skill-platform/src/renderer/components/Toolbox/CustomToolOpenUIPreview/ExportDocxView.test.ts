// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ExportDocxSurfaceProvider, ExportDocxView } from './ExportDocxView';
import { exportInterfaceToDocx } from './export-docx';

vi.mock('./export-docx', () => ({ exportInterfaceToDocx: vi.fn().mockResolvedValue(undefined) }));

it('places one action outside the report even when multiple tabs declare an export', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const toolbar = document.createElement('div');
  document.body.append(toolbar, host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(ExportDocxSurfaceProvider, {
          toolbar,
          getSurface: () => host,
          source:
            'root = Tabs([one, two])\none = TabItem("one", "第一页", [PlainText("第一项"), ExportDocx("结果.docx")])\ntwo = TabItem("two", "第二页", [PlainText("第二项"), ExportDocx("重复.docx")])',
          children: createElement(ExportDocxView),
        }),
      ),
    );
    expect(host.querySelector('button')).toBeNull();
    expect(toolbar.querySelectorAll('button')).toHaveLength(1);
    expect(toolbar.querySelector('button')?.textContent).toContain('导出 Word');
    await act(async () => toolbar.querySelector('button')!.click());
    const [surface, name] = vi.mocked(exportInterfaceToDocx).mock.calls.at(-1)!;
    expect(surface.textContent).toContain('第一项');
    expect(surface.textContent).toContain('第二项');
    expect(name).toBe('结果.docx');
  } finally {
    await act(async () => root.unmount());
    toolbar.remove();
    host.remove();
    vi.unstubAllGlobals();
  }
});
