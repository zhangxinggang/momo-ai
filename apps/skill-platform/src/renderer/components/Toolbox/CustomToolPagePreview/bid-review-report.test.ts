// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { BidReviewReport } from './BidReviewReport';
import { reportExportSurface } from './report-export';

vi.mock('../CustomToolOpenUIPreview/WorkspaceComponents', () => ({
  FilePreviewView: () => null,
}));

it('filters findings, switches file roles and counts excluded checks independently', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    const report: Parameters<typeof BidReviewReport>[0]['report'] = {
        title: '测试标书',
        summary: '',
        sections: [{
          id: 'matrix', title: '逐项审查', emptyMessage: '', groups: [{
            id: 'audit', title: '有效性', blocks: [{
              type: 'table',
              columns: ['审查项', '结论', '投标响应', '处理建议'],
              rows: [{
                cells: ['授权委托书', '缺失', '未找到', '补交文件'],
                source: '招标依据：招标.pdf 第2页\n投标证据：投标.pdf 第4页',
              }, {
                cells: ['业绩', '符合', '已提供', ''],
                source: '招标依据：第8页\n投标证据：第10页',
              }],
            }],
          }],
        }],
    };
    const scope = { tenderCount: 1, excluded: [{ requirement: '配送', source: '招标第9页' }] };
    await act(async () => root.render(createElement(BidReviewReport, {
      report,
      scope,
      sources: [
        { sourceId: 'tender', name: '招标.pdf' },
        { sourceId: 'bid', name: '投标.pdf' },
      ] as Parameters<typeof BidReviewReport>[0]['sources'],
    })));
    const click = (text: string) => act(async () => {
      [...container.querySelectorAll('button')].find((button) => button.textContent === text)?.click();
    });
    expect(container.textContent).toContain('本次审查 2 项 · 非本次范围 1 项');
    expect(container.querySelector('select')?.value).toBe('bid');
    expect(container.textContent).toContain('投标.pdf 第4页');
    await click('查看招标原文');
    expect(container.querySelector('select')?.value).toBe('tender');
    expect(container.textContent).toContain('招标.pdf 第2页');
    await click('非本次范围 (1)');
    expect(container.textContent).toContain('配送');
    expect(container.textContent).not.toContain('授权委托书');
    const word = reportExportSurface(report, scope);
    expect(word.textContent).toContain('授权委托书');
    expect(word.textContent).toContain('投标.pdf 第4页');
    expect(word.textContent).toContain('配送 · 招标第9页');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

