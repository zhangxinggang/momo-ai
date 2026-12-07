import type { IChatMessage } from '@momo/aichat';
import { useEffect, useState } from 'react';
import { turnDrafts } from './turn-workspace';

export function DraftCount({ reply }: { reply: IChatMessage }) {
  const refs = JSON.stringify(turnDrafts(reply).map(({ runId, draft }) => [runId, draft.id]));
  const [count, setCount] = useState(0);
  useEffect(() => {
    const ids: string[][] = JSON.parse(refs);
    if (!ids.length) {
      setCount(0);
      return;
    }
    let ticket = 0;
    const update = async () => {
      const next = ++ticket;
      const status = await Promise.allSettled(
        ids.map(([runId, id]) => window.api.agentRuntime.resourceDraftStatus(runId, id)),
      );
      if (next === ticket)
        setCount(
          status.filter((item) => item.status === 'fulfilled' && item.value.status === 'pending')
            .length,
        );
    };
    void update();
    const changed = (e: Event) => {
      if (ids.some(([, id]) => id === (e as CustomEvent).detail?.id)) void update();
    };
    window.addEventListener('chat:resource-draft', changed);
    return () => {
      ticket++;
      window.removeEventListener('chat:resource-draft', changed);
    };
  }, [refs]);
  return count ? <small className='ml-1 text-xs'>{count} 项待处理</small> : null;
}
