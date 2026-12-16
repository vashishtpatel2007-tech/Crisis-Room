import { openPreview } from '../../../../EventSession';
import { io } from 'socket.io-client';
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
  const [failed, setFailed] = useState(false);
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
      setFailed(false);
    } catch {
      if (id === requestId.current) { setOnline(false); setFailed(true); }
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
      if (alive) timer = setTimeout(tick, openPreview ? 750 : config.pollMs);
    };
    void tick();
    const socket = config.mock || openPreview ? undefined : io((config.apiUrl || location.origin) + '/event-display', {
      path: '/round2/socket.io', transports: ['polling', 'websocket'],
    });
    let events: EventSource | undefined;
    const fallback = () => {
      if (!alive || events || typeof EventSource === 'undefined') return;
      events = new EventSource(config.apiUrl + '/api/round/events');
      events.addEventListener('open', refresh);
      events.addEventListener('round-changed', refresh);
    };
    // Keep push available while the shared gateway is starting or reconnecting.
    if (socket) fallback();
    socket?.on('connect_error', fallback);
    socket?.on('disconnect', fallback);
    socket?.on('connect', () => { events?.close(); events = undefined; void refresh(); });
    socket?.on('round3:changed', refresh);
    return () => {
      alive = false;
      requestId.current++;
      socket?.disconnect();
      events?.close();
      clearTimeout(timer);
    };
  }, [refresh]);

  const current = snapshot?.token === token ? snapshot?.data : undefined;
  const data = current ?? empty;
  const total = data.teams.reduce((s, t) => s + t.totalInvestment, 0);
  return { ...data, online: !!current && online, failed, loaded: !!current, moves, flash, total, refresh };
}
