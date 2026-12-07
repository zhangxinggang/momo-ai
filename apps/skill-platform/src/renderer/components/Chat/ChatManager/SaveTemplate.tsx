import { splitToolPage } from '@/shared/tool-page';
import type { ICustomToolTreeNode } from '@/types/modules';
import type { IChatMessage } from '@momo/aichat';
import { useChatContext } from '@momo/aichat';
import { toAIConfig } from '@renderer/services/ai/defaults';
import { isBidReviewTemplate, refreshBidReviewView } from '@renderer/services/aichat/bid-review-template';
import { createCustomTool, listCustomToolTree } from '@renderer/services/custom-tool/api';
import { generateCustomToolView } from '@renderer/services/custom-tool/generation';
import { useCustomToolStore } from '@renderer/store/custom-tool';
import { useSettingsStore } from '@renderer/store/settings';
import { useUIStore } from '@renderer/store/ui';
import { App, Button, Input, Modal, TreeSelect } from 'antd';
import { useRef, useState } from 'react';

type Folder = { title: string; value: string; children: Folder[] };
function folders(nodes: ICustomToolTreeNode[]): Folder[] {
  return nodes
    .filter((node) => node.kind === 'folder')
    .map((node) => ({
      title: node.name,
      value: node.id,
      children: folders(node.children || []),
    }));
}

export function SaveTemplate({ message }: { message: IChatMessage }) {
  const view = message.generatedView!;
  const { message: toast } = App.useApp();
  const { currentModel, currentSession } = useChatContext();
  const [open, setOpen] = useState(false);
  const [tree, setTree] = useState<Folder[]>([]);
  const [folder, setFolder] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function choose() {
    try {
      setTree([{ title: '工具箱', value: '', children: folders(await listCustomToolTree()) }]);
      const title =
        view.kind === 'html'
          ? new DOMParser().parseFromString(view.content, 'text/html').title
          : view.content.match(/^root\s*=\s*(?:AgentTask|FileTask|Card)\(\s*"([^"]+)"/)?.[1];
      setName(title || '自定义工具');
      setFolder('');
      setOpen(true);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '目录读取失败');
    }
  }
  async function extractTemplate() {
    if (view.kind === 'html' && isBidReviewTemplate(view.content)) return refreshBidReviewView(view);
    // A single FileTask declares only the reusable upload interface. Its result, selected
    // file and user state live exclusively in the separate task store.
    if (
      view.kind === 'openui' &&
      !view.sourceRefs?.length &&
      /^root\s*=\s*FileTask\([^\r\n]+\)\s*$/.test(view.content.trim())
    )
      return view;
    const models = useSettingsStore.getState().aiModels;
    const model =
      models.find((m) => m.type === 'chat' && m.id === currentModel) ||
      models.find((m) => m.type === 'chat');
    if (!model) throw new Error('请先配置生成模板的对话模型');
    const messages = currentSession?.messages || [];
    const index = messages.findIndex((item) => item.id === message.id);
    const request =
      index >= 0
        ? messages
            .slice(0, index)
            .reverse()
            .find((item) => item.role === 'user')
        : undefined;
    const skills = (request?.invocations || (request?.invocation ? [request.invocation] : []))
      .filter((item) => item.kind === 'skill')
      .map((item) => item.command);
    const template = await generateCustomToolView(
      toAIConfig(model),
      {
        kind: view.kind,
        currentContent: view.content,
        instruction:
          '将当前版本提取为可重复使用的空白模板。逐项保留布局、字段、业务指令、按钮、技能绑定、动作 ID 和结果展示位置。清空填写值、硬编码业务样本、附件引用、人员信息及已有结论，所有业务文件改为每次运行时选择。若原界面是静态业务结果，生成能用新材料重做该项业务的输入表单和结果区。OpenUI 业务表单使用 AgentTask 或 FileTask，HTML 业务表单声明 momo-actions 并通过 window.momo.invoke 提交。纯展示页面保留展示结构。' +
          (skills.length
            ? '原任务使用的技能为 ' + JSON.stringify(skills) + '，执行同一业务时保留对应技能绑定。'
            : ''),
      },
      () => {},
      { context: 'chat', temperature: 0.1 },
    );
    if (view.sourceRefs?.some((ref) => template.content.includes(ref.sourceId)))
      throw new Error('模板仍引用本次会话文件，请重试');
    if (/data:(?:application\/[^;,]+|image\/[^;,]+);base64,/i.test(template.content))
      throw new Error('模板中包含内嵌文件，请重试');
    if (view.kind === 'html') {
      const before = splitToolPage(view.content).actions || {};
      const after = splitToolPage(template.content).actions || {};
      if (
        Object.entries(before).some(
          ([id, action]) =>
            !after[id] || after[id].result !== action.result || after[id].skill !== action.skill,
        )
      )
        throw new Error('模板未保留原有业务动作，请重试');
    }
    return template;
  }
  async function save() {
    if (lock.current || !name.trim()) return;
    lock.current = true;
    setBusy(true);
    try {
      const template = await extractTemplate();
      const saved = await createCustomTool(folder || null, name.trim(), {
        kind: 'openui',
        template: { kind: template.kind, content: template.content },
      });
      await useCustomToolStore.getState().loadTree();
      setOpen(false);
      toast.success(
        <span>
          已保存到工具箱{' '}
          <Button
            type='link'
            onClick={() => {
              useUIStore.getState().setViewMode('toolbox');
              void useCustomToolStore.getState().selectFile(saved.id);
            }}>
            打开工具
          </Button>
        </span>,
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  if (view.status !== 'complete') return null;
  return (
    <>
      <Button size='small' type='text' onClick={() => void choose()}>
        保存到工具箱
      </Button>
      <Modal
        title='保存到工具箱'
        open={open}
        confirmLoading={busy}
        cancelButtonProps={{ disabled: busy }}
        okButtonProps={{ disabled: !name.trim() }}
        onCancel={() => {
          if (!busy) setOpen(false);
        }}
        onOk={() => void save()}
        okText='保存'>
        <label>
          工具名称
          <Input value={name} disabled={busy} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          工具箱目录
          <TreeSelect
            aria-label='工具箱目录'
            style={{ width: '100%' }}
            disabled={busy}
            treeDefaultExpandAll
            treeData={tree}
            value={folder}
            onChange={setFolder}
          />
        </label>
      </Modal>
    </>
  );
}
