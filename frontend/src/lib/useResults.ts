import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { ResultRow } from '../api/types';
import { config } from '../config';

export interface Movement {
  id: number;
  teamId: string;
  name: string;
  delta: number;
}

/**
 * Live leaderboard. The API has no push channel, so this re-reads GET /api/results
 * every config.pollMs and works out what changed since the last read.
 */
export function useResults() {
  const [teams, setTeams] = useState<ResultRow[]>([]);
  const [online, setOnline] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [moves, setMoves] = useState<Movement[]>([]);
  const [flash, setFlash] = useState<Set<string>>(new Set());
  const prev = useRef<Map<string, number> | null>(null);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    try {
      const rows = await api.results();
      const before = prev.current;
      if (before) {
        const changed = rows.filter((r) => r.totalInvestment > (before.get(r.teamId) ?? 0));
        if (changed.length) {
          setMoves((m) =>
            [
              ...changed.map((r) => ({
                id: ++seq.current,
                teamId: r.teamId,
                name: r.name,
                delta: r.totalInvestment - (before.get(r.teamId) ?? 0),
              })),
              ...m,
            ].slice(0, 12),
          );
          const ids = new Set(changed.map((r) => r.teamId));
          setFlash(ids);
          setTimeout(() => setFlash((f) => (f === ids ? new Set() : f)), 1600);
        }
      }
      prev.current = new Map(rows.map((r) => [r.teamId, r.totalInvestment]));
      setTeams(rows);
      setOnline(true);
      setLoaded(true);
    } catch {
      setOnline(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!document.hidden) await refresh();
      if (alive) timer = setTimeout(tick, config.pollMs);
    };
    tick();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [refresh]);

  const total = teams.reduce((s, t) => s + t.totalInvestment, 0);
  return { teams, online, loaded, moves, flash, total, refresh };
}
