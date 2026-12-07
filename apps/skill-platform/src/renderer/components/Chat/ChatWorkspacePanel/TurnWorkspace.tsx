import { ResourceDraftCard } from './ResourceDraftCard';
import { SkillEvolutionSwitch } from '@renderer/components/Skill/SkillEvolutionSwitch';
import { toolLabel } from '@momo/aichat';
import type { ICustomToolTreeNode } from '@/types/modules';
import type { IChatMessage, ISlashInvocation } from '@momo/aichat';
import { SkillFileEditor } from '@renderer/components/Skill/SkillFileEditor';
import { listAgentAppSlashCommands } from '@renderer/services/agent-app/api';
import { openChatSourceFile } from '@renderer/services/chat/workspace-panel';
import { listCustomToolTree } from '@renderer/services/custom-tool/api';
import { openPath } from '@renderer/services/desktop';
import { listMcpTools } from '@renderer/services/mcp/api';
import {
  isCustomToolDirty,
  useCustomToolStore,
  useSettingsStore,
  useSkillStore,
  useUIStore,
} from '@renderer/store';
import { useChatProjectStore } from '@renderer/store/chat';
import { App, Modal, Select } from 'antd';
import {
  AlertCircleIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleIcon,
  ClipboardCheckIcon,
  DownloadIcon,
  FileTextIcon,
  FolderOpenIcon,
  LoaderCircleIcon,
  PackageIcon,
  RotateCwIcon,
  Settings2Icon,
} from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import type { EWorkspacePanelTab } from './index';
import styles from './index.module.less';
import {
  turnDrafts,
  turnToolActivities,
  workspaceTurnActivity,
  workspaceTurnFailure,
  workspaceTurnResources,
} from './turn-workspace';

const McpSettingsPanel = lazy(() =>
  import('@renderer/components/Settings/sections/SkillSettings/McpSettingsPanel').then(
    (module) => ({
      default: module.McpSettingsPanel,
    }),
  ),
);

type Turn = { user?: IChatMessage; reply?: IChatMessage };
type Retry = (userMessageId: string, modelId?: string) => Promise<void>;

export function TurnOverview({
  user,
  reply,
  roots,
  onOpen,
  onRetry,
  onDownloadLog,
  viewTaskError,
}: Turn & {
  roots: string[];
  onOpen: (tab: EWorkspacePanelTab) => void;
  onRetry?: Retry;
  onDownloadLog?: () => void;
  viewTaskError?: string;
}) {
  const { message } = App.useApp();
  const models = useSettingsStore((state) => state.aiModels);
  const { tools } = workspaceTurnResources(user, reply);
  const { tasks, directory, artifacts } = workspaceTurnActivity(reply);
  const replyFailure = workspaceTurnFailure(reply);
  const failure = replyFailure || viewTaskError;
  const modelId = reply?.requestSnapshot?.modelId ?? user?.requestSnapshot?.modelId;
  const model = models.find((item) => item.id === modelId && item.type === 'chat');
  const [selection, setSelection] = useState('');
  const [pending, setPending] = useState(false);
  const options = models
    .filter((item) => item.type === 'chat')
    .map((item) => ({ value: item.id, label: item.name || item.model }));
  const selected = options.some((item) => item.value === selection)
    ? selection
    : model
      ? modelId
      : options[0]?.value;

  async function retry() {
    if (!user || !onRetry || pending) return;
    setPending(true);
    try {
      await onRetry(user.id, selected);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className={styles.turnDesk}>
      <header className={styles.turnHeading}>
        <h2>任务监控</h2>
        {user && <p title={user.content}>{user.content}</p>}
        {model && <span>{model.name || model.model}</span>}
      </header>
      {failure && (
        <section className={styles.turnFailure} aria-label='问答失败'>
          <div className={styles.turnFailureTitle}>
            <AlertCircleIcon size={17} /> 本轮未完成
          </div>
          <p role='alert'>{failure}</p>
          <div className={styles.turnActions}>
            {replyFailure && options.length > 0 && (
              <Select
                aria-label='重试使用的模型'
                className={styles.retryModel}
                disabled={pending || reply?.isLoading}
                options={options}
                value={selected}
                onChange={setSelection}
              />
            )}
            {replyFailure ? (
              <button
                type='button'
                className={styles.turnPrimary}
                disabled={!onRetry || pending || !selected}
                onClick={() => void retry()}>
                <RotateCwIcon size={15} /> 重试本轮
              </button>
            ) : (
              <button
                type='button'
                className={styles.turnPrimary}
                onClick={() =>
                  document
                    .getElementById(`generated-view-${reply?.id}`)
                    ?.scrollIntoView({ block: 'start' })
                }>
                返回任务界面
              </button>
            )}
            <button
              type='button'
              className={styles.turnSecondary}
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent('app:open-settings', { detail: { section: 'ai' } }),
                )
              }>
              <Settings2Icon size={15} /> 模型设置
            </button>
            {onDownloadLog && (
              <button type='button' className={styles.turnSecondary} onClick={onDownloadLog}>
                <DownloadIcon size={15} /> 下载日志
              </button>
            )}
          </div>
        </section>
      )}
      <div className={styles.activityGroups}>
        <details open>
          <summary>
            待办
            {tasks.length > 0 && (
              <small>
                {tasks.filter((task) => task.status === 'completed').length} / {tasks.length}
              </small>
            )}
            <ChevronDownIcon size={14} aria-hidden />
          </summary>
          {tasks.length ? (
            <ul className={styles.activityTasks}>
              {tasks.map((task) => {
                const Icon =
                  task.status === 'completed'
                    ? CheckCircle2Icon
                    : task.status === 'running' && reply?.isLoading
                      ? LoaderCircleIcon
                      : CircleIcon;
                const status =
                  task.status === 'completed'
                    ? '已完成'
                    : task.status === 'running'
                      ? reply?.isLoading
                        ? '进行中'
                        : '未完成'
                      : '待处理';
                return (
                  <li key={task.id} data-status={task.status} title={status}>
                    <Icon size={15} aria-label={status} />
                    <span>{task.title}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className={styles.turnEmpty}>本轮暂无待办。</p>
          )}
        </details>
        <details open>
          <summary>
            产物
            <ChevronDownIcon size={14} aria-hidden />
          </summary>
          <ul className={styles.activityFiles}>
            {directory && (
              <li>
                <button
                  type='button'
                  title={directory}
                  onClick={() =>
                    void openPath(directory)
                      .then((result) => {
                        if (result && !result.success)
                          message.error(result.error || '打开工作目录失败');
                      })
                      .catch(() => message.error('打开工作目录失败'))
                  }>
                  <FolderOpenIcon size={15} aria-hidden /> 本轮工作目录
                </button>
              </li>
            )}
            {artifacts.map((source) => (
              <li key={source.sourceId}>
                <button type='button' onClick={() => openChatSourceFile(source)}>
                  <FileTextIcon size={15} aria-hidden /> {source.name}
                </button>
              </li>
            ))}
          </ul>
          {!directory && !artifacts.length && <p className={styles.turnEmpty}>本轮暂无产物。</p>}
        </details>
        <details open>
          <summary>
            技能
            <ChevronDownIcon size={14} aria-hidden />
          </summary>
          <TurnSkills user={user} reply={reply} roots={roots} compact />
        </details>
        <details open>
          <summary>
            独立工具
            {tools.length > 0 &&
              !reply?.runtimeEvents?.some((e) => e.payload.scope === 'standalone') && (
                <small>历史记录归属未知</small>
              )}
            {tools.length > 0 && <small>{tools.length} 项</small>}
            <ChevronDownIcon size={14} aria-hidden />
          </summary>
          {turnDrafts(reply)
            .filter((item) => item.draft.kind === 'tool')
            .map((item) => (
              <ResourceDraftCard key={item.draft.id} {...item} />
            ))}
          {tools.length > 0 ? (
            <ul className={styles.activityFiles}>
              {tools.map((tool) => (
                <li key={tool.id}>
                  <button type='button' onClick={() => onOpen('tools')}>
                    <PackageIcon size={15} aria-hidden /> {tool.title} · {tool.count} 次{' '}
                    {tool.failed ? ' · 有失败记录' : ''}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            !turnDrafts(reply).some((item) => item.draft.kind === 'tool') && (
              <p className={styles.turnEmpty}>本轮暂无独立工具调用。</p>
            )
          )}
        </details>
      </div>
    </div>
  );
}

type SkillEditorTarget = { name: string; id: string; localPath?: string; entryFile: string };

export function TurnSkills({
  user,
  reply,
  roots,
  compact = false,
}: Turn & { roots: string[]; compact?: boolean }) {
  const { message } = App.useApp();
  const agentAppIds = useChatProjectStore((state) => state.activeAgentAppIds);
  const [editor, setEditor] = useState<SkillEditorTarget>();
  const [pending, setPending] = useState('');
  const { skills } = workspaceTurnResources(user, reply);

  async function edit(resource: ISlashInvocation) {
    setPending(resource.resourceId);
    try {
      const catalog = await listAgentAppSlashCommands({ agentAppIds, folderPaths: roots });
      const item = catalog.items.find((candidate) => candidate.resourceId === resource.resourceId);
      if (!item) throw new Error('这项资源已移动、删除，或当前项目未启用其 Agent。');
      if (item.scope === 'application' && item.resourceId.startsWith('application-skill:')) {
        setEditor({
          name: item.label,
          id: item.resourceId.slice('application-skill:'.length),
          entryFile: 'SKILL.md',
        });
      } else if (item.rootPath && item.entryFile) {
        const separator = item.rootPath.includes('\\') ? '\\' : '/';
        setEditor({
          name: item.label,
          id: item.resourceId,
          localPath: [item.rootPath, ...(item.directoryPath ?? [])].join(separator),
          entryFile: item.entryFile,
        });
      } else {
        throw new Error('无法定位这项资源的文件。');
      }
    } catch (error) {
      message.error(error instanceof Error ? error.message : '打开技能失败');
    } finally {
      setPending('');
    }
  }

  return (
    <div className={compact ? styles.activitySkills : styles.turnDesk}>
      {!compact && (
        <header className={styles.turnHeading}>
          <h2>本轮技能与命令</h2>
        </header>
      )}
      {turnDrafts(reply)
        .filter((item) => item.draft.kind === 'skill')
        .map((item) => (
          <ResourceDraftCard key={item.draft.id} {...item} />
        ))}
      {!skills.length && !turnDrafts(reply).some((item) => item.draft.kind === 'skill') && (
        <p className={styles.turnEmpty}>本轮还未使用技能或命令。</p>
      )}
      <ul className={styles.turnResources}>
        {skills.map((resource) => (
          <li key={resource.resourceId}>
            <BookOpenIcon size={18} aria-hidden />
            <span>
              <strong>{resource.label || resource.command}</strong>
              <small>
                {resource.command} · {resource.agentAppName || '应用技能'}
              </small>
              {resource.kind === 'skill' && (
                <SkillEvolutionSwitch resourceKey={resource.preferenceKey || resource.resourceId} />
              )}
              {resource.draftUnavailable && (
                <small>无法生成改进草稿：{resource.draftUnavailable}</small>
              )}
              {turnToolActivities(reply, resource.resourceId).length > 0 && (
                <details>
                  <summary>技能内部调用</summary>
                  {turnToolActivities(reply, resource.resourceId).map((t) => (
                    <small key={t.key}>{toolLabel(t)}</small>
                  ))}
                </details>
              )}
            </span>
            <button
              type='button'
              className={styles.turnSecondary}
              disabled={Boolean(pending)}
              onClick={() => void edit(resource)}>
              {pending === resource.resourceId ? '正在定位…' : '编辑'}
            </button>
          </li>
        ))}
      </ul>
      {editor && (
        <SkillFileEditor
          key={editor.id}
          skillId={editor.id}
          skillName={editor.name}
          localPath={editor.localPath}
          requestedPath={{ path: editor.entryFile, requestId: 1 }}
          isOpen
          onClose={() => setEditor(undefined)}
          onSave={
            editor.localPath
              ? undefined
              : async () => {
                  await useSkillStore.getState().syncSkillFromRepo(editor.id);
                }
          }
        />
      )}
    </div>
  );
}

function findPlugin(
  nodes: ICustomToolTreeNode[],
  identifier: string,
): ICustomToolTreeNode | undefined {
  for (const node of nodes) {
    if (node.toolIdentifier === identifier) return node;
    const child = node.children && findPlugin(node.children, identifier);
    if (child) return child;
  }
}

export function TurnTools({ user, reply, onBidReview }: Turn & { onBidReview: () => void }) {
  const { message } = App.useApp();
  const [pending, setPending] = useState('');
  const [mcpServer, setMcpServer] = useState<string>();
  const { tools } = workspaceTurnResources(user, reply);

  async function edit(id: string) {
    setPending(id);
    try {
      if (id.startsWith('mcp.')) {
        const tool = (await listMcpTools()).find((item) => item.name === id.slice(4));
        if (!tool) throw new Error('此 MCP 工具当前不可用。');
        setMcpServer(tool.serverName);
        return;
      }
      if (isCustomToolDirty()) throw new Error('请先保存工具箱中正在编辑的工具。');
      const node = findPlugin(await listCustomToolTree(), id.slice('custom.'.length));
      if (!node) throw new Error('此工具已从工具箱移除。');
      const store = useCustomToolStore.getState();
      await store.selectFile(node.id);
      if (useCustomToolStore.getState().document?.id !== node.id) throw new Error('工具读取失败。');
      useUIStore.getState().setViewMode('toolbox');
      useCustomToolStore.getState().enterEditMode();
    } catch (error) {
      message.error(error instanceof Error ? error.message : '打开工具失败');
    } finally {
      setPending('');
    }
  }

  return (
    <div className={styles.turnDesk}>
      <header className={styles.turnHeading}>
        <h2>本轮调用</h2>
      </header>
      {!tools.length && <p className={styles.turnEmpty}>本轮还未调用工具。</p>}
      <ul className={styles.turnResources}>
        {tools.map((tool) => {
          const editable = tool.id.startsWith('custom.') || tool.id.startsWith('mcp.');
          return (
            <li key={tool.id}>
              <PackageIcon size={18} aria-hidden />
              <span>
                <strong>{tool.title}</strong>
                <small>
                  {tool.count ? `调用 ${tool.count} 次` : '已有执行记录'}
                  {tool.failed ? ' · 有失败记录' : ''}
                </small>
              </span>
              {editable ? (
                <button
                  type='button'
                  className={styles.turnSecondary}
                  disabled={Boolean(pending)}
                  onClick={() => void edit(tool.id)}>
                  编辑
                </button>
              ) : (
                <small>系统工具</small>
              )}
            </li>
          );
        })}
      </ul>
      <header className={styles.turnHeading}>
        <h2>可用工具</h2>
      </header>
      <div className={styles.turnShortcuts}>
        <button type='button' onClick={onBidReview}>
          <ClipboardCheckIcon size={18} aria-hidden />
          <span>
            <strong>标书审查</strong>
            <small>提取招标要求，逐项核对投标响应</small>
          </span>
          <ChevronRightIcon size={14} aria-hidden />
        </button>
      </div>
      {mcpServer && (
        <Modal
          title={`MCP · ${mcpServer}`}
          open
          footer={null}
          width={880}
          onCancel={() => setMcpServer(undefined)}>
          <Suspense fallback={<p role='status'>正在载入工具配置…</p>}>
            <McpSettingsPanel initialServer={mcpServer} />
          </Suspense>
        </Modal>
      )}
    </div>
  );
}
