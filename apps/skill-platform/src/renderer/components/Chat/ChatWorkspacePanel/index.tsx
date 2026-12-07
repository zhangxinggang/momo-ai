import { splitToolPage } from '@/shared/tool-page';
import type { IChatMessage, IChatSourceRef } from '@momo/aichat';
import { BinaryFilePreview, downloadFileBuffer } from '@momo/file-editor';
import { Alert, Button, Input, Select } from 'antd';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BookOpenIcon,
  ClipboardCheckIcon,
  DownloadIcon,
  FileCode2Icon,
  FileTextIcon,
  FolderOpenIcon,
  Globe2Icon,
  HistoryIcon,
  HouseIcon,
  MessagesSquareIcon,
  PackageIcon,
  PlusIcon,
  RotateCwIcon,
  SearchCodeIcon,
  XIcon,
} from 'lucide-react';
import { createElement, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';

import { SkillFileEditor } from '@renderer/components/Skill/SkillFileEditor';
import { harnessSourceStore } from '@renderer/services/agent-runtime/client';
import { createBidReviewView } from '@renderer/services/aichat/bid-review-template';
import {
  finishBrowserBinding,
  type WorkspacePanelRequest,
} from '@renderer/services/chat/workspace-panel';
import { fetchFilePreviewBaseUrl } from '@renderer/services/system';
import { useToolTaskStore } from '@renderer/store/tool-task';
import { ReviewPanel } from '../ChatFileChanges/ReviewPanel';

import styles from './index.module.less';
import { TurnOverview, TurnSkills, TurnTools } from './TurnWorkspace';
import { selectWorkspaceTurn, workspaceFailureReason } from './turn-workspace';

const CustomToolPagePreview = lazy(() =>
  import('../../Toolbox/CustomToolPagePreview').then((module) => ({
    default: module.CustomToolPagePreview,
  })),
);
const bidReviewPage = splitToolPage(createBidReviewView().content);

export type EWorkspacePanelTab = 'overview' | 'review' | 'browser' | 'files' | 'skills' | 'tools' | 'bid-review';

export interface IWorkspacePanelTab {
  id: Exclude<EWorkspacePanelTab, 'overview'>;
  label: string;
}

const PANEL_ITEMS = [
  { id: 'overview', label: '本轮', icon: MessagesSquareIcon },
  { id: 'review', label: '审阅', icon: FileCode2Icon },
  { id: 'browser', label: '浏览器', icon: Globe2Icon },
  { id: 'files', label: '文件管理器', icon: FolderOpenIcon },
  { id: 'skills', label: '技能', icon: BookOpenIcon },
  { id: 'tools', label: '工具', icon: PackageIcon },
  { id: 'bid-review', label: '标书审查', icon: ClipboardCheckIcon },
] as const;

interface IBrowserTab {
  id: string;
  title: string;
  address: string;
  frameAddress: string;
  history: string[];
  historyIndex: number;
  frameKey: number;
}

const BROWSER_HOME = 'https://www.baidu.com';
const BROWSER_ADDRESS_HISTORY = 'chat-browser.address-history';
const MAX_RECENT_ADDRESSES = 50;

function browserHistoryAddress(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function loadBrowserAddressHistory(): string[] {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(BROWSER_ADDRESS_HISTORY) || '[]');
    if (!Array.isArray(entries)) return [];
    return [...new Set(entries.flatMap((entry) => browserHistoryAddress(entry) ?? []))].slice(
      0, MAX_RECENT_ADDRESSES,
    );
  } catch {
    return [];
  }
}

function normalizeBrowserAddress(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return BROWSER_HOME;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[\w-]+(?:\.[\w-]+)+(?:[/:?#].*)?$/i.test(trimmed)) return `https://${trimmed}`;
  return `https://www.baidu.com/s?wd=${encodeURIComponent(trimmed)}`;
}

function createBrowserTab(): IBrowserTab {
  const id = `browser-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  return {
    id,
    title: '新标签页',
    address: BROWSER_HOME,
    frameAddress: BROWSER_HOME,
    history: [BROWSER_HOME],
    historyIndex: 0,
    frameKey: 0,
  };
}

function browserTitle(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || '新标签页';
  } catch {
    return '新标签页';
  }
}

function sameAddress(a: string, b: string) {
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return a === b;
  }
}

function BrowserGuest({
  tab,
  active,
  binding,
  update,
  fail,
}: {
  tab: IBrowserTab;
  active: boolean;
  binding?: { key: string; url: string };
  update: (url: string, title: string) => void;
  fail: (error: string) => void;
}) {
  const ref = useRef<Electron.WebviewTag | null>(null);
  const callbacks = useRef({ update, fail });
  callbacks.current = { update, fail };
  const [login, setLogin] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const guest = ref.current!;
    const navigate = () => {
      const url = guest.getURL();
      if (/^https?:\/\//i.test(url))
        callbacks.current.update(url, guest.getTitle() || browserTitle(url));
    };
    const loaded = () => {
      navigate();
      setReady(true);
    };
    const failed = (event: Electron.DidFailLoadEvent) => {
      if (event.errorCode !== -3 && event.isMainFrame)
        callbacks.current.fail(event.errorDescription);
    };
    guest.addEventListener('did-navigate', navigate);
    guest.addEventListener('did-navigate-in-page', navigate);
    guest.addEventListener('dom-ready', loaded);
    guest.addEventListener('did-fail-load', failed);
    return () => {
      guest.removeEventListener('did-navigate', navigate);
      guest.removeEventListener('did-navigate-in-page', navigate);
      guest.removeEventListener('dom-ready', loaded);
      guest.removeEventListener('did-fail-load', failed);
    };
  }, []);
  function finish() {
    if (!binding || !ref.current) return;
    const url = ref.current.getURL();
    if (!/^https?:\/\//i.test(url)) return;
    finishBrowserBinding(binding.key, { guestId: ref.current.getWebContentsId(), url });
    setLogin(false);
  }
  useEffect(() => {
    let disposed = false;
    if (ready && binding) {
      const guest = ref.current!;
      void guest
        .executeJavaScript("Boolean(document.querySelector('input[type=password]'))")
        .then((password) => {
          if (disposed) return;
          if (password || !sameAddress(guest.getURL(), binding.url)) setLogin(true);
          else finish();
        })
        .catch(() => {
          if (!disposed) setLogin(true);
        });
    }
    return () => {
      disposed = true;
    };
  }, [binding?.key, ready]);
  return (
    <div
      aria-hidden={!active}
      style={{
        display: 'flex',
        position: active ? 'relative' : 'absolute',
        inset: 0,
        opacity: active ? 1 : 0,
        pointerEvents: active ? 'auto' : 'none',
        zIndex: active ? 1 : 0,
        flex: 1,
        minHeight: 0,
        flexDirection: 'column',
      }}>
      {login && binding && <Button onClick={finish}>完成登录后，使用当前页面继续</Button>}
      {createElement('webview', {
        className: styles['browser-frame'],
        ref,
        src: tab.frameAddress,
        partition: 'persist:momo-chat-browser',
        title: tab.title,
      })}
    </div>
  );
}

function BrowserPanel({ request }: { request?: WorkspacePanelRequest | null }) {
  const [tabs, setTabs] = useState<IBrowserTab[]>(() => [createBrowserTab()]);
  const [activeId, setActiveId] = useState(() => tabs[0].id);
  const activeTab = tabs.find((tab) => tab.id === activeId) ?? tabs[0];
  const [browserError, setBrowserError] = useState('');
  const [binding, setBinding] = useState<{ tabId: string; key: string; url: string }>();
  const handled = useRef<number | undefined>(undefined);
  const historyMenu = useRef<HTMLDetailsElement>(null);
  const [recentAddresses, setRecentAddresses] = useState(loadBrowserAddressHistory);
  useEffect(() => {
    try {
      localStorage.setItem(BROWSER_ADDRESS_HISTORY, JSON.stringify(recentAddresses));
    } catch {
      // Private or restricted storage can still use the current window's history.
    }
  }, [recentAddresses]);
  const rememberAddress = (address: string) => {
    const url = browserHistoryAddress(address);
    if (!url) return;
    setRecentAddresses((history) =>
      history[0] === url
        ? history
        : [url, ...history.filter((item) => item !== url)].slice(0, MAX_RECENT_ADDRESSES),
    );
  };
  useEffect(() => {
    if (request?.tab !== 'browser' || handled.current === request.id) return;
    handled.current = request.id;
    rememberAddress(request.url);
    let tab = tabs.find((item) => sameAddress(item.address, request.url));
    if (!tab) {
      tab = {
        ...createBrowserTab(),
        address: request.url,
        frameAddress: request.url,
        title: browserTitle(request.url),
        history: [request.url],
      };
      const newTab = tab;
      setTabs((current) => [...current, newTab]);
    }
    setActiveId(tab.id);
    if (request.bindingKey)
      setBinding({ tabId: tab.id, key: request.bindingKey, url: request.url });
  }, [request?.id]);
  useEffect(
    () => () => {
      if (binding) finishBrowserBinding(binding.key);
    },
    [binding],
  );
  const updateActive = (updater: (tab: IBrowserTab) => IBrowserTab) => {
    setTabs((current) => current.map((tab) => (tab.id === activeId ? updater(tab) : tab)));
  };

  const navigate = (rawAddress: string, remember = false) => {
    const url = normalizeBrowserAddress(rawAddress);
    if (remember && rawAddress.trim()) rememberAddress(url);
    if (historyMenu.current) historyMenu.current.open = false;
    const existing = tabs.find((tab) => sameAddress(tab.address, url));
    if (existing) {
      setActiveId(existing.id);
      return;
    }
    setBrowserError('');
    updateActive((tab) => ({
      ...tab,
      address: url,
      frameAddress: url,
      title: browserTitle(url),
      history: [...tab.history.slice(0, tab.historyIndex + 1), url],
      historyIndex: tab.historyIndex + 1,
      frameKey: tab.frameKey + 1,
    }));
  };

  const moveHistory = (offset: number) => {
    updateActive((tab) => {
      const nextIndex = Math.max(0, Math.min(tab.history.length - 1, tab.historyIndex + offset));
      const address = tab.history[nextIndex];
      return {
        ...tab,
        address,
        frameAddress: address,
        title: browserTitle(address),
        historyIndex: nextIndex,
        frameKey: tab.frameKey + 1,
      };
    });
  };

  const addTab = () => {
    const tab = createBrowserTab();
    setTabs((current) => [...current, tab]);
    setActiveId(tab.id);
  };
  const selectTab = setActiveId;
  const closeTab = (id: string) => {
    if (binding?.tabId === id) setBinding(undefined);
    setTabs((current) => {
      if (current.length === 1) {
        const replacement = createBrowserTab();
        setActiveId(replacement.id);
        return [replacement];
      }
      const index = current.findIndex((tab) => tab.id === id);
      const next = current.filter((tab) => tab.id !== id);
      if (id === activeId) {
        const nextId = next[Math.max(0, index - 1)]?.id ?? next[0].id;
        setActiveId(nextId);
        return next;
      }
      return next;
    });
  };

  return (
    <div className={styles['browser']}>
      <div className={styles['browser-tabs']}>
        <div className={styles['browser-tab-list']}>
          {tabs.map((tab) => (
            <button
              className={`${styles['browser-tab']} ${tab.id === activeId ? styles['browser-tab--active'] : ''}`}
              key={tab.id}
              onClick={() => selectTab(tab.id)}
              title={tab.address}
              type='button'>
              <Globe2Icon aria-hidden size={13} />
              <span>{tab.title}</span>
              <XIcon
                aria-label='关闭浏览器标签页'
                className={styles['browser-tab-close']}
                role='button'
                size={13}
                onClick={(event) => {
                  event.stopPropagation();
                  closeTab(tab.id);
                }}
              />
            </button>
          ))}
        </div>
        <button className={styles['browser-add']} onClick={addTab} title='新建标签页' type='button'>
          <PlusIcon aria-hidden size={15} />
        </button>
      </div>

      <div className={styles['browser-toolbar']}>
        <Button
          aria-label='后退'
          disabled={activeTab.historyIndex <= 0}
          icon={<ArrowLeftIcon size={15} />}
          onClick={() => moveHistory(-1)}
          size='small'
          type='text'
        />
        <Button
          aria-label='前进'
          disabled={activeTab.historyIndex >= activeTab.history.length - 1}
          icon={<ArrowRightIcon size={15} />}
          onClick={() => moveHistory(1)}
          size='small'
          type='text'
        />
        <Button
          aria-label='刷新'
          icon={<RotateCwIcon size={15} />}
          onClick={() =>
            updateActive((tab) => ({
              ...tab,
              frameAddress: tab.address,
              frameKey: tab.frameKey + 1,
            }))
          }
          size='small'
          type='text'
        />
        <Button
          aria-label='主页'
          icon={<HouseIcon size={15} />}
          onClick={() => navigate(BROWSER_HOME)}
          size='small'
          type='text'
        />
        <Input
          aria-label='网址或搜索内容'
          className={styles['browser-address']}
          key={`${activeTab.id}-${activeTab.frameKey}-${activeTab.address}`}
          defaultValue={activeTab.address}
          onPressEnter={(event) => navigate(event.currentTarget.value, true)}
          placeholder='输入网址或搜索内容'
          prefix={<SearchCodeIcon aria-hidden size={14} />}
          size='small'
        />
        <details
          ref={historyMenu}
          className={styles['browser-recent']}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary')?.focus();
          }}>
          <summary aria-label='地址栏历史' title='地址栏历史'>
            <HistoryIcon aria-hidden size={15} />
          </summary>
          <div className={styles['browser-recent-list']} aria-label='最近访问地址'>
            {recentAddresses.length ? (
              recentAddresses.map((url) => (
                <button key={url} type='button' title={url} onClick={() => navigate(url, true)}>
                  <strong>{browserTitle(url)}</strong>
                  <span>{url}</span>
                </button>
              ))
            ) : (
              <p>还没有地址记录</p>
            )}
          </div>
        </details>
      </div>

      {browserError ? (
        <div className={styles['browser-error']} role='alert'>
          页面加载失败：{browserError}，可刷新重试。
        </div>
      ) : null}
      <div style={{ display: 'flex', position: 'relative', minHeight: 0, flex: 1 }}>
        {tabs.map((tab) => (
          <BrowserGuest
            key={tab.id + '-' + tab.frameKey}
            tab={tab}
            active={activeId === tab.id}
            binding={binding?.tabId === tab.id ? binding : undefined}
            fail={(error) => {
              if (activeId === tab.id) setBrowserError(error);
              if (binding?.tabId === tab.id) setBinding(undefined);
            }}
            update={(address, title) =>
              setTabs((current) =>
                current.map((item) =>
                  item.id !== tab.id || item.address === address
                    ? item
                    : {
                        ...item,
                        address,
                        title,
                        history: [...item.history.slice(0, item.historyIndex + 1), address],
                        historyIndex: item.historyIndex + 1,
                      },
                ),
              )
            }
          />
        ))}
      </div>
    </div>
  );
}

function FileManagerPanel({
  roots,
  request,
}: {
  roots: string[];
  request?: WorkspacePanelRequest | null;
}) {
  const [activeRoot, setActiveRoot] = useState(roots[0] ?? '');
  const requestedSource =
    request?.tab === 'files' && 'sourceRef' in request ? request.sourceRef : undefined;
  const [dismissedRequestId, setDismissedRequestId] = useState<number>();

  useEffect(() => {
    if (request?.tab === 'files' && 'root' in request && roots.includes(request.root))
      setActiveRoot(request.root);
  }, [request?.id, roots]);

  useEffect(() => {
    if (!roots.includes(activeRoot)) {
      setActiveRoot(roots[0] ?? '');
    }
  }, [activeRoot, roots]);

  if (requestedSource && request && request.id !== dismissedRequestId) {
    return (
      <SourceFilePreview
        sourceRef={requestedSource}
        onBack={() => setDismissedRequestId(request.id)}
      />
    );
  }

  if (!activeRoot) {
    return (
      <div className={styles['panel-empty']}>
        <FolderOpenIcon aria-hidden size={32} />
        <strong>尚未选择工作区</strong>
        <span>请先在左侧对话项目中添加文件夹。</span>
      </div>
    );
  }

  return (
    <div className={styles['file-manager']}>
      {roots.length > 1 ? (
        <div className={styles['file-manager-root']}>
          <Select
            aria-label='选择工作区目录'
            options={roots.map((root) => ({ label: root, value: root }))}
            value={activeRoot}
            onChange={setActiveRoot}
          />
        </div>
      ) : null}
      <div className={styles['file-manager-editor']}>
        <SkillFileEditor
          isOpen
          key={activeRoot}
          localPath={activeRoot}
          requestedPath={
            request?.tab === 'files' && 'relativePath' in request && request.root === activeRoot
              ? { path: request.relativePath, requestId: request.id }
              : undefined
          }
          mode='inline'
          skillId='chat-workspace'
        />
      </div>
    </div>
  );
}

function formatSourceSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function SourceFilePreview({
  sourceRef,
  onBack,
}: {
  sourceRef: IChatSourceRef;
  onBack: () => void;
}) {
  const key = `${sourceRef.sourceId}:${sourceRef.revision}`;
  const [loaded, setLoaded] = useState<{ key: string; buffer: ArrayBuffer; baseUrl: string }>();
  const [failure, setFailure] = useState<{ key: string; message: string }>();

  useEffect(() => {
    let active = true;
    void Promise.all([harnessSourceStore.load([sourceRef]), fetchFilePreviewBaseUrl()])
      .then(([sources, baseUrl]) => {
        const source = sources[0];
        if (!source || source.originalAvailable === false) throw new Error('原文件不可用');
        const bytes =
          source.encoding === 'base64'
            ? Uint8Array.from(atob(source.content), (character) => character.charCodeAt(0))
            : new TextEncoder().encode(source.content);
        if (!active) return;
        setFailure(undefined);
        setLoaded({ key, buffer: bytes.buffer as ArrayBuffer, baseUrl: baseUrl || '' });
      })
      .catch((error) => {
        if (active)
          setFailure({ key, message: error instanceof Error ? error.message : String(error) });
      });
    return () => {
      active = false;
    };
  }, [key, sourceRef]);

  return (
    <section className={styles['artifact-preview']} aria-label={`文件预览：${sourceRef.name}`}>
      <div className={styles['artifact-preview-header']}>
        <Button
          aria-label='返回工作区文件'
          icon={<ArrowLeftIcon size={15} />}
          onClick={onBack}
          size='small'
          type='text'>
          文件列表
        </Button>
        <div className={styles['artifact-preview-title']}>
          <FileTextIcon aria-hidden size={17} />
          <strong title={sourceRef.name}>{sourceRef.name}</strong>
          <span>
            {sourceRef.mimeType} · {formatSourceSize(sourceRef.size)}
          </span>
        </div>
        <Button
          type='text'
          size='small'
          aria-label='下载文件'
          title='下载文件'
          disabled={loaded?.key !== key}
          icon={<DownloadIcon size={15} />}
          onClick={() =>
            loaded?.key === key &&
            downloadFileBuffer(loaded.buffer, sourceRef.name, sourceRef.mimeType)
          }
        />
      </div>
      {failure?.key === key ? (
        <div className={styles['artifact-preview-error']}>
          <Alert type='error' message='文件预览失败' description={failure.message} showIcon />
        </div>
      ) : (
        <div className={styles['artifact-preview-viewer']}>
          <BinaryFilePreview
            relativePath={sourceRef.name}
            buffer={loaded?.key === key ? loaded.buffer : null}
            isLoading={loaded?.key !== key}
            filePreviewBaseUrl={loaded?.key === key ? loaded.baseUrl : undefined}
          />
        </div>
      )}
    </section>
  );
}

interface IProps {
  activeTab: EWorkspacePanelTab;
  messages: IChatMessage[];
  request?: WorkspacePanelRequest | null;
  roots: string[];
  tabs: IWorkspacePanelTab[];
  onActiveTabChange: (tab: EWorkspacePanelTab) => void;
  onOpenTab: (tab: IWorkspacePanelTab['id']) => void;
  selectedReplyId?: string;
  projectId?: string;
  onRetry?: (userMessageId: string, modelId?: string) => Promise<void>;
  onDownloadLog?: () => void;
  toolbarActions?: ReactNode;
}

export function ChatWorkspacePanel({
  activeTab,
  messages,
  request,
  roots,
  tabs,
  onActiveTabChange,
  onOpenTab,
  selectedReplyId,
  projectId,
  onRetry,
  onDownloadLog,
  toolbarActions,
}: IProps) {
  const turn = selectWorkspaceTurn(messages, selectedReplyId);
  const task = useToolTaskStore((state) => {
    if (!turn.reply?.generatedView) return undefined;
    const id = turn.reply.id;
    const prefix = turn.reply.generatedView.kind === 'openui'
      ? `chat:${id}:`
      : `page:${projectId || 'uncategorized'}:chat:${id}:`;
    return Object.entries(state.tasks).reverse().find(([key]) => key.startsWith(prefix))?.[1];
  });
  const activityTurn = task && turn.reply
    ? {
        ...turn,
        reply: {
          ...turn.reply,
          isLoading: turn.reply.isLoading || task.projection.status === 'running',
          runtimeEvents: [...(turn.reply.runtimeEvents ?? []), ...task.projection.events],
        },
      }
    : turn;
  const visited = (tab: IWorkspacePanelTab['id']) => tabs.some((item) => item.id === tab);
  const open = (tab: EWorkspacePanelTab) =>
    tab === 'overview' ? onActiveTabChange(tab) : onOpenTab(tab);
  const reviewRunId =
    request?.tab === 'review' && messages.some((reply) => reply.runId === request.runId)
      ? request.runId
      : turn.reply?.runId;
  const busy = messages.some((item) => item.isLoading);
  return (
    <div className={styles['workspace-panel']}>
      <div className={styles['workspace-tabs']}>
        <nav className={styles['workspace-tab-list']} aria-label='对话工作台'>
          {PANEL_ITEMS.filter((item) => item.id !== 'bid-review' || visited('bid-review')).map(
            ({ id, label, icon: Icon }) => (
              <button
                className={`${styles['workspace-tab']} ${activeTab === id ? styles['workspace-tab--active'] : ''}`}
                key={id}
                aria-current={activeTab === id ? 'page' : undefined}
                onClick={() => open(id)}
                type='button'>
                <Icon aria-hidden size={14} />
                <span>{label}</span>
              </button>
            ),
          )}
        </nav>
        {toolbarActions ? (
          <div className={styles['workspace-tab-actions']}>{toolbarActions}</div>
        ) : null}
      </div>

      <div className={styles['workspace-panel-content']}>
        {activeTab === 'overview' &&
          selectedReplyId &&
          turn.reply &&
          turn.reply.id !==
            messages
              .slice()
              .reverse()
              .find((m) => m.role === 'assistant')?.id && (
            <button
              className={styles.turnSecondary}
              type='button'
              onClick={() => onActiveTabChange('overview')}>
              返回最新一轮
            </button>
          )}
        {activeTab === 'overview' && (
          <TurnOverview
            key={turn.user?.id}
            {...activityTurn}
            roots={roots}
            onRetry={onRetry}
            onOpen={open}
            onDownloadLog={onDownloadLog}
            viewTaskError={task?.error && workspaceFailureReason(task.projection.events, task.error)}
          />
        )}
        {visited('review') ? (
          <div className={styles['panel-pane']} hidden={activeTab !== 'review'}>
            <ReviewPanel
              runId={reviewRunId}
              selectedPath={request?.tab === 'review' ? request.path : undefined}
              busy={busy}
            />
          </div>
        ) : null}
        {visited('browser') ? (
          <div className={styles['panel-pane']} hidden={activeTab !== 'browser'}>
            <BrowserPanel request={request} />
          </div>
        ) : null}
        {visited('files') ? (
          <div className={styles['panel-pane']} hidden={activeTab !== 'files'}>
            <FileManagerPanel roots={roots} request={request} />
          </div>
        ) : null}
        {visited('skills') && (
          <div className={styles['panel-pane']} hidden={activeTab !== 'skills'}>
            <TurnSkills {...activityTurn} roots={roots} />
          </div>
        )}
        {visited('tools') && (
          <div className={styles['panel-pane']} hidden={activeTab !== 'tools'}>
            <TurnTools {...activityTurn} onBidReview={() => onOpenTab('bid-review')} />
          </div>
        )}
        {visited('bid-review') && (
          <div className={styles['panel-pane']} hidden={activeTab !== 'bid-review'}>
            <Suspense fallback={<p role='status'>正在载入标书审查…</p>}>
              <CustomToolPagePreview toolId='workspace:bid-review' title='标书审查' {...bidReviewPage} />
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
}
