import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, ParseIntPipe, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, ArrayMinSize, IsBoolean, IsISO8601, IsIn, Matches, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { CoreService, SessionRequest } from './core.service';
import { AiService } from './ai.service';
import { Round2Gateway } from './round2.gateway';

class SubmitAnswerDto { @IsUUID() questionId!: string; @IsString() @MinLength(1) @MaxLength(4000) body!: string; @IsUUID() idempotencyKey!: string; }
class CreateQuestionDto { @IsString() @MinLength(3) @MaxLength(160) title!: string; @IsString() @MinLength(10) @MaxLength(8000) body!: string; @IsString() @MaxLength(180) scope!: string; @IsOptional() @IsISO8601({ strict: true }) scheduledFor?: string; }
class LoginDto { @IsString() @MinLength(1) @MaxLength(320) loginId!: string; @IsString() @MinLength(1) @MaxLength(512) password!: string; }
class RefreshDto { @IsString() @MinLength(1) @MaxLength(8192) refreshToken!: string; }
class WeightsDto {
  @IsNumber() @Min(0) creativity!: number;
  @IsNumber() @Min(0) accuracy!: number;
  @IsNumber() @Min(0) conciseness!: number;
}
class SettingsDto {
  @IsInt() @Min(2) @Max(20) interval!: number;
  @IsInt() @Min(1) @Max(30) limit!: number;
  @IsBoolean() showXp!: boolean;
  @ValidateNested() @Type(() => WeightsDto) weights!: WeightsDto;
  @IsString() @MaxLength(12000) generationPrompt!: string;
  @IsString() @MaxLength(12000) scoringPrompt!: string;
}
class ScopedPromptsDto {
  @IsIn(['DOMAIN', 'TEAM']) scope!: 'DOMAIN' | 'TEAM';
  @IsUUID() target!: string;
  @IsString() @MaxLength(12000) generationPrompt!: string;
  @IsString() @MaxLength(12000) scoringPrompt!: string;
  @IsString() @MaxLength(12000) difficulty!: string;
}
class PublicationDto { @IsBoolean() published!: boolean; }
class RegisterTeamDto {
  @IsString() @MinLength(1) @MaxLength(100) name!: string;
  @IsString() @MinLength(6) @MaxLength(72) password!: string;
}
class RenameRegistrationDto { @IsString() @MinLength(1) @MaxLength(100) name!: string; }
class ResetRegistrationPasswordDto { @IsString() @MinLength(6) @MaxLength(72) password!: string; }
class DomainDto { @IsString() @MinLength(1) @MaxLength(100) name!: string; }
class DomainBoardDto {
  @IsIn(['rename', 'assign', 'unassign']) action!: 'rename' | 'assign' | 'unassign';
  @IsOptional() @IsUUID() domainId?: string;
  @IsOptional() @IsInt() @Min(1) @Max(3) slot?: number;
  @IsOptional() @IsString() @MaxLength(100) name?: string;
  @IsOptional() @IsUUID() teamId?: string;
}
class TeamDto {
  @IsString() @MinLength(1) @MaxLength(100) name!: string;
  @IsUUID() domainId!: string;
  @IsString() @MaxLength(10000) background!: string;
  @IsString() @MaxLength(10000) updates!: string;
  @IsString() @MaxLength(10000) caseStudy!: string;
}

class ProvisionTeamDto {
  @IsUUID() teamId!: string;
  @Matches(/^(?:[a-z0-9][a-z0-9_-]{2,31}|[^\s@]+@[^\s@]+\.[^\s@]+)$/i) @MaxLength(320) email!: string;
  @IsString() @MinLength(12) @MaxLength(72) password!: string;
}

class HuntAnswerDto {
  @IsInt() @Min(1) position!: number;
  @IsString() @MinLength(1) @MaxLength(4000) answer!: string;
  @IsUUID() submissionKey!: string;
}
class ClueAnswerDto {
  @IsString() @MinLength(1) @MaxLength(4000) answer!: string;
  @IsOptional() @IsUUID() teamId?: string;
  @IsOptional() @IsInt() @Min(1) position?: number;
  @IsOptional() @IsUUID() submissionKey?: string;
}
class HuntClueDto {
  @IsOptional() @IsString() @MaxLength(160) title?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true })
  @MinLength(1, { each: true }) @MaxLength(4000, { each: true }) alternateAnswers?: string[];

  @IsString() @MinLength(1) @MaxLength(8000) question!: string;
  @IsString() @MinLength(1) @MaxLength(4000) answer!: string;
  @IsOptional() @IsString() @MaxLength(2048) resourceUrl?: string;
  @IsOptional() @IsString() @MaxLength(512) resourceKey?: string;
}
class HuntActionDto {
  @IsOptional() @IsInt() @Min(1) @Max(86400) durationSeconds?: number;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsUUID(undefined, {each:true}) teamIds?: string[];

  @IsString() action!: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) position?: number;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(500) message?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => HuntClueDto) clues?: HuntClueDto[];
}

@Controller()
export class CoreController {
  constructor(private readonly core: CoreService, private readonly ai: AiService, private readonly gateway: Round2Gateway) {}
  @Get('health') health() { return { status: 'ok', service: 'round2', configured: this.core.configured }; }
  @Post('auth/session') login(@Body() body: LoginDto) { return this.core.login(body.loginId, body.password); }
  @Post('auth/refresh') refresh(@Body() body: RefreshDto) { return this.core.refreshSession(body.refreshToken); }
  @Get('auth/profile') async profile(@Req() req: SessionRequest) { return (await this.core.identity(this.core.bearer(req))).profile; }
  @Get('team/state') teamState(@Req() req: SessionRequest) { return this.core.teamState(this.core.bearer(req)); }
  @Post('team/answers') async submit(@Req() req: SessionRequest, @Body() dto: SubmitAnswerDto) {
    const result = await this.core.submitAnswer(this.core.bearer(req), dto);
    this.ai.wake();
    return result;
  }
  @Get('hunt/overview') huntOverview(@Req() req: SessionRequest) {
    return this.core.hunt(req.headers.authorization ? this.core.bearer(req) : undefined, 'overview');
  }
  @Get(['hunt/current', 'clues/current']) async huntCurrent(@Req() req: SessionRequest) {
    const token = this.core.bearer(req);
    await this.core.identity(token);
    return this.core.hunt(token, 'current');
  }
  @Get('hunt/resource/:position') huntResource(@Req() req: SessionRequest, @Param('position', ParseIntPipe) position: number) {
    return this.core.huntResource(this.core.bearer(req), position);
  }
  @Post('hunt/submit') async huntSubmit(@Req() req: SessionRequest, @Body() dto: HuntAnswerDto) {
    const token = this.core.bearer(req);
    await this.core.identity(token);
    const result = await this.core.hunt(token, 'submit', {
      p_position: dto.position, p_answer: dto.answer, p_key: dto.submissionKey,
    });
    if (result?.correct) this.gateway.huntChanged();
    return result;
  }
  @Post('clues/answer') async answerClue(@Req() req: SessionRequest, @Body() dto: ClueAnswerDto) {
    const token = this.core.bearer(req);
    const { profile } = await this.core.identity(token);
    if (profile.role !== 'TEAM' || (dto.teamId && dto.teamId !== profile.team_id)) throw new ForbiddenException();
    const position = dto.position ?? (await this.core.hunt(token, 'current')).position;
    if (!position) throw new BadRequestException('No active clue');
    const result = await this.core.hunt(token, 'submit', {
      p_position: position, p_answer: dto.answer, p_key: dto.submissionKey ?? randomUUID(),
    });
    if (result.correct) this.gateway.huntChanged();
    return { correct: result.correct, ...(await this.core.hunt(token, 'current')) };
  }
  @Get('hunt/setup') huntSetup(@Req() req: SessionRequest) {
    return this.core.huntSetup(this.core.bearer(req));
  }
  @Post('hunt/admin') async huntAdmin(@Req() req: SessionRequest, @Body() dto: HuntActionDto) {
    const token = this.core.bearer(req);
    if (dto.action === 'start') {
      const setup = await this.core.huntSetup(token);
      if (!setup.count) throw new BadRequestException('Add teams in Round 2 before locking the roster');
    } else await this.core.organizer(token);
    if (dto.action === 'editor') return this.core.hunt(token, 'admin', { p_action: 'editor' });
    await this.core.checkHuntResources(dto.action, dto.clues);
    const result = await this.core.hunt(token, 'admin', {
      p_action: dto.action,
      p_clues: dto.action === 'hint' ? { position: dto.position, message: dto.message }
        : dto.action === 'start' ? { durationSeconds: dto.durationSeconds }
        : dto.action === 'proceed' ? { teamIds: dto.teamIds } : dto.clues ?? null,
    });
    this.gateway.huntChanged();
    this.gateway.changed();
    return result;
  }
  @Get('event/progress') eventProgress() { return this.core.eventProgress(); }
  @Get('results') results() { return this.core.publicResults(); }
  @Get('admin/overview') overview(@Req() req: SessionRequest) { return this.core.adminOverview(this.core.bearer(req)); }
  @Post('admin/publication') async publishRoundTwo(@Req() req: SessionRequest, @Body() dto: PublicationDto) {
    const result = await this.core.publishRoundTwo(this.core.bearer(req), dto.published);
    this.gateway.standingsChanged();
    this.gateway.changed([]);
    return result;
  }
  @Get('admin/handoff') handoff(@Req() req: SessionRequest) { return this.core.handoff(this.core.bearer(req)); }
  @Post('admin/questions') async createQuestion(@Req() req: SessionRequest, @Body() dto: CreateQuestionDto) {
    const result = await this.core.createQuestion(this.core.bearer(req), dto);
    this.gateway.changed(result.teamIds);
    return result;
  }
  @Post('admin/cancel-question/:id') async cancelQuestion(@Req() req: SessionRequest, @Param('id', ParseUUIDPipe) id: string) {
    await this.core.cancelScheduledQuestion(this.core.bearer(req), id);
    return { cancelled: true };
  }
  @Post('admin/push/:domain') async push(@Req() req: SessionRequest, @Param('domain') domain: string) {
    await this.core.organizer(this.core.bearer(req));
    const ids = await this.core.release(domain);
    this.gateway.changed(ids);
    return { released: ids.length };
  }
  @Post('admin/retry/:answer') async retry(@Req() req: SessionRequest, @Param('answer') answer: string) {
    await this.core.retry(this.core.bearer(req), answer);
    this.ai.wake();
    return { queued: true };
  }
  @Post('admin/settings') async settings(@Req() req: SessionRequest, @Body() dto: SettingsDto) {
    if (!dto.weights) throw new BadRequestException('Scoring weights are required');
    await this.core.saveSettings(this.core.bearer(req), dto);
    this.gateway.changed();
    return { saved: true };
  }
  @Post('admin/scoped-prompts') async scopedPrompts(@Req() req: SessionRequest, @Body() dto: ScopedPromptsDto) {
    await this.core.saveScopedPrompts(this.core.bearer(req), dto);
    return { saved: true };
  }
  @Post('admin/domains') async domain(@Req() req: SessionRequest, @Body() dto: DomainDto) {
    await this.core.saveDomain(this.core.bearer(req), dto.name);
    this.gateway.changed([]);
    return { saved: true };
  }
  @Post('admin/domain-board') async domainBoard(@Req() req: SessionRequest, @Body() dto: DomainBoardDto) {
    await this.core.changeDomainBoard(this.core.bearer(req), dto);
    this.gateway.changed();
    return { saved: true };
  }
  @Post('admin/teams') async team(@Req() req: SessionRequest, @Body() dto: TeamDto) {
    await this.core.saveTeam(this.core.bearer(req), dto);
    this.gateway.changed([]);
    return { saved: true };
  }
  @Get('admin/registration') registration(@Req() req: SessionRequest) {
    return this.core.registrationStatus(this.core.bearer(req));
  }
  @Post('admin/registration') async registerTeam(@Req() req: SessionRequest, @Body() dto: RegisterTeamDto) {
    const result = await this.core.registerTeam(this.core.bearer(req), dto.name, dto.password);
    this.gateway.changed([]);
    return result;
  }
  @Post('admin/registration/:teamId/rename') async renameRegistration(
    @Req() req: SessionRequest, @Param('teamId', ParseUUIDPipe) teamId: string, @Body() dto: RenameRegistrationDto,
  ) {
    const result = await this.core.manageRegistration(this.core.bearer(req), teamId, { action: 'rename', name: dto.name });
    this.gateway.changed([]);
    return result;
  }
  @Post('admin/registration/:teamId/password') resetRegistrationPassword(
    @Req() req: SessionRequest, @Param('teamId', ParseUUIDPipe) teamId: string, @Body() dto: ResetRegistrationPasswordDto,
  ) {
    return this.core.manageRegistration(this.core.bearer(req), teamId, { action: 'password', password: dto.password });
  }
  @Post('admin/registration/:teamId/delete') async deleteRegistration(
    @Req() req: SessionRequest, @Param('teamId', ParseUUIDPipe) teamId: string,
  ) {
    const result = await this.core.manageRegistration(this.core.bearer(req), teamId, { action: 'delete' });
    this.gateway.changed([]);
    return result;
  }
  @Post('admin/team-accounts') provisionTeam(@Req() req: SessionRequest, @Body() dto: ProvisionTeamDto) {
    return this.core.provisionTeamAccount(this.core.bearer(req), dto);
  }
  @Post('admin/round/:action') async round(@Req() req: SessionRequest, @Param('action') action: string) {
    if (!['start','pause','resume','end'].includes(action)) throw new BadRequestException('Invalid round operation');
    const result = await this.core.roundAction(this.core.bearer(req), action);
    this.gateway.standingsChanged();
    this.gateway.changed();
    return result;
  }
}
