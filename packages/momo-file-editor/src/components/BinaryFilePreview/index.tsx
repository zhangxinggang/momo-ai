import { FileViewer, type FileViewerHandle } from '@file-viewer/react';
import { Button } from 'antd';
import { ExternalLinkIcon, Loader2Icon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { cloneArrayBuffer } from '../../utils/file-content';
import {
  buildFileViewerPreviewOptions,
  isFileViewerSupportedFile,
} from '../../utils/file-viewer-config';
import { getBaseName } from '../../utils/path';

interface IProps {
  relativePath: string;
  buffer: ArrayBuffer | null;
  isLoading: boolean;
  /** 二进制预览 Worker/WASM 等静态资源根 URL，由宿主注入 */
  filePreviewBaseUrl?: string;
  /** 当前环境无法预览时，由宿主提供「使用默认应用打开」等能力 */
  onUnSupport?: (relativePath: string) => void;
}

/**
 * The React adapter loads a default .bin source when mounted without a file.
 * Submit the real file once through the controller and cover that initial state
 * until the requested render finishes.
 */
function SingleLoadFileViewer({
  file,
  fileName,
  options,
}: {
  file: File;
  fileName: string;
  options: ReturnType<typeof buildFileViewerPreviewOptions>;
}) {
  const viewer = useRef<FileViewerHandle>(null);
  const [result, setResult] = useState<{ file: File; options: typeof options; failed: boolean }>();
  useEffect(() => {
    let active = true;
    const finish = (failed: boolean) => {
      if (active) setResult({ file, options, failed });
    };
    // Let the adapter finish mounting before loading the document. This also
    // skips the first load during a StrictMode effect replay.
    void Promise.resolve().then(async () => {
      if (!active) return;
      try {
        await viewer.current?.load({ file, name: fileName, options });
        finish(false);
      } catch {
        finish(true);
      }
    });
    return () => {
      active = false;
    };
  }, [file, fileName, options]);

  const current = result?.file === file && result.options === options ? result : undefined;
  return (
    <>
      <FileViewer
        ref={viewer}
        options={options}
        style={{ visibility: current && !current.failed ? 'visible' : 'hidden' }}
      />
      {!current ? (
        <PreviewLoading overlay />
      ) : current.failed ? (
        <div
          className='momo-file-editor__binary-preview-loading momo-file-editor__binary-preview-overlay'
          role='alert'>
          文件预览失败
        </div>
      ) : null}
    </>
  );
}

function PreviewLoading({ overlay = false }: { overlay?: boolean }) {
  return (
    <div
      className={`momo-file-editor__binary-preview-loading${overlay ? ' momo-file-editor__binary-preview-overlay' : ''}`}
      role='status'>
      <Loader2Icon style={{ width: '1rem', height: '1rem' }} />
      正在加载预览…
    </div>
  );
}

/** 二进制文件预览（基于 @file-viewer/react + preset-all 全格式 renderer） */
export function BinaryFilePreview(props: IProps) {
  const { relativePath, buffer, isLoading, filePreviewBaseUrl, onUnSupport } = props;
  const fileName = getBaseName(relativePath);
  const isSupported = useMemo(() => isFileViewerSupportedFile(fileName), [fileName]);
  const viewerOptions = useMemo(
    () => buildFileViewerPreviewOptions(filePreviewBaseUrl),
    [filePreviewBaseUrl],
  );

  // FileViewer 内部更新可能重复读取；使用 File 保证每次读取都得到独立 ArrayBuffer。
  const previewFile = useMemo(() => {
    if (!buffer) {
      return undefined;
    }
    const clonedBuffer = cloneArrayBuffer(buffer);
    return new File([clonedBuffer], fileName, { type: 'application/octet-stream' });
  }, [buffer, fileName, relativePath]);

  const unsupportedPreview = (
    <div className='momo-file-editor__binary-preview'>
      <div className='momo-file-editor__binary-preview-empty'>
        <span>{'当前环境不支持预览此文件'}</span>
        {onUnSupport ? (
          <Button
            icon={<ExternalLinkIcon style={{ width: '0.875rem', height: '0.875rem' }} />}
            onClick={() => onUnSupport(relativePath)}
            type='default'>
            {'使用默认应用打开'}
          </Button>
        ) : null}
      </div>
    </div>
  );

  if (isLoading) {
    return (
      <div className='momo-file-editor__binary-preview'>
        <PreviewLoading />
      </div>
    );
  }

  if (!isSupported || !previewFile) {
    return unsupportedPreview;
  }

  return (
    <div className='momo-file-editor__binary-preview'>
      <div className='momo-file-editor__binary-preview-viewer'>
        <SingleLoadFileViewer
          key={relativePath}
          file={previewFile}
          fileName={fileName}
          options={viewerOptions}
        />
      </div>
    </div>
  );
}
