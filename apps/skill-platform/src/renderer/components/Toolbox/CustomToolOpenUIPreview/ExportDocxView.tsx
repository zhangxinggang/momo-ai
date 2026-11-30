import type { ICustomToolComponentConfig } from '@/types/modules';
import type { IChatSourceRef } from '@momo/aichat';
import { Button } from 'antd';
import { DownloadIcon } from 'lucide-react';
import { createContext, useMemo, useState, type PropsWithChildren } from 'react';
import { createPortal } from 'react-dom';
import { exportInterfaceToDocx } from './export-docx';
import { createOpenuiExportSurface, findOpenuiExport } from './export-openui';

interface ExportContext {
  getSurface: () => HTMLElement | null;
  source?: string;
  components?: Record<string, ICustomToolComponentConfig>;
  sourceRefs?: IChatSourceRef[];
  toolbar?: HTMLElement | null;
  disabled?: boolean;
}
export const ReportExportToolbar = createContext<HTMLElement | null | undefined>(undefined);

export function ExportDocxSurfaceProvider({ children, ...context }: PropsWithChildren<ExportContext>) {
  const declaration = useMemo(
    () => !context.disabled && context.source ? findOpenuiExport(context.source) : undefined,
    [context.disabled, context.source],
  );
  const props = declaration
    ? {
        ...declaration.props,
        ...(declaration.statementId && context.components?.[declaration.statementId]?.props),
      }
    : undefined;
  return (
    <ReportExportToolbar.Provider value={context.toolbar}>
      {children}
      {props && context.toolbar && createPortal(<ExportDocxAction props={props} context={context} />, context.toolbar)}
    </ReportExportToolbar.Provider>
  );
}

export function ExportDocxView() {
  return null;
}

function ExportDocxAction({ props, context }: { props: Record<string, unknown>; context: ExportContext }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileName = String(props.fileName ?? '界面内容.docx');

  const exportDocx = async () => {
    if (busy || context.disabled) return;
    setBusy(true);
    setError('');
    try {
      const surface = context.source
        ? createOpenuiExportSurface(context.source, context.components, context.sourceRefs)
        : context.getSurface();
      if (!surface) throw new Error('没有可导出的分析内容。');
      await exportInterfaceToDocx(surface, fileName);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导出失败，请重试。');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-export-ignore='true'>
      <Button
        disabled={context.disabled}
        icon={<DownloadIcon size={15} />}
        loading={busy}
        onClick={() => void exportDocx()}>
        {String(props.label ?? '导出 Word')}
      </Button>
      {error ? <span role='alert'> {error}</span> : null}
    </div>
  );
}
