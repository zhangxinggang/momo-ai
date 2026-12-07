import { splitToolPage } from '@/shared/tool-page';
import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import { createBidReviewView, refreshBidReviewView, requestsBidReviewTool } from './bid-review-template';

it('uses the reusable review workflow only when asked to build the tool', () => {
  expect(requestsBidReviewTool('请复刻右侧标书审查功能')).toBe(true);
  expect(requestsBidReviewTool('请审查我已上传的标书')).toBe(false);
  const saved = { ...createBidReviewView(), content: '<meta name="momo-template" content="bid-review-v1">' };
  expect(refreshBidReviewView(saved).content).toContain('执行审查');
  expect(refreshBidReviewView(saved).content).toContain('审查结果');
  const page = splitToolPage(createBidReviewView().content);
  expect(Object.keys(page.actions!)).toEqual(['extractRequirements', 'reviewBids']);
  expect(page.actions?.reviewBids.requiredSections?.map((item) => item.id)).toEqual([
    'risks',
    'matrix',
    'coverage',
  ]);
});

it('keeps the two file groups separate, preserves inputs after failure, and submits chosen checks', async () => {
  const requirement = { requirement: '提供安全生产许可证', source: '招标.pdf 第 8 页' };
  const unselected = { requirement: '提供三年业绩', source: '招标.pdf 第 9 页' };
  const invoke = vi
    .fn()
    .mockRejectedValueOnce(new Error('模型连接失败'))
    .mockResolvedValueOnce({ checklist: [requirement, unselected], unread: [] })
    .mockResolvedValueOnce({});
  const dom = new JSDOM(splitToolPage(createBidReviewView().content).content, {
    runScripts: 'dangerously',
    beforeParse: (window) => Object.assign(window, { momo: { invoke } }),
  });
  const { window } = dom;
  const byId = <T extends HTMLElement>(id: string) => window.document.getElementById(id) as T;
  try {
    const tender = new window.File(['tender'], '招标.pdf');
    const bid = new window.File(['bid'], '投标.docx');
    for (const [role, file] of [
      ['tender', tender],
      ['bid', bid],
    ] as const) {
      const input = byId<HTMLInputElement>(role);
      Object.defineProperty(input, 'files', { value: [file] });
      input.dispatchEvent(new window.Event('change'));
    }
    byId('extract').click();
    await vi.waitFor(() => expect(byId('error').textContent).toContain('模型连接失败'));
    expect(byId('tenderFiles').textContent).toContain(tender.name);
    expect(byId('bidFiles').textContent).toContain(bid.name);
    expect(byId<HTMLButtonElement>('extract').disabled).toBe(false);
    byId('extract').click();
    await vi.waitFor(() => expect(byId('items').textContent).toContain(requirement.source));
    const settings = { scope: 'auto', mode: 'quick', anonymous: false };
    expect(byId('upload').hidden).toBe(true);
    expect(byId('checkStep').getAttribute('aria-current')).toBe('step');
    expect(invoke).toHaveBeenNthCalledWith(2, 'extractRequirements', { settings }, [tender]);

    byId<HTMLInputElement>('item-1').click();
    byId('review').click();
    expect(invoke).toHaveBeenNthCalledWith(
      3,
      'reviewBids',
      {
        checklist: [{ ...requirement, category: 'other' }],
        excluded: [unselected],
        settings,
        roles: [
          { position: 1, name: tender.name, role: '招标文件' },
          { position: 2, name: bid.name, role: '投标文件' },
        ],
      },
      [tender, bid],
    );
    expect(byId('runStep').getAttribute('aria-current')).toBe('step');
    await vi.waitFor(() => expect(byId<HTMLButtonElement>('review').disabled).toBe(false));
    expect(byId('checkStep').getAttribute('aria-current')).toBe('step');
  } finally {
    window.close();
  }
});
