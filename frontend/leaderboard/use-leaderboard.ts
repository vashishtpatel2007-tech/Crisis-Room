import { useCallback, useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { LEADERBOARD_EVENT, type LeaderboardSnapshot, type Standing } from '../../shared/leaderboard-contract';

export type ConnectionState = 'connecting' | 'live' | 'offline';

export function formatTime(ms: number | null): string {
  if (ms === null) return '—';
  const t = Math.floor(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(t / 3600))}:${pad(Math.floor(t / 60) % 60)}:${pad(t % 60)}.${String(ms % 1000).padStart(3, '0')}`;
}

export function useLeaderboard(apiOrigin = '', auth?: Record<string, unknown>) {
  const [data, setData] = useState<{ snapshot: LeaderboardSnapshot; received: number } | null>(null);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [clock, setClock] = useState(() => performance.now());

  useEffect(() => {
    const socket = io(`${apiOrigin.replace(/\/$/, '')}/leaderboard`, { auth, withCredentials: true });
    socket.on('connect', () => setConnection('connecting'));
    socket.on(LEADERBOARD_EVENT, (snapshot: LeaderboardSnapshot) => {
      const received = performance.now();
      setData({ snapshot, received });
      setClock(received);
      setConnection('live');
    });
    socket.on('disconnect', () => setConnection('offline'));
    socket.on('connect_error', () => setConnection('offline'));
    return () => {
      socket.disconnect();
    };
  }, [apiOrigin, auth]);

  useEffect(() => {
    const interval = window.setInterval(() => setClock(performance.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  const elapsed = useCallback(
    (row: Standing) =>
      row.status === 'in_progress' && row.elapsedMs !== null && data
        ? row.elapsedMs + Math.max(0, Math.floor(clock - data.received))
        : row.elapsedMs,
    [clock, data]
  );

  return {
    snapshot: data?.snapshot,
    connection,
    elapsed,
  };
}
