import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Req } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsEmail, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { CoreService, SessionRequest } from './core.service';
import { AiService } from './ai.service';
import { Round2Gateway } from './round2.gateway';

class SubmitAnswerDto { @IsUUID() questionId!: string; @IsString() @MinLength(1) @MaxLength(4000) body!: string; @IsUUID() idempotencyKey!: string; }
class CreateQuestionDto { @IsString() @MinLength(3) @MaxLength(160) title!: string; @IsString() @MinLength(10) @MaxLength(8000) body!: string; @IsString() @MaxLength(180) scope!: string; }
class LoginDto { @IsString() @MinLength(3) @MaxLength(320) loginId!: string; @IsString() @MinLength(1) @MaxLength(512) password!: string; }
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
class DomainDto { @IsString() @MinLength(1) @MaxLength(100) name!: string; }
class TeamDto {
  @IsString() @MinLength(1) @MaxLength(100) name!: string;
  @IsUUID() domainId!: string;
  @IsString() @MaxLength(10000) background!: string;
  @IsString() @MaxLength(10000) updates!: string;
  @IsString() @MaxLength(10000) caseStudy!: string;
}

class ProvisionTeamDto {
  @IsUUID() teamId!: string;
  @IsEmail() @MaxLength(320) email!: string;
  @IsString() @MinLength(12) @MaxLength(72) password!: string;
}

class HuntAnswerDto {
  @IsInt() @Min(1) position!: number;
  @IsString() @MinLength(1) @MaxLength(4000) answer!: string;
  @IsUUID() submissionKey!: string;
}
class HuntClueDto {
  @IsString() @MinLength(1) @MaxLength(8000) question!: string;
  @IsString() @MinLength(1) @MaxLength(4000) answer!: string;
  @IsOptional() @IsString() @MaxLength(2048) resourceUrl?: string;
  @IsOptional() @IsString() @MaxLength(512) resourceKey?: string;
}
class HuntActionDto {
  @IsString() action!: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => HuntClueDto) clues?: HuntClueDto[];
}

@Controller()
export class CoreController {
  constructor(private readonly core: CoreService, private readonly ai: AiService, private readonly gateway: Round2Gateway) {}
  @Get('health') health() { return { status: 'ok', service: 'round2', configured: this.core.configured }; }
  @Post('auth/session') login(@Body() body: LoginDto) { return this.core.login(body.loginId, body.password); }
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
  @Get('hunt/current') async huntCurrent(@Req() req: SessionRequest) {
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
    return this.core.hunt(token, 'submit', { p_position: dto.position, p_answer: dto.answer, p_key: dto.submissionKey });
  }
  @Post('hunt/admin') async huntAdmin(@Req() req: SessionRequest, @Body() dto: HuntActionDto) {
    const token = this.core.bearer(req);
    await this.core.organizer(token);
    const result = await this.core.hunt(token, 'admin', { p_action: dto.action, p_clues: dto.clues ?? null });
    this.gateway.changed();
    return result;
  }
  @Get('event/progress') eventProgress() { return this.core.eventProgress(); }
  @Get('results') results() { return this.core.publicResults(); }
  @Get('admin/overview') overview(@Req() req: SessionRequest) { return this.core.adminOverview(this.core.bearer(req)); }
  @Get('admin/handoff') handoff(@Req() req: SessionRequest) { return this.core.handoff(this.core.bearer(req)); }
  @Post('admin/questions') async createQuestion(@Req() req: SessionRequest, @Body() dto: CreateQuestionDto) {
    const result = await this.core.createQuestion(this.core.bearer(req), dto);
    this.gateway.changed(result.teamIds);
    return result;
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
  @Post('admin/domains') async domain(@Req() req: SessionRequest, @Body() dto: DomainDto) {
    await this.core.saveDomain(this.core.bearer(req), dto.name);
    this.gateway.changed([]);
    return { saved: true };
  }
  @Post('admin/teams') async team(@Req() req: SessionRequest, @Body() dto: TeamDto) {
    await this.core.saveTeam(this.core.bearer(req), dto);
    this.gateway.changed([]);
    return { saved: true };
  }
  @Post('admin/team-accounts') provisionTeam(@Req() req: SessionRequest, @Body() dto: ProvisionTeamDto) {
    return this.core.provisionTeamAccount(this.core.bearer(req), dto);
  }
  @Post('admin/round/:action') async round(@Req() req: SessionRequest, @Param('action') action: string) {
    if (!['start','pause','resume','end'].includes(action)) throw new BadRequestException('Invalid round operation');
    const result = await this.core.roundAction(this.core.bearer(req), action);
    this.gateway.changed();
    return result;
  }
}
