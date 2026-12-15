import { Controller, ForbiddenException, Get, Header, Inject, Req } from '@nestjs/common';
import { LEADERBOARD_SOURCE, type LeaderboardSource } from './leaderboard.gateway';
import { buildLeaderboardCsv } from './csv';
import { buildLeaderboard } from './rank';

@Controller('api/leaderboard')
export class LeaderboardController {
  constructor(@Inject(LEADERBOARD_SOURCE) private readonly source: LeaderboardSource) {}

  @Get()
  async standings(@Req() request: unknown) {
    if (!(await this.source.canViewHttp(request))) throw new ForbiddenException();
    return buildLeaderboard(await this.source.readRuns());
  }

  @Get('export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="crisis-room-standings.csv"')
  @Header('Cache-Control', 'no-store')
  async exportCsv(@Req() request: unknown) {
    if (!(await this.source.canViewHttp(request))) throw new ForbiddenException();
    return buildLeaderboardCsv(buildLeaderboard(await this.source.readRuns()));
  }
}
