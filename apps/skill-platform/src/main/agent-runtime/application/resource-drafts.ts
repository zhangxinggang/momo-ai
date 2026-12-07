import type { DraftAction, ResourceFileEdit, TurnResourceDraft } from '@/shared/turn-resources';
import type { DAgentAppSlashItem, ICustomToolPlugin } from '@/types/modules';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { SkillDB } from '../../database';
import { checkPlugin, executePlugin } from '../../services/custom-tool/plugin-runtime';
import type { CustomToolWorkspaceService } from '../../services/custom-tool/workspace';
import { getLocalRepoPath } from '../../services/skill/installer/repo';
import { buildSkillSyncUpdateFromRepo } from '../../services/skill/sync/repo-sync';
import type { AgentStore } from '../persistence/store';
import {
  applyPackage,
  changedPaths,
  checkPackagePath,
  editPackage,
  packageRevision,
  readPackage,
  reviewFiles,
  type PackageFiles,
} from './skill-package';

interface SkillBase {
  root?: string;
  realRoot?: string;
  dbRevision?: string;
  appId?: string;
  resourceId: string;
  scope: string;
  name: string;
  preference: string;
  files: PackageFiles;
}

interface DraftRecord {
  summary: TurnResourceDraft;
  base?: SkillBase;
  files: PackageFiles;
  plugin?: ICustomToolPlugin;
  code?: string;
  journal?: { action: DraftAction; name: string; root: string };
}

export class ResourceDrafts {
  private locks = new Set<string>();
  readonly ready: Promise<void>;
  constructor(
    private store: AgentStore,
    private tools?: CustomToolWorkspaceService,
  ) {
    this.ready = this.recover();
  }

  private async recover() {
    const rows = this.store.db.prepare('SELECT run_id, id FROM agent_resource_commits').all() as {
      run_id: string;
      id: string;
    }[];
    for (const row of rows) {
      try {
        const journal = this.read(row.run_id, row.id).journal;
        if (journal) await this.applyDecision(row.run_id, row.id, journal.action, journal.name);
      } catch (error) {
        this.store.audit(row.run_id, 'resource.commit.interrupted', {
          id: row.id,
          message: String(error),
        });
      }
    }
  }

  preference(key: string, enabled?: boolean) {
    if (typeof key !== 'string' || !key || key.length > 2048) throw Error('无效技能标识');
    if (enabled !== undefined) {
      if (typeof enabled !== 'boolean') throw Error('无效开关');
      this.store.set('skill-evolution:' + key, String(enabled));
    }
    return this.store.get('skill-evolution:' + key) === 'true';
  }

  async capture(item: DAgentAppSlashItem): Promise<SkillBase> {
    let root: string | undefined;
    let fallback: string | undefined;
    let systemProvided = false;
    let appId: string | undefined;
    if (item.scope === 'application') {
      appId = item.resourceId.slice('application-skill:'.length);
      const skill = await new SkillDB().getById(appId);
      if (!skill) throw Error('技能已删除');
      systemProvided = skill.is_builtin === true || !!skill.source_url?.startsWith('default://');
      root = skill.local_repo_path || undefined;
      fallback = skill.instructions || skill.content;
    } else if (item.rootPath && item.directoryPath && item.entryFile === 'SKILL.md') {
      root = path.resolve(item.rootPath, ...item.directoryPath);
    }
    const files = root
      ? await readPackage(root)
      : editPackage({}, [{ path: 'SKILL.md', content: fallback || '' }]);
    if (!files['SKILL.md']) throw Error('无法定位技能入口');
    const entry = appId
      ? (fallback || '').trim()
      : Buffer.from(files['SKILL.md'], 'base64').toString('utf8');
    if (createHash('sha256').update(entry).digest('hex') !== item.resourceRevision)
      throw Error('技能版本已更新，请重新引用');
    return {
      root,
      realRoot: root ? await fs.realpath(root) : undefined,
      appId,
      dbRevision: fallback ? createHash('sha256').update(fallback).digest('hex') : undefined,
      files,
      scope: systemProvided ? 'system' : item.scope,
      resourceId: item.resourceId,
      name: item.label,
      preference: appId ? item.resourceId : 'project:' + root,
    };
  }

  stage(
    runId: string,
    input: {
      kind: 'tool' | 'skill';
      name: string;
      reason: string;
      edits?: ResourceFileEdit[];
      plugin?: ICustomToolPlugin;
      code?: string;
    },
    base?: SkillBase,
  ) {
    const name = base?.name || input.name.trim();
    if (input.kind === 'tool' && input.plugin && input.code) checkPlugin(input.code, input.plugin);
    if (!name || !input.reason.trim()) throw Error('需提供名称与变更原因');
    const files = input.kind === 'skill' ? editPackage(base?.files || {}, input.edits || []) : {};
    if (input.kind === 'tool' && (!input.plugin || !input.code?.trim()))
      throw Error('缺少工具定义或实现');
    if (base && !changedPaths(base.files, files).length) throw Error('技能内容未发生更改');
    const summary: TurnResourceDraft = {
      id: randomUUID(),
      kind: input.kind,
      name,
      reason: input.reason,
      sourceId: base?.resourceId,
      scope: base?.scope,
      status: 'pending',
    };
    const draft: DraftRecord = { summary, base, files, plugin: input.plugin, code: input.code };
    this.write(runId, draft);
    return summary;
  }

  private write(runId: string, draft: DraftRecord) {
    this.store.db.transaction(() => {
      this.store.db
        .prepare('INSERT OR REPLACE INTO agent_resource_drafts(id,run_id,payload) VALUES (?,?,?)')
        .run(draft.summary.id, runId, JSON.stringify(draft));
      if (draft.journal)
        this.store.db
          .prepare('INSERT OR REPLACE INTO agent_resource_commits(id,run_id) VALUES (?,?)')
          .run(draft.summary.id, runId);
      else
        this.store.db
          .prepare('DELETE FROM agent_resource_commits WHERE id=?')
          .run(draft.summary.id);
    })();
  }

  private read(runId: string, id: string): DraftRecord {
    const row = this.store.db
      .prepare('SELECT payload FROM agent_resource_drafts WHERE id=? AND run_id=?')
      .get(id, runId) as { payload: string } | undefined;
    if (!row) throw Error('本轮草稿不存在');
    return JSON.parse(row.payload);
  }

  status(runId: string, id: string): TurnResourceDraft {
    const row = this.store.db
      .prepare(
        "SELECT json_extract(payload,'$.summary') AS summary FROM agent_resource_drafts WHERE run_id=? AND id=?",
      )
      .get(runId, id) as { summary: string } | undefined;
    if (!row) throw Error('本轮草稿不存在');
    return JSON.parse(row.summary);
  }

  async runTool(runId: string, id: string, input: unknown, signal: AbortSignal) {
    const draft = this.read(runId, id);
    if (
      draft.summary.kind !== 'tool' ||
      draft.summary.status !== 'pending' ||
      !draft.plugin ||
      !draft.code
    )
      throw Error('本轮工具草稿不可试用');
    return executePlugin(draft.code, draft.plugin, input, signal);
  }

  review(runId: string, id: string) {
    const d = this.read(runId, id);
    return {
      summary: d.summary,
      files: d.plugin
        ? [
            { path: 'plugin.json', before: null, after: JSON.stringify(d.plugin, null, 2) },
            { path: 'execute.js', before: null, after: d.code! },
          ]
        : reviewFiles(d.base?.files || {}, d.files),
    };
  }

  async commit(runId: string, id: string, action: DraftAction, asName?: string) {
    await this.ready;
    return this.applyDecision(runId, id, action, asName);
  }

  private async applyDecision(runId: string, id: string, action: DraftAction, asName?: string) {
    if (!['save', 'replace', 'restore', 'discard'].includes(action)) throw Error('无效操作');
    const draft = this.read(runId, id);
    const s = draft.summary;
    if (
      (action === 'restore' && s.status === 'restored') ||
      (action !== 'restore' && s.status !== 'pending')
    )
      return s;
    if (action === 'restore' && s.status !== 'replaced') throw Error('此版本无法恢复');
    if (
      draft.journal &&
      (draft.journal.action !== action || (asName && asName !== draft.journal.name))
    )
      throw Error('请先重试上次未完成的保存');
    const name = (asName || draft.journal?.name || s.name).trim();
    if (action === 'save' && typeof asName === 'string' && !asName.trim())
      throw Error('请填写保存名称');
    const lock =
      action === 'save'
        ? s.kind + ':' + name.toLowerCase()
        : draft.base?.root || draft.base?.resourceId || id;
    if (this.locks.has(lock) || this.locks.has(id)) throw Error('资源正在保存');
    this.locks.add(lock);
    this.locks.add(id);
    try {
      if (action === 'discard') s.status = 'discarded';
      else if (s.kind === 'tool') {
        if (action !== 'save' || !this.tools || !draft.plugin) throw Error('无法保存工具');
        draft.journal = { action, name, root: name };
        this.write(runId, draft);
        try {
          s.target = await this.tools.publishPlugin(name, draft.plugin, draft.code!, id);
        } catch (error) {
          delete draft.journal;
          this.write(runId, draft);
          throw error;
        }
        s.status = 'saved';
      } else {
        const db = new SkillDB();
        await this.commitSkill(db, runId, draft, name, action);
      }
      if (action === 'save') s.savedName = name;
      delete draft.journal;
      this.write(runId, draft);
      return s;
    } finally {
      this.locks.delete(lock);
      this.locks.delete(id);
    }
  }

  private async commitSkill(
    db: SkillDB,
    runId: string,
    d: DraftRecord,
    name: string,
    action: DraftAction,
  ) {
    const saving = action === 'save';
    if (!saving && !d.base) throw Error('缺少原技能');
    if (saving) {
      checkPackagePath(name);
      if (name.includes('/')) throw Error('名称不能包含目录');
    }
    const app = d.base?.appId ? await db.getById(d.base.appId) : undefined;
    const root = saving ? getLocalRepoPath(name) : d.base!.root || getLocalRepoPath(d.base!.name);
    if (!saving && d.base?.appId) {
      // A record-only skill acquires its managed directory on the first replacement.
      const materialized =
        !d.base.root &&
        app?.local_repo_path === root &&
        (action === 'restore' || d.journal?.root === root);
      if (!app || ((app.local_repo_path || undefined) !== d.base.root && !materialized))
        throw Error('原技能已移动或删除');
    }
    const from = saving ? {} : action === 'restore' ? d.files : d.base!.files;
    const to = action === 'restore' ? d.base!.files : d.files;
    const existing = saving ? await db.getByName(name) : null;
    if (
      saving &&
      existing &&
      !(d.journal && existing.source_url === 'chat-draft://' + d.summary.id)
    )
      throw Error('同名技能已存在，请更改名称');
    const exists = await fs
      .stat(root)
      .then(() => true)
      .catch((e) => {
        if (e.code !== 'ENOENT') throw e;
        return false;
      });
    if (!d.journal && saving && exists) throw Error('技能目录已存在，请更改名称');
    if (!saving && !exists && d.base!.root) throw Error('技能目录已移动或删除');
    if (!saving && d.base?.realRoot && (await fs.realpath(root)) !== d.base.realRoot)
      throw Error('技能目录已移动');
    if (
      !saving &&
      app &&
      !d.journal &&
      action === 'replace' &&
      d.base?.dbRevision &&
      createHash('sha256')
        .update(app.instructions || app.content || '')
        .digest('hex') !== d.base.dbRevision
    )
      throw Error('当前技能正文已更新');
    if (d.journal && d.journal.root !== root) throw Error('技能保存位置已更改');
    const current = exists ? await readPackage(root) : {};
    const initial =
      !exists && !saving && app
        ? { 'SKILL.md': Buffer.from(app.instructions || app.content || '').toString('base64') }
        : current;
    if (!d.journal && packageRevision(initial) !== packageRevision(from))
      throw Error('当前技能已更新，请另存或重新生成草稿');
    if (
      d.journal &&
      Object.keys({ ...current, ...from, ...to }).some(
        (p) => current[p] !== from[p] && current[p] !== to[p],
      )
    )
      throw Error('保存期间技能又发生了修改，请先核对文件');
    // A persisted intent allows retry after a partial filesystem or database write.
    d.journal = { action, name, root };
    this.write(runId, d);
    if (!exists) await fs.mkdir(root, { recursive: true });
    await applyPackage(root, exists ? from : {}, to);
    const content = Buffer.from(to['SKILL.md'], 'base64').toString();
    if (saving) {
      const skill =
        existing ||
        (await db.create({
          name,
          content,
          instructions: content,
          protocol_type: 'skill',
          tags: [],
          is_favorite: false,
          source_url: 'chat-draft://' + d.summary.id,
          local_repo_path: root,
        }));
      d.summary.target = 'application-skill:' + skill.id;
    } else if (app) {
      await db.update(app.id, {
        ...buildSkillSyncUpdateFromRepo(app, content),
        local_repo_path: root,
      });
      d.summary.target = d.base!.resourceId;
    } else d.summary.target = d.base!.resourceId;
    d.summary.status = saving ? 'saved' : action === 'restore' ? 'restored' : 'replaced';
  }
}
