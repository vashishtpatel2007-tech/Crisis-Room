import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { RoundState } from '../api/types';
import { config } from '../config';

export interface Movement {
  id: number;
  teamId: string;
  name: string;
  delta: number;
}

const empty: RoundState = { started: false, closed: false, published: false, isOrganizer: false, pitch: null, teams: [] };

export function useResults(token?: string) {
  const [snapshot, setSnapshot] = useState<{ token?: string; data: RoundState }>();
  const [online, setOnline] = useState(false);
  const [moves, setMoves] = useState<Movement[]>([]);
  const [flash, setFlash] = useState<Set<string>>(new Set());
  const prev = useRef<Map<string, number> | null>(null);
  const seq = useRef(0);
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const data = await api.state(token);
      if (id !== requestId.current) return;
      const rows = data.teams;
      const before = prev.current;
      if (before) {
        const changed = rows.filter((r) => r.totalInvestment > (before.get(r.teamId) ?? 0));
        if (changed.length) {
          const changes = changed.map((r) => ({
            id: ++seq.current,
            teamId: r.teamId,
            name: r.name,
            delta: r.totalInvestment - (before.get(r.teamId) ?? 0),
          }));
          setMoves((m) =>
            [
              ...changes,
              ...m,
            ].slice(0, 12),
          );
          const ids = new Set(changed.map((r) => r.teamId));
          setFlash(ids);
          setTimeout(() => setFlash((f) => (f === ids ? new Set() : f)), 1600);
        }
      }
      prev.current = rows.length ? new Map(rows.map((r) => [r.teamId, r.totalInvestment])) : null;
      if (!rows.length) setMoves([]);
      setSnapshot({ token, data });
      setOnline(true);
    } catch {
      if (id === requestId.current) setOnline(false);
    }
  }, [token]);

  useEffect(() => {
    prev.current = null;
    setMoves([]);
    setFlash(new Set());
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await refresh();
      if (alive) timer = setTimeout(tick, config.pollMs);
    };
    tick();
    return () => {
      alive = false;
      requestId.current++;
      clearTimeout(timer);
    };
  }, [refresh]);

  const current = snapshot?.token === token ? snapshot?.data : undefined;
  const data = current ?? empty;
  const total = data.teams.reduce((s, t) => s + t.totalInvestment, 0);
  return { ...data, online: !!current && online, loaded: !!current, moves, flash, total, refresh };
}
