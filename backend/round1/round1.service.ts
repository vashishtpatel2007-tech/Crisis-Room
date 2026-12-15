import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { RunConflict, RunStore, type StoredClue } from '../database/run-store';
import { LeaderboardGateway } from '../leaderboard/leaderboard.gateway';
import {
  constantTimeEqualText,
  extractParticipantToken,
  findTeamByCode,
  signParticipantToken,
  verifyParticipantToken,
} from './round1.auth';
import { normalizeAnswer } from './round1.config';
import type { ClueResourceConfig, PublicClue, TeamConfig } from './round1.types';
import { buildZipArchive } from './zip';

export const ROUND1_TEAMS = Symbol('ROUND1_TEAMS');
export const ROUND1_RESOURCES_DIR = Symbol('ROUND1_RESOURCES_DIR');
export const ROUND1_SESSION_SECRET = Symbol('ROUND1_SESSION_SECRET');
export const ROUND1_DEMO = Symbol('ROUND1_DEMO');

export interface ClueArchiveDownload {
  filename: string;
  size: number;
  stream?: Readable;
  data?: Buffer;
}

@Injectable()
export class Round1Service {
  constructor(
    @Inject(RunStore) private readonly store: RunStore,
    @Inject(LeaderboardGateway) private readonly gateway: LeaderboardGateway,
    @Inject(ROUND1_TEAMS) private readonly teams: readonly TeamConfig[],
    @Inject(ROUND1_SESSION_SECRET) private readonly sessionSecret: string,
    @Optional() @Inject(ROUND1_RESOURCES_DIR) private readonly resourcesBaseDir?: string,
    @Optional() @Inject(ROUND1_DEMO) private readonly demo = false
  ) {}

  getPublicMode() {
    if (!this.demo || process.env.NODE_ENV === 'production') {
      return { demo: false as const, teams: [] as Array<{ teamId: string; teamName: string }> };
    }
    return {
      demo: true as const,
      teams: this.teams.map((t) => ({ teamId: t.id, teamName: t.name })),
    };
  }

  login(rawCode: unknown, rawTeamId?: unknown) {
    let team: TeamConfig | null = null;
    if (
      this.demo &&
      process.env.NODE_ENV !== 'production' &&
      typeof rawTeamId === 'string' &&
      rawTeamId.trim()
    ) {
      const targetId = rawTeamId.trim();
      team = this.teams.find((t) => t.id === targetId) ?? null;
    } else {
      if (typeof rawCode !== 'string' || !rawCode.trim()) {
        throw new UnauthorizedException('Invalid team code');
      }
      team = findTeamByCode(this.teams, rawCode);
    }

    if (!team) {
      throw new UnauthorizedException('Invalid team code');
    }
    const token = signParticipantToken(team.id, this.sessionSecret);
    return {
      token,
      team: { teamId: team.id, teamName: team.name },
      roundOpen: this.store.getRoundState().open,
    };
  }

  authenticate(req: unknown): TeamConfig {
    const rawToken = extractParticipantToken(req);
    if (!rawToken) {
      throw new UnauthorizedException('Missing participant session token');
    }
    const session = verifyParticipantToken(rawToken, this.sessionSecret);
    if (!session) {
      throw new UnauthorizedException('Invalid or expired session token');
    }
    const team = this.teams.find((t) => t.id === session.teamId);
    if (!team) {
      throw new UnauthorizedException('Unknown team session');
    }
    try {
      this.store.get(team.id);
    } catch {
      throw new UnauthorizedException('Team run not initialized');
    }
    return team;
  }

  getStatus(teamId: string) {
    const run = this.store.get(teamId);
    const round = this.store.getRoundState();
    return {
      teamId: run.teamId,
      teamName: run.teamName,
      roundOpen: round.open,
      solvedClues: run.solvedClues,
      totalClues: run.totalClues,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
    };
  }

  async getCurrentClue(teamId: string) {
    this.assertRoundOpen();
    let run = this.store.get(teamId);
    if (run.completedAt !== null) {
      return {
        status: 'completed' as const,
        solvedClues: run.solvedClues,
        totalClues: run.totalClues,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        clue: null,
      };
    }

    const clue = this.store.getClueByOrder(run.solvedClues);
    if (!clue) {
      throw new NotFoundException('Clue configuration missing');
    }

    if (run.startedAt === null) {
      run = this.store.start(teamId);
      await this.gateway.publish().catch(() => undefined);
    }

    return {
      status: 'in_progress' as const,
      solvedClues: run.solvedClues,
      totalClues: run.totalClues,
      startedAt: run.startedAt,
      completedAt: null,
      clue: this.toPublicClue(clue),
    };
  }

  async submitAnswer(
    teamId: string,
    body: { answer?: unknown; expectedSolved?: unknown; clueId?: unknown } | null
  ) {
    this.assertRoundOpen();
    if (!body || typeof body.answer !== 'string') {
      throw new BadRequestException('Answer must be a string');
    }
    if (typeof body.clueId !== 'string' || !body.clueId.trim()) {
      throw new BadRequestException('clueId must be a non-empty string');
    }
    if (
      typeof body.expectedSolved !== 'number' ||
      !Number.isInteger(body.expectedSolved) ||
      body.expectedSolved < 0
    ) {
      throw new BadRequestException('expectedSolved must be a non-negative integer');
    }

    const run = this.store.get(teamId);
    if (run.completedAt !== null) {
      throw new ConflictException('Run already completed');
    }
    if (run.startedAt === null) {
      throw new ConflictException('First clue must be served before submitting answers');
    }

    const currentClue = this.store.getClueByOrder(run.solvedClues);
    if (!currentClue) {
      throw new NotFoundException('Clue configuration missing');
    }

    if (body.expectedSolved !== run.solvedClues || body.clueId !== currentClue.id) {
      throw new ConflictException('Stale or duplicate submission');
    }

    const submitted = normalizeAnswer(body.answer);
    const isMatch =
      submitted.length > 0 &&
      currentClue.acceptedAnswers.some((accepted) =>
        constantTimeEqualText(normalizeAnswer(accepted), submitted)
      );

    if (!isMatch) {
      return {
        correct: false,
        solvedClues: run.solvedClues,
        totalClues: run.totalClues,
        completed: false,
        message: 'Incorrect answer. Try again.',
      };
    }

    let updated;
    try {
      updated = this.store.advance(teamId, run.solvedClues);
    } catch (error) {
      if (error instanceof RunConflict) {
        throw new ConflictException(error.message);
      }
      throw error;
    }

    await this.gateway.publish().catch(() => undefined);

    return {
      correct: true,
      canonicalAnswer: currentClue.acceptedAnswers[0],
      solvedClues: updated.solvedClues,
      totalClues: updated.totalClues,
      completed: updated.completedAt !== null,
      startedAt: updated.startedAt,
      completedAt: updated.completedAt,
    };
  }

  async getResource(teamId: string, clueId: string, resourceId: string) {
    this.assertRoundOpen();
    const clue = this.store.getClueById(clueId);
    if (!clue) {
      throw new NotFoundException('Unknown clue');
    }
    const resource = clue.resources.find((r) => r.id === resourceId);
    if (!resource) {
      throw new NotFoundException('Unknown resource');
    }

    let run = this.store.get(teamId);
    if (clue.order > run.solvedClues) {
      throw new ForbiddenException('Future clue resource is locked');
    }

    const data = this.loadResourceBytes(resource);

    if (run.startedAt === null) {
      run = this.store.start(teamId);
      await this.gateway.publish().catch(() => undefined);
    }

    return {
      filename: resource.filename,
      mimeType: resource.mimeType,
      data,
    };
  }

  async getClueResourcesZip(teamId: string, clueId: string): Promise<ClueArchiveDownload> {
    this.assertRoundOpen();
    const clue = this.store.getClueById(clueId);
    if (!clue) {
      throw new NotFoundException('Unknown clue');
    }

    let run = this.store.get(teamId);
    if (run.completedAt !== null || clue.order !== run.solvedClues) {
      throw new ForbiddenException('ZIP download is only allowed for the active unlocked clue');
    }

    if (clue.archiveFilePath !== null) {
      const resolvedArchive = this.resolveSafeFile(clue.archiveFilePath, 'Resource archive missing');
      if (run.startedAt === null) {
        run = this.store.start(teamId);
        await this.gateway.publish().catch(() => undefined);
      }
      return {
        filename: basename(resolvedArchive.path),
        size: resolvedArchive.size,
        stream: createReadStream(resolvedArchive.path),
      };
    }

    if (clue.resources.length === 0) {
      throw new NotFoundException('Clue has no downloadable resources');
    }

    const entries = clue.resources.map((resource) => ({
      filename: resource.filename,
      data: this.loadResourceBytes(resource),
    }));
    const data = buildZipArchive(entries);

    if (run.startedAt === null) {
      run = this.store.start(teamId);
      await this.gateway.publish().catch(() => undefined);
    }

    return {
      filename: `${clue.id}-resources.zip`,
      size: data.length,
      data,
    };
  }

  private resolveSafeFile(storedPath: string, missingMessage: string): { path: string; size: number } {
    const candidate = this.resourcesBaseDir ? resolve(this.resourcesBaseDir, storedPath) : storedPath;
    if (this.resourcesBaseDir) {
      const rel = relative(this.resourcesBaseDir, candidate);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
        throw new ForbiddenException('Invalid resource path');
      }
    }
    if (!existsSync(candidate)) {
      throw new NotFoundException(missingMessage);
    }
    try {
      const fileReal = realpathSync(candidate);
      if (this.resourcesBaseDir) {
        const baseReal = realpathSync(this.resourcesBaseDir);
        const realRel = relative(baseReal, fileReal);
        if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) {
          throw new ForbiddenException('Invalid resource path');
        }
      }
      const stat = statSync(fileReal);
      if (!stat.isFile()) {
        throw new NotFoundException(missingMessage);
      }
      return { path: fileReal, size: stat.size };
    } catch (error) {
      if (error instanceof ForbiddenException || error instanceof NotFoundException) throw error;
      throw new NotFoundException(missingMessage);
    }
  }

  private loadResourceBytes(resource: ClueResourceConfig): Buffer {
    if (resource.text !== undefined) {
      return Buffer.from(resource.text, 'utf8');
    }
    if (resource.base64 !== undefined) {
      return Buffer.from(resource.base64, 'base64');
    }
    if (resource.filePath !== undefined) {
      const safeFile = this.resolveSafeFile(resource.filePath, 'Resource file missing');
      try {
        return readFileSync(safeFile.path);
      } catch {
        throw new NotFoundException('Resource file missing');
      }
    }
    throw new NotFoundException('Resource payload missing');
  }

  getRoundState() {
    return this.store.getRoundState();
  }

  setRoundOpen(open: boolean) {
    return this.store.setRoundOpen(open);
  }

  private assertRoundOpen() {
    if (!this.store.getRoundState().open) {
      throw new ForbiddenException('Round is currently closed');
    }
  }

  private toPublicClue(clue: StoredClue): PublicClue {
    const hasArchive = clue.archiveFilePath !== null || clue.resources.length > 0;
    return {
      id: clue.id,
      index: clue.order,
      title: clue.title,
      prompt: clue.questionText,
      resources: clue.resources.map((r) => ({
        id: r.id,
        filename: r.filename,
        mimeType: r.mimeType,
        url: `/api/round1/clues/${encodeURIComponent(clue.id)}/resources/${encodeURIComponent(r.id)}`,
      })),
      resourcesZipUrl: hasArchive
        ? `/api/round1/clues/${encodeURIComponent(clue.id)}/resources.zip`
        : null,
    };
  }
}
