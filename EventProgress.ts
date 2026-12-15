import { useEffect, useState } from 'react';

type EventProgress = {
  huntStatus: 'DRAFT' | 'LIVE' | 'ENDED';
  roundTwoStatus: 'DRAFT' | 'LIVE' | 'PAUSED' | 'ENDED' | null;
  roundThreeReady: boolean;
};

export function useEventProgress(enabled = true) {
  const [progress, setProgress] = useState<EventProgress>();
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const lifecycle = new AbortController();
    async function refresh() {
      try {
        const response = await fetch('/api/round2/event/progress', {
          cache: 'no-store', signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(3500)]),
        });
        if (response.ok && active) setProgress(await response.json() as EventProgress);
      } catch {
        // Keep the last server state while the connection recovers.
      } finally {
        if (active) timer = setTimeout(refresh, 2000);
      }
    }
    void refresh();
    return () => { active = false; lifecycle.abort(); clearTimeout(timer); };
  }, [enabled]);
  return progress;
}

export function activeRoundLink(progress?: EventProgress) {
  if (progress?.roundThreeReady) return '#/round-3';
  if (progress?.huntStatus === 'ENDED' || ['LIVE', 'PAUSED', 'ENDED'].includes(progress?.roundTwoStatus ?? '')) return '#/round-2';
  return '#/round-1';
}
