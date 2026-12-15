import { createHash, timingSafeEqual } from 'node:crypto';

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function equalOrganizerKey(value: unknown, expectedKey: string): boolean {
  if (typeof value !== 'string' || !expectedKey) return false;
  return timingSafeEqual(sha256(value), sha256(expectedKey));
}

export function httpOrganizerAllowed(req: unknown, expectedKey: string): boolean {
  const header = (req as { headers?: Record<string, unknown> })?.headers?.authorization;
  return (
    typeof header === 'string' &&
    header.startsWith('Bearer ') &&
    equalOrganizerKey(header.slice(7), expectedKey)
  );
}
