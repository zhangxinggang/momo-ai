import { App, Switch } from 'antd';
import { useEffect, useState } from 'react';

export function SkillEvolutionSwitch({ resourceKey }: { resourceKey: string }) {
  const { message } = App.useApp();
  const [value, setValue] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let mounted = true;
    setValue(undefined);
    const changed = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail.key === resourceKey) setValue(detail.value);
    };
    window.addEventListener('skill:evolution', changed);
    window.api?.agentRuntime
      ?.skillEvolution(resourceKey)
      .then((v) => {
        if (mounted) setValue(v);
      })
      .catch((e) => {
        if (mounted) message.error(String(e));
      });
    return () => {
      mounted = false;
      window.removeEventListener('skill:evolution', changed);
    };
  }, [resourceKey, message]);
  return (
    <label
      title='允许 AI 在使用此技能后提出改进草稿，由你确认替换。'
      className='inline-flex items-center gap-2 text-xs'>
      <Switch
        aria-label='允许自进化'
        size='small'
        checked={value === true}
        disabled={busy || value === undefined}
        onChange={async (enabled) => {
          setBusy(true);
          try {
            const value = await window.api.agentRuntime.skillEvolution(resourceKey, enabled);
            window.dispatchEvent(
              new CustomEvent('skill:evolution', { detail: { key: resourceKey, value } }),
            );
          } catch (e) {
            message.error(String(e));
          } finally {
            setBusy(false);
          }
        }}
      />
      允许自进化
    </label>
  );
}
