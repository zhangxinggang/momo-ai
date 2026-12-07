import type { ToolReport } from '@/shared/tool-page';
import type { IChatSourceRef } from '@momo/aichat';
import type { BidReviewScope } from '@renderer/services/custom-tool/tool-task';
import { useId, useState, type ReactNode } from 'react';
import { FilePreviewView } from '../CustomToolOpenUIPreview/WorkspaceComponents';
import styles from './index.module.less';

const filters = [
  { id: 'issues', label: '问题项' },
  { id: 'all', label: '全部' },
  { id: 'fail', label: '不符合' },
  { id: 'missing', label: '缺失' },
  { id: 'pass', label: '符合' },
  { id: 'unknown', label: '无法核验' },
  { id: 'excluded', label: '非本次范围' },
] as const;

type Filter = (typeof filters)[number]['id'];
type Status = Exclude<Filter, 'issues' | 'all'>;
type EvidenceSide = 'tender' | 'bid';

const statuses: Record<Status, string> = Object.fromEntries(
  filters.filter((item) => item.id !== 'issues' && item.id !== 'all').map(({ id, label }) => [id, label]),
) as Record<Status, string>;

function classify(status: string): Status {
  switch (status.trim()) {
    case '符合': return 'pass';
    case '不符合':
    case '存在风险': return 'fail';
    case '缺失':
    case '未找到响应': return 'missing';
    default: return 'unknown';
  }
}

function sourcesOf(source: string) {
  const dual = /^(?:招标依据|招标原文)[：:]\s*([\s\S]*?)(?:\r?\n)+\s*(?:投标证据|投标原文|投标响应)[：:]\s*([\s\S]*)$/.exec(source.trim());
  return dual ? { tender: dual[1], bid: dual[2], combined: '' } : { tender: '', bid: '', combined: source };
}

export function BidReviewReport({
  report, actions, sources, scope,
}: {
  report: ToolReport;
  actions?: ReactNode;
  sources: IChatSourceRef[];
  scope?: BidReviewScope;
}) {
  const rows = (report.sections.find((section) => section.id === 'matrix')?.groups ?? [])
    .flatMap((group) => group.blocks.flatMap((block) => block.type === 'table' ? block.rows : []))
    .map(({ cells, source }, index) => ({
      id: index,
      requirement: cells[0],
      status: classify(cells[1] || ''),
      response: cells[2] || '',
      advice: cells[3] || '',
      ...sourcesOf(source),
    }));
  const excluded = (scope?.excluded ?? []).map(({ requirement, source }, index) => ({
    id: rows.length + index, requirement, status: 'excluded' as const,
    response: '', advice: '', tender: source, bid: '', combined: '',
  }));
  const allRows = [...rows, ...excluded];
  const byFilter = (filter: Filter) => allRows.filter(({ status }) =>
    filter === 'all' || (filter === 'issues' ? status !== 'pass' && status !== 'excluded' : status === filter));
  const issues = byFilter('issues');
  const [filter, setFilter] = useState<Filter>(issues.length ? 'issues' : 'all');
  const [selected, setSelected] = useState<number>();
  const [side, setSide] = useState<EvidenceSide>('bid');
  const [sourceId, setSourceId] = useState('');
  const [showFile, setShowFile] = useState(false);
  const evidenceId = useId();
  const filtered = byFilter(filter);
  const current = filtered.find(({ id }) => id === selected) || filtered[0];
  const sourceFiles = sources.filter(({ sourceId }) => !sourceId.startsWith('artifact:'));
  const originals = scope
    ? side === 'tender' ? sourceFiles.slice(0, scope.tenderCount) : sourceFiles.slice(scope.tenderCount)
    : sourceFiles;
  const changeSide = (next: EvidenceSide) => {
    setSide(next);
    setSourceId('');
    setShowFile(false);
  };
  const file = originals.find((item) => item.sourceId === sourceId)
    || originals.find((item) => current?.[side].includes(item.name))
    || originals[0];

  return (
    <article className={styles.report}>
      <header className={styles.reportHeading}>
        <ol className={styles.bidSteps} aria-label='审查步骤'>
          <li>1 上传文件</li><li>2 提取审查项</li><li>3 执行审查</li>
          <li aria-current='step'>4 审查结果</li>
        </ol>
        <div className={styles.reportTitle}>
          <h1>{report.title}</h1>
          <div className={styles.toolbar}>{actions}</div>
        </div>
        <p>审查结果 · 已提取 {allRows.length} 项 · 本次审查 {rows.length} 项 · 非本次范围 {excluded.length} 项</p>
        {report.summary && <p>{report.summary}</p>}
      </header>
      <div className={styles.bidLayout}>
        <section className={styles.bidEvidence} id={evidenceId} tabIndex={-1} aria-label='招投标原文'>
          <nav className={styles.groups} aria-label='原文类型'>
            <button type='button' aria-pressed={side === 'bid'} onClick={() => changeSide('bid')}>投标文件</button>
            <button type='button' aria-pressed={side === 'tender'} onClick={() => changeSide('tender')}>招标文件</button>
          </nav>
          <h2>{side === 'tender' ? '招标依据' : '投标证据'}</h2>
          <p>{current?.[side] || current?.combined || '当前条目没有可定位的原文。'}</p>
          {file && (
            <div className={styles.bidSourceActions}>
              <select aria-label='选择原文件' value={file.sourceId} onChange={(event) => {
                setSourceId(event.currentTarget.value);
                setShowFile(true);
              }}>
                {originals.map((item) => <option key={item.sourceId} value={item.sourceId}>{item.name}</option>)}
              </select>
              <button type='button' className={styles.secondary} aria-expanded={showFile} onClick={() => setShowFile((value) => !value)}>
                {showFile ? '收起原文件' : '查看原文件'}
              </button>
              {showFile && <FilePreviewView props={{ sourceId: file.sourceId, height: 420 }} />}
            </div>
          )}
        </section>
        <section className={styles.bidFindings} aria-label='审查条目'>
          <nav className={styles.groups} aria-label='审查结果筛选'>
            {filters.map(({ id, label }) => (
              <button key={id} type='button' aria-pressed={filter === id} onClick={() => setFilter(id)}>
                {label} ({byFilter(id).length})
              </button>
            ))}
          </nav>
          <ul className={styles.bidItems}>
            {filtered.map(({ id, requirement, status }) => (
              <li key={id}>
                <button type='button' aria-current={current?.id === id ? 'true' : undefined} onClick={() => {
                  setSelected(id);
                  setSourceId('');
                }}>
                  <span>{requirement}</span>
                  <strong data-status={status}>{statuses[status]}</strong>
                </button>
              </li>
            ))}
          </ul>
          {current ? (
            <section className={styles.bidDetails} aria-label='问题详情'>
              <h2>{current.requirement}</h2>
              <div className={styles.toolbar}>
                <button type='button' className={styles.secondary} onClick={() => { changeSide('tender'); document.getElementById(evidenceId)?.focus(); }}>查看招标原文</button>
                <button type='button' className={styles.secondary} onClick={() => { changeSide('bid'); document.getElementById(evidenceId)?.focus(); }}>查看投标证据</button>
              </div>
              {current.response && <p><strong>投标响应</strong>{current.response}</p>}
              {current.advice && <p><strong>判断与建议</strong>{current.advice}</p>}
            </section>
          ) : <p className={styles.empty}>这个筛选没有审查项。</p>}
        </section>
      </div>
      <details className={styles.bidCoverage}>
        <summary>文件与覆盖范围</summary>
        {report.sections.filter(({ id }) => id === 'coverage').flatMap((section) =>
          section.groups.length ? section.groups.flatMap((group) => group.blocks.map((block, index) =>
            block.type === 'text' ? <p key={group.id + index}>{block.text}</p> :
            block.type === 'table' ? <ul key={group.id + index}>{block.rows.map((row, i) =>
              <li key={i}>{row.cells.join(' · ')}{row.source && ' · ' + row.source}</li>)}</ul> : null,
          )) : <p key={section.id}>{section.emptyMessage}</p>,
        )}
      </details>
    </article>
  );
}

