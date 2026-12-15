import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Optional,
  Param,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UnauthorizedException,
} from '@nestjs/common';
import { LEADERBOARD_SOURCE, type LeaderboardSource } from '../leaderboard/leaderboard.gateway';
import { PARTICIPANT_COOKIE_NAME, PARTICIPANT_TTL_SECONDS } from './round1.auth';
import { SlidingWindowLimiter } from './round1.rate-limit';
import { Round1Service } from './round1.service';

export const ROUND1_SECURE_COOKIES = Symbol('ROUND1_SECURE_COOKIES');

function extractClientIp(req: unknown): string {
  const r = req as { ip?: unknown; socket?: { remoteAddress?: unknown } } | null;
  if (typeof r?.ip === 'string' && r.ip) return r.ip;
  if (typeof r?.socket?.remoteAddress === 'string' && r.socket.remoteAddress) {
    return r.socket.remoteAddress;
  }
  return 'unknown';
}

function isHttpsRequest(req: unknown): boolean {
  const r = req as { secure?: unknown; headers?: Record<string, unknown> } | null;
  if (r?.secure === true) return true;
  const proto = r?.headers?.['x-forwarded-proto'];
  return typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https';
}

@Controller('api/round1')
export class Round1Controller {
  private readonly failedLoginLimiter = new SlidingWindowLimiter(25, 60_000);
  private readonly teamAnswerLimiter = new SlidingWindowLimiter(15, 10_000);

  constructor(
    @Inject(Round1Service) private readonly service: Round1Service,
    @Inject(LEADERBOARD_SOURCE) private readonly authSource: LeaderboardSource,
    @Optional() @Inject(ROUND1_SECURE_COOKIES) private readonly secureCookies?: boolean
  ) {}

  private buildSessionCookie(value: string, maxAgeSeconds: number, req: unknown): string {
    const useSecure =
      this.secureCookies !== undefined
        ? this.secureCookies
        : isHttpsRequest(req);
    const cookieParts = [
      `${PARTICIPANT_COOKIE_NAME}=${encodeURIComponent(value)}`,
      'Path=/api/round1',
      `Max-Age=${maxAgeSeconds}`,
      'HttpOnly',
      'SameSite=Lax',
    ];
    if (useSecure) {
      cookieParts.push('Secure');
    }
    return cookieParts.join('; ');
  }

  @Get('mode')
  mode() {
    return this.service.getPublicMode();
  }

  @Post('login')
  @HttpCode(200)
  login(
    @Req() req: unknown,
    @Body() body: { teamCode?: unknown; teamId?: unknown } | null,
    @Res({ passthrough: true }) res: { setHeader(name: string, value: string): void }
  ) {
    const ip = extractClientIp(req);
    const limit = this.failedLoginLimiter.isLimited(ip);
    if (limit.limited) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpException(
        'Too many failed login attempts. Try again shortly.',
        HttpStatus.TOO_MANY_REQUESTS
      );
    }

    let result;
    try {
      result = this.service.login(body?.teamCode, body?.teamId);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        this.failedLoginLimiter.recordFailure(ip);
      }
      throw error;
    }

    res.setHeader('Set-Cookie', this.buildSessionCookie(result.token, PARTICIPANT_TTL_SECONDS, req));
    return result;
  }

  @Post('logout')
  @HttpCode(200)
  logout(
    @Req() req: unknown,
    @Res({ passthrough: true }) res: { setHeader(name: string, value: string): void }
  ) {
    res.setHeader('Set-Cookie', this.buildSessionCookie('', 0, req));
    return { ok: true };
  }

  @Get('status')
  status(@Req() req: unknown) {
    const team = this.service.authenticate(req);
    return this.service.getStatus(team.id);
  }

  @Get('clue')
  clue(@Req() req: unknown) {
    const team = this.service.authenticate(req);
    return this.service.getCurrentClue(team.id);
  }

  @Post('answer')
  @HttpCode(200)
  answer(
    @Req() req: unknown,
    @Body() body: { answer?: unknown; expectedSolved?: unknown; clueId?: unknown } | null,
    @Res({ passthrough: true }) res: { setHeader(name: string, value: string): void }
  ) {
    const team = this.service.authenticate(req);
    const limit = this.teamAnswerLimiter.consume(team.id);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpException(
        'Too many answer attempts. Please wait a few seconds.',
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    return this.service.submitAnswer(team.id, body);
  }

  @Get('clues/:clueId/resources.zip')
  async downloadResourcesZip(
    @Req() req: unknown,
    @Param('clueId') clueId: string,
    @Res({ passthrough: true }) res: { setHeader(name: string, value: string): void }
  ) {
    const team = this.service.authenticate(req);
    const archive = await this.service.getClueResourcesZip(team.id, clueId);
    const safeName = archive.filename.replace(/["\\\r\n]/g, '_');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('Content-Length', String(archive.size));
    res.setHeader('Cache-Control', 'private, no-store');
    if (archive.stream) {
      return new StreamableFile(archive.stream);
    }
    return new StreamableFile(archive.data ?? Buffer.alloc(0));
  }

  @Get('clues/:clueId/resources/:resourceId')
  async resource(
    @Req() req: unknown,
    @Param('clueId') clueId: string,
    @Param('resourceId') resourceId: string,
    @Query('download') download: string | undefined,
    @Res({ passthrough: true })
    res: { status?(code: number): void; statusCode?: number; setHeader(name: string, value: string): void }
  ) {
    const team = this.service.authenticate(req);
    const file = await this.service.getResource(team.id, clueId, resourceId);
    const disposition = download === '1' || download === 'true' ? 'attachment' : 'inline';
    const safeName = file.filename.replace(/["\\\r\n]/g, '_');
    const total = file.data.length;

    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');

    const rangeHeader = (req as { headers?: Record<string, unknown> })?.headers?.range;
    if (
      typeof rangeHeader === 'string' &&
      download !== '1' &&
      download !== 'true' &&
      total > 0
    ) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (match && (match[1] !== '' || match[2] !== '')) {
        const start =
          match[1] === '' ? Math.max(0, total - Number(match[2])) : Number(match[1]);
        const end =
          match[1] === '' || match[2] === ''
            ? total - 1
            : Math.min(total - 1, Number(match[2]));

        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= total) {
          if (typeof res.status === 'function') res.status(416);
          else res.statusCode = 416;
          res.setHeader('Content-Range', `bytes */${total}`);
          return new StreamableFile(Buffer.alloc(0));
        }

        const chunk = file.data.subarray(start, end + 1);
        if (typeof res.status === 'function') res.status(206);
        else res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(chunk.length));
        return new StreamableFile(chunk);
      }
    }

    res.setHeader('Content-Length', String(total));
    return new StreamableFile(file.data);
  }

  @Get('admin/round')
  async getRound(@Req() req: unknown) {
    if (!(await this.authSource.canViewHttp(req))) {
      throw new ForbiddenException();
    }
    return this.service.getRoundState();
  }

  @Post('admin/round')
  @HttpCode(200)
  async setRound(@Req() req: unknown, @Body() body: { open?: unknown } | null) {
    if (!(await this.authSource.canViewHttp(req))) {
      throw new ForbiddenException();
    }
    if (!body || typeof body.open !== 'boolean') {
      throw new BadRequestException('open must be a boolean');
    }
    return this.service.setRoundOpen(body.open);
  }
}
