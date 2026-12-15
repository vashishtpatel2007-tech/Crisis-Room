import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { TeamConfig } from './round1.types';

export const PARTICIPANT_COOKIE_NAME = 'cr_participant_session';
export const PARTICIPANT_TTL_SECONDS = 12 * 60 * 60;
const DEFAULT_TTL_MS = PARTICIPANT_TTL_SECONDS * 1000;

interface TokenPayload {
  sub: string;
  jti: string;
  iat: number;
  exp: number;
}

export interface VerifiedSession {
  teamId: string;
  issuedAt: number;
  expiresAt: number;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function constantTimeEqualText(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

export function findTeamByCode(teams: readonly TeamConfig[], rawCode: string): TeamConfig | null {
  const candidate = rawCode.trim();
  if (!candidate) return null;
  let matched: TeamConfig | null = null;
  for (const team of teams) {
    if (constantTimeEqualText(team.code, candidate)) {
      matched = team;
    }
  }
  return matched;
}

export function signParticipantToken(
  teamId: string,
  secret: string,
  now = Date.now(),
  ttlMs = DEFAULT_TTL_MS
): string {
  const payload: TokenPayload = {
    sub: teamId,
    jti: randomUUID(),
    iat: now,
    exp: now + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyParticipantToken(
  token: string,
  secret: string,
  now = Date.now()
): VerifiedSession | null {
  if (!token || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = createHmac('sha256', secret).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<TokenPayload>;
    if (
      typeof parsed.sub !== 'string' ||
      !parsed.sub ||
      typeof parsed.iat !== 'number' ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.iat) ||
      !Number.isFinite(parsed.exp) ||
      parsed.exp <= now
    ) {
      return null;
    }
    return { teamId: parsed.sub, issuedAt: parsed.iat, expiresAt: parsed.exp };
  } catch {
    return null;
  }
}

export function extractParticipantToken(req: unknown): string | null {
  const headers = (req as { headers?: Record<string, unknown> })?.headers;
  const auth = headers?.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  const cookieHeader = headers?.cookie;
  if (typeof cookieHeader === 'string') {
    for (const part of cookieHeader.split(';')) {
      const idx = part.indexOf('=');
      if (idx === -1) continue;
      const name = part.slice(0, idx).trim();
      if (name === PARTICIPANT_COOKIE_NAME) {
        const value = part.slice(idx + 1).trim();
        if (value) {
          try {
            return decodeURIComponent(value);
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}
