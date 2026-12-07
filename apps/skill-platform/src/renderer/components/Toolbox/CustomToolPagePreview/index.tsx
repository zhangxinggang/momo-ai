import type { ToolPageActions } from '@/shared/tool-page';
import { reportSchema } from '@/shared/tool-page';
import { useChatContext } from '@momo/aichat';
import { isCurrentBidReviewTemplate } from '@renderer/services/aichat/bid-review-template';
import { useTrackAiChatGeneration } from '@renderer/hooks/useAiChatGenerationActivity';
import { isPageRequest, toolPageSource } from '@renderer/services/custom-tool/page-bridge';
import {
  isPageTaskRunning,
  pageTaskKey,
  runPageTask,
  stopPageTask,
} from '@renderer/services/custom-tool/page-runtime';
import { taskSources } from '@renderer/services/custom-tool/tool-task';
import { useSettingsStore } from '@renderer/store/settings';
import { useToolTaskStore } from '@renderer/store/tool-task';
import { ArrowLeftIcon, DownloadIcon, HistoryIcon, LoaderCircleIcon, Settings2Icon, SquareIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ViewSourcesContext } from '../CustomToolOpenUIPreview/WorkspaceComponents';
import { BidReviewReport } from './BidReviewReport';
import { ReportView } from './ReportView';
import styles from './index.module.less';
import { exportToolReport } from './report-export';

export function CustomToolPagePreview({
  toolId,
  title,
  content,
  actions = {},
  disabled = false,
  exportToolbar,
}: {
  toolId: string;
  title: string;
  content: string;
  actions?: ToolPageActions;
  disabled?: boolean;
  exportToolbar?: HTMLElement | null;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const bidReview = isCurrentBidReviewTemplate(content);
  const { currentModel, currentProjectId } = useChatContext();
  const models = useSettingsStore((state) => state.aiModels);
  const key = pageTaskKey(toolId, currentProjectId ?? undefined, actions);
  const snapshot = useToolTaskStore((state) => state.tasks[key]);
  const history = useToolTaskStore((state) => state.reportHistory[key]);
  const busy = isPageTaskRunning(key);
  useTrackAiChatGeneration('toolbox', busy);
  const token = useMemo(() => crypto.randomUUID(), [content, key]);
  const srcDoc = useMemo(() => toolPageSource(content, token), [content, token]);
  const [inputVisible, setInputVisible] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [frameHeight, setFrameHeight] = useState(600);
  const [showHistory, setShowHistory] = useState(false);
  const [selectedReport, setSelectedReport] = useState<string>();
  const parsed = reportSchema.safeParse(snapshot?.result);
  const historical = history?.find((entry) => entry.id === selectedReport);
  const report = historical?.report ?? (parsed.success ? parsed.data : undefined);
  const publicState = () => {
    const state = useToolTaskStore.getState().tasks[key];
    return {
      status: isPageTaskRunning(key) ? 'running' : state?.projection.status || 'idle',
      result: state?.result,
      error: state?.error,
      files: state?.sources?.map((source) => ({ name: source.name, size: source.size })) || [],
    };
  };
  const exportReport = async () => {
    if (exporting || busy) return;
    setExporting(true);
    setError('');
    try {
      const current = useToolTaskStore.getState().tasks[key];
      if (historical) await exportToolReport(historical.report, historical.bidReviewScope);
      else await exportToolReport(current?.result, current?.bidReviewScope);
    } catch {
      setError('报告导出失败，请重试');
      throw new Error('报告导出失败，请重试');
    } finally {
      setExporting(false);
    }
  };
  useEffect(() => {
    const receive = async (event: MessageEvent) => {
      if (!isPageRequest(event, frame.current?.contentWindow || null, token)) return;
      const { id, method, payload } = event.data;
      if (method === 'resize') {
        if (typeof payload?.height === 'number' && Number.isFinite(payload.height))
          setFrameHeight(Math.max(480, Math.min(10000, payload.height)));
        return;
      }
      const reply = (result?: unknown, error?: string) =>
        (event.source as Window).postMessage(
          { channel: 'momo-host', token, id, result, error },
          '*',
        );
      try {
        if (method === 'status') {
          reply(publicState());
          return;
        }
        if (disabled) throw new Error('请保存页面后再运行');
        if (method === 'stop') {
          stopPageTask(key);
          reply(true);
          return;
        }
        if (method === 'export') {
          await exportReport();
          reply(true);
          return;
        }
        if (
          method !== 'run' ||
          typeof payload?.action !== 'string' ||
          !Object.hasOwn(actions, payload.action)
        )
          throw new Error('此页面操作未配置');
        const model =
          models.find((model) => model.id === currentModel && model.type === 'chat') ||
          models.find((model) => model.type === 'chat' && model.isDefault) ||
          models.find((model) => model.type === 'chat');
        if (!model) {
          setError('请先在 AI 模型设置中添加可用的对话模型。');
          throw new Error('当前没有可用的对话模型');
        }
        if (payload.files !== undefined && !Array.isArray(payload.files))
          throw new Error('上传文件格式无效');
        if (
          payload.fields !== undefined &&
          (!payload.fields || typeof payload.fields !== 'object' || Array.isArray(payload.fields))
        )
          throw new Error('输入内容格式无效');
        setInputVisible(false);
        setShowHistory(false);
        setSelectedReport(undefined);
        setError('');
        reply(
          await runPageTask({
            key,
            action: actions[payload.action],
            modelId: model.id,
            projectId: currentProjectId ?? undefined,
            fields: payload.fields,
            files: payload.files,
            bidReview,
          }),
        );
      } catch (error) {
        reply(undefined, error instanceof Error ? error.message : '处理失败，请重试');
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [key, token, actions, models, currentModel, currentProjectId, disabled, exporting, busy, historical, bidReview]);
  useEffect(() => {
    frame.current?.contentWindow?.postMessage(
      { channel: 'momo-host', token, state: publicState() },
      '*',
    );
  }, [snapshot, busy, token]);
  const exportButton = (
    <button
      type='button'
      className={styles.primary}
      disabled={exporting}
      onClick={() => void exportReport().catch(() => {})}>
      <DownloadIcon size={16} />
      {exporting ? '正在导出…' : bidReview ? '导出 Word 报告' : '导出 Word'}
    </button>
  );
  const viewReport = report && !busy && !inputVisible;
  const failure = error || snapshot?.error;
  const originals = historical?.sources ?? (snapshot ? taskSources(snapshot) : []);
  const reportActions = viewReport && (
    <>
      <button
        type='button'
        className={styles.secondary}
        onClick={() => {
          setInputVisible(true);
          setSelectedReport(undefined);
        }}>
        <ArrowLeftIcon size={16} />
        {bidReview ? '返回审查' : '返回文件'}
      </button>
      {exportToolbar === undefined && exportButton}
    </>
  );
  const historyButton = Boolean(history?.length) && (
    <button
      type='button'
      className={styles.secondary}
      aria-expanded={showHistory}
      onClick={() => setShowHistory((value) => !value)}>
      <HistoryIcon size={16} /> 历史报告
    </button>
  );
  return (
    <div className={styles.page}>
      {exportToolbar && createPortal(
        <>{historyButton}{viewReport && exportButton}</>,
        exportToolbar,
      )}
      {!exportToolbar && historyButton && (
        <div className={styles.pageNavigation}>{historyButton}</div>
      )}
      {showHistory && history?.length && (
        <section className={styles.history} aria-label='历史报告'>
          {history.map((entry) => (
            <button
              type='button'
              key={entry.id}
              className={styles.secondary}
              disabled={busy}
              onClick={() => {
                setSelectedReport(entry.id);
                setInputVisible(false);
                setShowHistory(false);
              }}>
              <span>{entry.report.title}</span>
              <time dateTime={new Date(entry.createdAt).toISOString()}>
                {new Date(entry.createdAt).toLocaleDateString('zh-CN')}
              </time>
            </button>
          ))}
        </section>
      )}
      {failure && (
        <div className={styles.error}>
          <div role='alert'>
            <strong>{snapshot?.projection.status === 'cancelled' ? '处理已停止' : '操作未完成'}</strong>
            <p>{failure}</p>
          </div>
          {/模型|model|401|403|429|API|超时|连接|网络/i.test(failure) && (
            <button
              type='button'
              className={styles.secondary}
              onClick={() =>
                window.dispatchEvent(new CustomEvent('app:open-settings', { detail: { section: 'ai' } }))
              }>
              <Settings2Icon size={15} />
              模型设置
            </button>
          )}
        </div>
      )}
      <iframe
        ref={frame}
        title={title}
        srcDoc={srcDoc}
        sandbox='allow-scripts allow-forms allow-downloads'
        referrerPolicy='no-referrer'
        className={styles.frame}
        style={{ height: frameHeight }}
        hidden={busy || Boolean(report && !inputVisible)}
      />
      {busy && (
        <section className={styles.progress} aria-label='正在处理文件'>
          {bidReview && (
            <ol className={styles.bidSteps} aria-label='审查步骤'>
              <li>1 上传文件</li>
              <li aria-current={snapshot?.bidReviewScope ? undefined : 'step'}>2 提取审查项</li>
              <li aria-current={snapshot?.bidReviewScope ? 'step' : undefined}>3 执行审查</li>
              <li>4 审查结果</li>
            </ol>
          )}
          <header className={styles.progressHeader}>
            <div>
              <h2>{snapshot?.actionTitle || '正在处理文件'}</h2>
              <div role='status'>
                <LoaderCircleIcon size={16} className={styles.spinner} />
                {snapshot?.projection.events.some((event) => event.type.startsWith('tool.'))
                  ? '正在读取文件并核对原文…'
                  : '正在准备任务…'}
              </div>
            </div>
            <button type='button' className={styles.secondary} onClick={() => stopPageTask(key)}>
              <SquareIcon size={14} />
              停止处理
            </button>
          </header>
          <ul>
            {snapshot?.sources?.map((source) => (
              <li key={source.sourceId}>{source.name}</li>
            ))}
          </ul>
        </section>
      )}
      {viewReport && (
        <ViewSourcesContext.Provider value={originals}>
          {bidReview ? (
            <BidReviewReport
              key={historical?.id ?? snapshot?.sessionId}
              report={report}
              actions={reportActions}
              sources={originals}
              scope={historical ? historical.bidReviewScope : snapshot?.bidReviewScope}
            />
          ) : <ReportView report={report} actions={reportActions} />}
        </ViewSourcesContext.Provider>
      )}
    </div>
  );
}
