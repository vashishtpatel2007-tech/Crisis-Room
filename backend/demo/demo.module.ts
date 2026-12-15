import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Optional,
  Post,
  Req,
} from '@nestjs/common';
import { RunConflict, RunStore } from '../database/run-store';
import { LeaderboardGateway } from '../leaderboard/leaderboard.gateway';
import { httpOrganizerAllowed } from '../organizer-auth';

export const DEMO_ORGANIZER_KEY = Symbol('DEMO_ORGANIZER_KEY');

const isDemoEnabled = () =>
  process.argv.includes('--demo') && process.env.NODE_ENV !== 'production';
const demoOrganizerKey = () =>
  process.env.ORGANIZER_KEY || (isDemoEnabled() ? 'local-demo-only' : '');

@Controller('api/demo')
export class DemoController {
  constructor(
    @Inject(RunStore) private readonly store: RunStore,
    @Inject(LeaderboardGateway) private readonly gateway: LeaderboardGateway,
    @Optional() @Inject(DEMO_ORGANIZER_KEY) private readonly configuredKey?: string
  ) {}

  private activeKey(): string {
    return this.configuredKey || demoOrganizerKey();
  }

  private check(req: unknown) {
    if (!isDemoEnabled()) throw new NotFoundException();
    if (!httpOrganizerAllowed(req, this.activeKey())) throw new ForbiddenException();
  }

  @Post('session')
  @HttpCode(200)
  session() {
    if (!isDemoEnabled()) throw new NotFoundException();
    const token = this.activeKey();
    if (!token) throw new NotFoundException();
    return { token };
  }

  @Get('runs')
  list(@Req() req: unknown) {
    this.check(req);
    return this.store.readRuns();
  }

  @Post('event')
  async event(@Req() req: unknown, @Body() body: unknown) {
    this.check(req);
    const b = body as { teamId?: unknown; action?: unknown; expectedSolved?: unknown } | null;
    if (
      !b ||
      typeof b.teamId !== 'string' ||
      !['start', 'advance'].includes(String(b.action)) ||
      (b.action === 'advance' && !Number.isInteger(b.expectedSolved))
    ) {
      throw new BadRequestException('Invalid demo event');
    }
    let run;
    try {
      run =
        b.action === 'start'
          ? this.store.start(b.teamId)
          : this.store.advance(b.teamId, b.expectedSolved as number);
    } catch (e) {
      if (e instanceof RunConflict) throw new ConflictException(e.message);
      throw e;
    }
    // Persistence succeeds independently of a websocket delivery failure.
    await this.gateway.publish().catch(() => undefined);
    return run;
  }
}
