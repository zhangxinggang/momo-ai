import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { listAgentAppSlash, prepareAgentAppSubmit } from '../../services/agent-app';
import { CustomToolWorkspaceService } from '../../services/custom-tool/workspace';
import { testStore } from '../persistence/test-store';
import { validateSchema } from '../tools/manifest';
import { draftSchema } from './draft-schema';
import { ResourceDrafts } from './resource-drafts';
import { editPackage } from './skill-package';

vi.mock('../../services/skill/installer', () => ({ SkillInstaller: {} }));
vi.mock('../../services/skill/installer/utils', () => ({
  getPlatformGlobalRulePath: () => '',
  getPlatformRootDir: () => '',
  getPlatformSkillsDir: () => '',
}));
const records = vi.hoisted(() => new Map<string, any>());
vi.mock('../../database', () => ({
  SkillDB: class {
    async getAll() {
      return [...records.values()];
    }
    async getById(id: string) {
      return records.get(id);
    }
    async getByName(name: string) {
      return [...records.values()].find((s) => s.name === name);
    }
    async update(id: string, update: object) {
      Object.assign(records.get(id), update);
      return records.get(id);
    }
    async create(data: { name: string }) {
      const row = { ...data, id: 'saved-' + data.name };
      records.set(row.id, row);
      return row;
    }
  },
}));
vi.mock('../../services/skill/installer/repo', () => ({
  getLocalRepoPath: (name: string) => path.join(root, 'skills', name),
}));
let root: string;
let store: ReturnType<typeof testStore>;
let drafts: ResourceDrafts;
const item = {
  resourceId: 'application-skill:sys',
  resourceRevision: createHash('sha256').update('审查规则').digest('hex'),
  command: '/review',
  label: '审查',
  kind: 'skill' as const,
  scope: 'application' as const,
};
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'momo-draft-'));
  const repo = path.join(root, 'skills', 'review');
  await mkdir(path.join(repo, 'references'), { recursive: true });
  await writeFile(path.join(repo, 'SKILL.md'), '审查规则');
  await writeFile(path.join(repo, 'references', 'scores.md'), '旧模板');
  records.set('sys', {
    id: 'sys',
    name: '审查',
    local_repo_path: repo,
    instructions: '审查规则',
    source_url: 'default://review.zip',
  });
  store = testStore();
  drafts = new ResourceDrafts(store, new CustomToolWorkspaceService(path.join(root, 'tools')));
});
afterEach(async () => {
  store.db.close();
  records.clear();
  await rm(root, { recursive: true, force: true });
});
it('keeps a reference-file-only change across reload and replaces, forks or restores against the full baseline', async () => {
  const base = await drafts.capture(item);
  expect(drafts.preference(base.preference)).toBe(false);
  drafts.preference(base.preference, true);
  const input = {
    kind: 'skill' as const,
    name: '审查',
    reason: '价格分单列',
    edits: [{ path: 'references/scores.md', content: '新模板' }],
  };
  validateSchema(draftSchema, input);
  const first = drafts.stage('run', input, base);
  const other = drafts.stage('second', input, base);
  expect(() => drafts.status('second', first.id)).toThrow();
  const restarted = new ResourceDrafts(store);
  expect(restarted.preference(base.preference)).toBe(true);
  expect(restarted.review('run', first.id).files).toEqual([
    { path: 'references/scores.md', before: '旧模板', after: '新模板' },
  ]);
  await restarted.commit('run', first.id, 'replace');
  expect((await drafts.capture(item)).files['references/scores.md']).toBe(
    Buffer.from('新模板').toString('base64'),
  );
  expect(records.get('sys').source_url).toBe('default://review.zip');
  await expect(drafts.commit('second', other.id, 'replace')).rejects.toThrow('已更新');
  const copy = await drafts.commit('second', other.id, 'save', '副本');
  expect(copy.target).toBe('application-skill:saved-副本');
  expect(await readFile(path.join(root, 'skills', '副本', 'SKILL.md'), 'utf8')).toBe('审查规则');
  expect(drafts.preference(copy.target!)).toBe(false);
  await drafts.commit('run', first.id, 'restore');
  expect(await readFile(path.join(base.root!, 'references/scores.md'), 'utf8')).toBe('旧模板');
});
it('preserves the old directory if the source was moved to the managed root after capture', async () => {
  const base = await drafts.capture(item);
  const draft = drafts.stage(
    'run',
    {
      kind: 'skill',
      name: '审查',
      reason: '更新',
      edits: [{ path: 'SKILL.md', content: '候选正文' }],
    },
    base,
  );
  records.get('sys').local_repo_path = path.join(root, 'skills', '审查');
  await expect(drafts.commit('run', draft.id, 'replace')).rejects.toThrow('已移动');
  expect(await readFile(path.join(base.root!, 'SKILL.md'), 'utf8')).toBe('审查规则');
});

it('recovers the interrupted database update and resolves the replacement on the following question', async () => {
  const base = await drafts.capture(item);
  const draft = drafts.stage(
    'run',
    {
      kind: 'skill',
      name: '审查',
      reason: '保留改进',
      edits: [{ path: 'SKILL.md', content: '按价格分单列' }],
    },
    base,
  );
  const { SkillDB } = await import('../../database');
  const interruption = vi
    .spyOn(SkillDB.prototype, 'update')
    .mockRejectedValueOnce(Error('模拟退出'));
  await expect(drafts.commit('run', draft.id, 'replace')).rejects.toThrow('模拟退出');
  interruption.mockRestore();
  const reopened = new ResourceDrafts(store);
  await reopened.ready;
  expect(reopened.status('run', draft.id).status).toBe('replaced');
  const saved = (await listAgentAppSlash(undefined, [])).items.find(
    (s) => s.resourceId === item.resourceId,
  )!;
  const prepared = await prepareAgentAppSubmit({
    folderPaths: [],
    content: saved.command + ' 复查',
    displayContent: '复查',
    invocation: saved,
  });
  expect(prepared.content).toContain('按价格分单列');
  await reopened.commit('run', draft.id, 'restore');
  expect(records.get('sys').instructions).toBe('审查规则');
});
it('publishes only validated tools and invokes the saved tool from a fresh catalog', async () => {
  const plugin = {
    identifier: 'sum',
    description: '求和',
    inputSchema: { type: 'object' },
    outputSchema: { type: 'integer' },
    tests: [{ name: 'sum', input: { a: 2, b: 4 }, expected: 6 }],
  };
  const input = {
    kind: 'tool' as const,
    name: '求和',
    reason: '可复用',
    plugin,
    code: 'function execute(input){return input.a+input.b;}',
  };
  const invalid = drafts.stage('run', { ...input, code: 'function execute(){return 0;}' });
  await expect(drafts.commit('run', invalid.id, 'save')).rejects.toThrow();
  const next = new CustomToolWorkspaceService(path.join(root, 'tools'));
  expect(next.pluginTools()).toHaveLength(0);
  const draft = drafts.stage('run', input);
  expect(await drafts.runTool('run', draft.id, { a: 1, b: 3 }, new AbortController().signal)).toBe(
    4,
  );
  await drafts.commit('run', draft.id, 'save');
  await drafts.commit('run', draft.id, 'save');
  expect(next.pluginTools()).toHaveLength(1);
  expect(
    await next
      .pluginTools()[0]
      .execute({ a: 3, b: 5 }, { signal: new AbortController().signal } as never),
  ).toBe(8);
});
it('creates a standalone skill and rejects unsafe or ambiguous package paths', async () => {
  const input = {
    kind: 'skill' as const,
    name: '新技能',
    reason: '提取复用',
    edits: [{ path: 'SKILL.md', content: '归类并导出' }],
  };
  const draft = drafts.stage('run', input);
  await drafts.commit('run', draft.id, 'save');
  expect(await readFile(path.join(root, 'skills', '新技能', 'SKILL.md'), 'utf8')).toBe(
    '归类并导出',
  );
  const saved = (await listAgentAppSlash(undefined, [])).items.find((i) => i.label === '新技能')!;
  expect(saved.command).toBe('/新技能');
  const nextTurn = await prepareAgentAppSubmit({
    folderPaths: [],
    content: '/新技能 处理文件',
    displayContent: '处理文件',
    invocation: saved,
  });
  expect(nextTurn.content).toContain('归类并导出');
  for (const path of ['../outside', 'C:/outside', 'references/CON', 'a/../x'])
    expect(() => editPackage({}, [...input.edits, { path, content: 'x' }])).toThrow();
});
