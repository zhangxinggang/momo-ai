// @vitest-environment jsdom
import { useToolTaskStore } from '@renderer/store/tool-task';
import { beforeEach, expect, it, vi } from 'vitest';
import { isPageTaskRunning, pageTaskKey, runPageTask, stopPageTask } from './page-runtime';
const mocks = vi.hoisted(() => ({ execute: vi.fn(), upload: vi.fn(), load: vi.fn() }));
vi.mock('@momo/aichat', () => ({
  emptyProjection: () => ({ status: 'running', events: [], content: '' }),
}));
vi.mock('@renderer/services/agent-runtime/client', () => ({
  uploadHarnessAttachments: mocks.upload,
  harnessSourceStore: { load: mocks.load },
}));
vi.mock('./tool-task', () => ({
  executeToolTask: mocks.execute,
  newToolTask: () => ({
    sessionId: 'session',
    projection: { status: 'running', events: [], content: '' },
  }),
  taskSources: (task: any) =>
    task.sources.concat(
      task.projection.events.flatMap((event: any) =>
        event.payload?.sourceRef ? [event.payload.sourceRef] : [],
      ),
    ),
}));
const action = {
  capability: 'model.generate' as const,
  title: '生成',
  instruction: '只处理真实数据',
  result: 'json' as const,
};
const input = { key: 'page:project:one', action, modelId: 'model', projectId: 'project' };
beforeEach(() => {
  useToolTaskStore.setState({ tasks: {}, reportHistory: {} });
  vi.clearAllMocks();
  mocks.upload.mockResolvedValue([]);
});

it('archives only reports with every checked requirement and leaves prior reports available', async () => {
  const action = {
    ...input.action,
    result: 'report' as const,
    checklistCoverage: { field: 'checklist', label: 'requirement', section: 'matrix' },
  };
  const report = {
    title: '投标审查',
    summary: '核对了已选条款',
    sections: [{
      id: 'matrix', title: '逐项审查', emptyMessage: '',
      groups: [{
        id: 'one', title: '资格要求',
        blocks: [{
          type: 'table', columns: ['审查项', '结论'],
          rows: [{ cells: ['提交资质', '已核对'], source: '招标第 8 页和投标第 3 页' }],
        }],
      }],
    }],
  };
  mocks.execute.mockResolvedValue({ status: 'completed', content: JSON.stringify(report), events: [] });
  await expect(runPageTask({
    ...input, action, fields: { checklist: [{ requirement: '提交资质' }] },
  })).resolves.toEqual(report);

  await expect(runPageTask({
    ...input, action, fields: { checklist: [{ requirement: '提交资质' }, { requirement: '附业绩' }] },
  })).rejects.toThrow('没有逐项覆盖');
  expect(useToolTaskStore.getState().reportHistory[input.key]).toMatchObject([{ report }]);
});
it('persists progress and results independently of a mounted page and rejects duplicate runs', async () => {
  let finish!: (value: any) => void;
  mocks.execute.mockImplementation(async (args) => {
    args.onUpdate({ status: 'running', content: '', events: [{ type: 'tool.call' }] });
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const pending = runPageTask(input);
  await vi.waitFor(() => expect(finish).toBeDefined());
  expect(isPageTaskRunning(input.key)).toBe(true);
  await expect(runPageTask(input)).rejects.toThrow('仍在处理中');
  expect(useToolTaskStore.getState().tasks[input.key].projection.events).toHaveLength(1);
  finish({ status: 'completed', content: '{"total":37}', events: [] });
  await expect(pending).resolves.toEqual({ total: 37 });
  expect(isPageTaskRunning(input.key)).toBe(false);
  expect(useToolTaskStore.getState().tasks[input.key].result).toEqual({ total: 37 });
  expect(pageTaskKey('same', 'project-a', action)).not.toBe(
    pageTaskKey('same', 'project-b', action),
  );
});
it('loads a complete result only through a registered artifact reference', async () => {
  mocks.execute.mockResolvedValue({
    status: 'completed',
    content: '{"resultSourceId":"report"}\n\n已完成审查。',
    events: [
      {
        type: 'artifact.created',
        payload: { sourceRef: { sourceId: 'report', name: 'report.json', size: 20 } },
      },
    ],
  });
  mocks.load.mockResolvedValue([{ encoding: 'utf8', content: '{"rows":[1,2,3]}' }]);
  await expect(runPageTask(input)).resolves.toEqual({ rows: [1, 2, 3] });
  mocks.execute.mockResolvedValue({
    status: 'completed',
    content: '{"resultSourceId":"unknown"}',
    events: [],
  });
  await expect(runPageTask(input)).rejects.toThrow('结果文件不可用');
  expect(mocks.load).toHaveBeenCalledTimes(1);
});
it('keeps excluded checks in the report history and sends only selected checks for review', async () => {
  const action = {
    ...input.action,
    result: 'report' as const,
    checklistCoverage: { field: 'checklist', label: 'requirement', section: 'matrix' },
  };
  const tender = new File(['tender'], '招标.docx');
  const bid = new File(['bid'], '投标.docx');
  const selected = { requirement: '15 天内交货', source: '招标第 2 页' };
  const excluded = [{ requirement: '提供样品', source: '招标第 3 页' }];
  const review = {
    title: '交付条件核对',
    summary: '按已选项审查',
    sections: [{
      id: 'matrix', title: '逐项审查', emptyMessage: '', groups: [{
        id: 'delivery', title: '交付条件', blocks: [{
          type: 'table',
          columns: ['审查项', '结论', '投标响应', '处理建议'],
          rows: [{
            cells: [selected.requirement, '不符合', '承诺 30 天交货', '缩短交货期'],
            source: '招标依据：招标第 2 页\n投标证据：投标第 1 页',
          }],
        }],
      }],
    }],
  };
  mocks.upload.mockResolvedValue([
    { sourceRef: { sourceId: 'tender', name: tender.name } },
    { sourceRef: { sourceId: 'bid', name: bid.name } },
  ]);
  mocks.execute.mockResolvedValue({
    status: 'completed',
    content: '{"resultSourceId":"review"}\n\n已完成。',
    events: [{ type: 'artifact.created', payload: { sourceRef: { sourceId: 'review', size: 1000 } } }],
  });
  mocks.load.mockResolvedValue([{ encoding: 'utf8', content: JSON.stringify(review) }]);
  const fields = {
    checklist: [selected],
    excluded,
    roles: [
      { position: 1, name: tender.name, role: '招标文件' },
      { position: 2, name: bid.name, role: '投标文件' },
    ],
  };
  await expect(runPageTask({ ...input, action, bidReview: true, files: [tender, bid], fields }))
    .resolves.toEqual(review);
  expect(mocks.execute.mock.calls[0][0].submission.formState).toEqual({
    checklist: [selected], roles: fields.roles,
  });
  expect(useToolTaskStore.getState().reportHistory[input.key][0]).toMatchObject({
    report: review, bidReviewScope: { tenderCount: 1, excluded },
  });
});
it('cancels a live task without accepting a late result', async () => {
  let finish!: (value: any) => void;
  mocks.execute.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = runPageTask(input);
  await vi.waitFor(() => expect(finish).toBeDefined());
  stopPageTask(input.key);
  finish({ status: 'completed', content: '{}', events: [] });
  await expect(pending).rejects.toThrow('已停止');
  expect(useToolTaskStore.getState().tasks[input.key].projection.status).toBe('cancelled');
});
