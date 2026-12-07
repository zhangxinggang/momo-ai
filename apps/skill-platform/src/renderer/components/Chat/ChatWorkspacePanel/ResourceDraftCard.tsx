import type { DraftAction, DraftFileReview, TurnResourceDraft } from '@/shared/turn-resources';
import { isCustomToolDirty, useCustomToolStore, useSkillStore, useUIStore } from '@renderer/store';
import { SkillFileEditor } from '@renderer/components/Skill/SkillFileEditor';
import { App, Button, Input, Modal } from 'antd';
import { useEffect, useState } from 'react';

const states = {
  pending: '待处理',
  saved: '已保存',
  replaced: '已替换',
  discarded: '已放弃',
  restored: '已恢复',
};
export function ResourceDraftCard({
  draft,
  runId,
  count = 0,
  failed = false,
}: {
  draft: TurnResourceDraft;
  runId: string;
  count?: number;
  failed?: boolean;
}) {
  const [summary, setSummary] = useState(draft);
  const [files, setFiles] = useState<DraftFileReview[]>([]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(draft.sourceId ? draft.name + ' 副本' : draft.name);
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState(false);
  const { message } = App.useApp();
  const api = window.api.agentRuntime;
  useEffect(() => {
    let live = true;
    api
      .resourceDraftStatus(runId, draft.id)
      .then((s) => {
        if (live) setSummary(s);
      })
      .catch((e) => {
        if (live) message.error(String(e));
      });
    const changed = (e: Event) => {
      const summary = (e as CustomEvent<TurnResourceDraft>).detail;
      if (summary?.id === draft.id) setSummary(summary);
    };
    window.addEventListener('chat:resource-draft', changed);
    return () => {
      live = false;
      window.removeEventListener('chat:resource-draft', changed);
    };
  }, [runId, draft.id, api, message]);
  async function openSaved() {
    if (!summary.target) return;
    if (summary.kind === 'skill') {
      setEditor(true);
      return;
    }
    try {
      if (isCustomToolDirty()) throw Error('请先保存工具箱中正在编辑的工具');
      const store = useCustomToolStore.getState();
      await store.loadTree();
      await store.selectFile(summary.target);
      if (useCustomToolStore.getState().document?.id !== summary.target)
        throw Error('工具已移动或删除');
      useUIStore.getState().setViewMode('toolbox');
    } catch (e) {
      message.error(String(e));
    }
  }
  async function preview() {
    try {
      const result = await api.reviewResourceDraft(runId, draft.id);
      setFiles(result.files);
      setSummary(result.summary);
      setOpen(true);
    } catch (e) {
      message.error(String(e));
    }
  }
  async function commit(action: DraftAction) {
    setBusy(true);
    try {
      const s = await api.commitResourceDraft(
        runId,
        draft.id,
        action,
        action === 'save' ? name : undefined,
      );
      setSummary(s);
      setOpen(false);
      window.dispatchEvent(new CustomEvent('chat:resource-draft', { detail: s }));
      message.success(states[s.status]);
      if (s.kind === 'skill' && action !== 'discard') await useSkillStore.getState().loadSkills();
    } catch (e) {
      message.error(String(e));
    } finally {
      setBusy(false);
    }
  }
  const pending = summary.status === 'pending';
  const scope =
    summary.scope === 'project'
      ? '当前项目'
      : summary.scope === 'global'
        ? '全局技能'
        : summary.scope === 'system'
          ? '系统技能（已安装）'
          : '我的 Skills';
  return (
    <div className='border-border mb-2 rounded-md border p-3 text-sm'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <strong>{summary.name}</strong>
        <span>
          {summary.sourceId ? '已更改' : '本轮新增'} · {states[summary.status]}
        </span>
      </div>
      <p className='my-2'>{summary.reason}</p>
      {count > 0 && (
        <p>
          本轮调用 {count} 次{failed ? ' · 有失败记录' : ''}
        </p>
      )}
      <Button size='small' onClick={preview}>
        {summary.sourceId ? '查看差异' : pending ? '预览并保存' : '查看定义'}
      </Button>
      {summary.status === 'saved' && (
        <Button type='link' size='small' onClick={openSaved}>
          {summary.kind === 'tool' ? '在工具箱中查看' : '打开已保存技能'}
        </Button>
      )}
      {editor && summary.target && (
        <SkillFileEditor
          skillId={summary.target.slice('application-skill:'.length)}
          skillName={summary.savedName || summary.name}
          requestedPath={{ path: 'SKILL.md', requestId: 1 }}
          isOpen
          onClose={() => setEditor(false)}
          onSave={async () => {
            await useSkillStore
              .getState()
              .syncSkillFromRepo(summary.target!.slice('application-skill:'.length));
          }}
        />
      )}
      <Modal
        open={open}
        title={summary.name}
        onCancel={() => !busy && setOpen(false)}
        footer={null}
        width={860}>
        <p>{summary.reason}</p>
        {files.map((file) => (
          <details key={file.path} open={files.length === 1}>
            <summary>
              {file.before === null ? '新增' : file.after === null ? '删除' : '修改'} · {file.path}
            </summary>
            <div className='grid gap-2 sm:grid-cols-2'>
              {[file.before, file.after].map((text, i) => (
                <div key={i} className='min-w-0'>
                  <small>{i ? '候选版本' : '原版本'}</small>
                  <pre className='max-h-80 overflow-auto whitespace-pre-wrap break-all'>
                    {text ?? '（无此文件）'}
                  </pre>
                </div>
              ))}
            </div>
          </details>
        ))}
        {pending && (
          <div className='mt-4 grid gap-2'>
            <label>
              保存名称
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className='flex flex-wrap gap-2'>
              {summary.sourceId && (
                <Button type='primary' disabled={busy} onClick={() => commit('replace')}>
                  替换{scope}中的原版本
                </Button>
              )}
              <Button
                type={summary.sourceId ? 'default' : 'primary'}
                disabled={busy || !name.trim()}
                onClick={() => commit('save')}>
                {summary.sourceId
                  ? '另存为新技能'
                  : summary.kind === 'skill'
                    ? '保存到我的 Skills'
                    : '保存到工具箱'}
              </Button>
              <Button disabled={busy} onClick={() => commit('discard')}>
                放弃草稿
              </Button>
            </div>
          </div>
        )}
        {summary.status === 'replaced' && (
          <Button disabled={busy} onClick={() => commit('restore')}>
            恢复替换前版本
          </Button>
        )}
      </Modal>
    </div>
  );
}
