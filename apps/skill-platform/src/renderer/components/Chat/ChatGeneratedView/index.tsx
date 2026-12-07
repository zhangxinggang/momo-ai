import { splitToolPage } from '@/shared/tool-page';
import { type IChatMessage } from '@momo/aichat';
import { ViewportPortal } from '@momo/markdown';

import { refreshBidReviewView } from '@renderer/services/aichat/bid-review-template';
import { subscribeFullscreenChanged } from '@renderer/services/desktop/ipc-events';
import { setWindowFullscreen } from '@renderer/services/desktop/window';
import {
  normalizeOpenuiSource,
  recoverOpenuiFormButtons,
} from '@renderer/services/custom-tool/openui-source';
import { Alert, App, Button, Tooltip } from 'antd';
import { Maximize2Icon, Minimize2Icon } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { CustomToolOpenUIPreview } from '../../Toolbox/CustomToolOpenUIPreview';

import styles from './index.module.less';

const CustomToolPagePreview = lazy(() =>
  import('../../Toolbox/CustomToolPagePreview').then((m) => ({ default: m.CustomToolPagePreview })),
);

export function ChatGeneratedView({
  message,
  onSelectFiles,
  onSubmit,
  busy,
}: {
  message: IChatMessage;
  onSelectFiles?: (files: File[]) => Promise<boolean>;
  onSubmit?: (input: { message: string; formState?: Record<string, unknown> }) => Promise<boolean>;
  busy?: boolean;
}) {
  const { message: notification } = App.useApp();
  const [fullscreen, setFullscreen] = useState(false);
  const [exportToolbar, setExportToolbar] = useState<HTMLDivElement | null>(null);
  const ownsFullscreen = useRef(false);
  const toggleFullscreen = async () => {
    const next = !ownsFullscreen.current;
    ownsFullscreen.current = next;
    setFullscreen(next);
    try {
      await setWindowFullscreen(next);
    } catch (error) {
      ownsFullscreen.current = !next;
      setFullscreen(!next);
      notification.error(error instanceof Error ? error.message : '无法切换全屏');
    }
  };
  useEffect(() => {
    const update = (active: boolean) => {
      if (!active && ownsFullscreen.current) {
        ownsFullscreen.current = false;
        setFullscreen(false);
      }
    };
    const unsubscribe = subscribeFullscreenChanged(update);
    const browserChange = () => update(Boolean(document.fullscreenElement));
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && ownsFullscreen.current) {
        void setWindowFullscreen(false)
          .then(() => update(false))
          .catch(() => {});
      }
    };
    document.addEventListener('fullscreenchange', browserChange);
    window.addEventListener('keydown', keydown);
    return () => {
      unsubscribe();
      document.removeEventListener('fullscreenchange', browserChange);
      window.removeEventListener('keydown', keydown);
      if (ownsFullscreen.current) void setWindowFullscreen(false).catch(() => {});
    };
  }, []);
  if (!message.generatedView) return null;
  const view = refreshBidReviewView(message.generatedView);
  const streaming = Boolean(message.isLoading);
  let content = view.content;
  let errorMessage = view.errorMessage;
  if (
    view.kind === 'openui' &&
    view.status === 'error' &&
    !streaming &&
    errorMessage &&
    /未解析引用|required field "\/buttons" cannot be null/.test(errorMessage)
  ) {
    const normalized = normalizeOpenuiSource(content);
    const recovered = recoverOpenuiFormButtons(normalized);
    if (recovered !== normalized) {
      content = recovered;
      errorMessage = undefined;
    }
  }
  let page;
  let pageError = '';
  if (view.kind === 'html' && view.status === 'complete') {
    try {
      page = splitToolPage(view.content);
    } catch (error) {
      pageError = error instanceof Error ? error.message : '执行配置无效';
    }
  }
  const statusText = streaming
    ? view.status === 'repairing'
      ? '正在修复并重新校验界面…'
      : '正在生成界面…'
    : view.status === 'stopped'
      ? '已停止生成，保留当前预览'
      : view.status === 'error' && content === view.content
        ? '界面生成失败'
        : '';

  return (
    <ViewportPortal active={fullscreen}>
      <section
        className={`${styles.card} ${fullscreen ? styles.fullscreen : ''}`}
        id={`generated-view-${message.id}`}
        aria-label='生成的界面'>
        <div className={styles.toolbar}>
          <span className={styles.toolbarTitle}>界面预览</span>
          <div className={styles.exportActions} ref={setExportToolbar} aria-label='报告操作' />
          <Tooltip title={fullscreen ? '退出全屏（Esc）' : '全屏展示'}>
            <Button
              type='text'
              aria-label={fullscreen ? '退出界面全屏' : '全屏展示界面'}
              aria-pressed={fullscreen}
              onClick={() => void toggleFullscreen()}
              icon={fullscreen ? <Minimize2Icon size={16} /> : <Maximize2Icon size={16} />}
            />
          </Tooltip>
        </div>
        {statusText ? (
          <div className={styles.status} role='status'>
            {statusText}
          </div>
        ) : null}
        {errorMessage ? <Alert type='error' message={errorMessage} showIcon /> : null}
        {view.kind === 'openui' ? (
          <CustomToolOpenUIPreview
            runtimeKey={`chat:${message.id}`}
            content={content}
            title='聊天界面预览'
            components={{}}
            streaming={streaming}
            presentation='chat'
            exportToolbar={exportToolbar}
            sourceRefs={view.sourceRefs}
            onSelectFiles={onSelectFiles}
            onSubmit={onSubmit}
            busy={busy}
          />
        ) : pageError ? (
          <Alert type='error' message={pageError} />
        ) : page?.actions ? (
          <Suspense fallback={<div role='status'>加载界面…</div>}>
            <CustomToolPagePreview
              toolId={`chat:${message.id}`}
              title='聊天界面预览'
              content={page.content}
              actions={page.actions}
              exportToolbar={exportToolbar}
            />
          </Suspense>
        ) : view.content ? (
          <iframe
            className={styles.frame}
            title='聊天界面预览'
            srcDoc={view.content}
            sandbox='allow-scripts allow-forms allow-modals allow-popups'
            referrerPolicy='no-referrer'
          />
        ) : null}
      </section>
    </ViewportPortal>
  );
}
