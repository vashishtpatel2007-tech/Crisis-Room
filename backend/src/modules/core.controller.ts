import { Body, Controller, Get, HttpException, HttpStatus, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { IsBoolean, IsEmail, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Throttle } from '@nestjs/throttler';
import { CoreService, SessionRequest } from './core.service';

class SubmitAnswerDto { @IsUUID() questionId!: string; @IsString() @MinLength(1) @MaxLength(4000) body!: string; @IsUUID() idempotencyKey!: string; }
class CreateQuestionDto { @IsString() @MinLength(3) @MaxLength(160) title!: string; @IsString() @MinLength(10) @MaxLength(8000) body!: string; @IsString() @MinLength(1) scope!: string; @IsOptional() @IsString() scheduledFor?: string; }
class LoginDto { @IsString() @MinLength(3) loginId!: string; @IsString() @MinLength(1) password!: string; }
class RefreshDto { @IsString() @MinLength(10) refreshToken!: string; }
class DomainDto { @IsString() @MinLength(2) @MaxLength(80) name!: string; }
class TeamDto { @IsString() @MinLength(2) @MaxLength(80) name!: string; @IsUUID() domainId!: string; @IsEmail() email!: string; @IsString() @MinLength(10) password!: string; @IsOptional() @IsObject() context?:Record<string,unknown>; }
class TeamUpdateDto { @IsString() @MinLength(2) name!: string; @IsUUID() domainId!: string; @IsBoolean() archived!: boolean; }
class PasswordDto { @IsString() @MinLength(10) password!: string; @IsUUID() userId!: string; }
class WeightsDto { @IsNumber({maxDecimalPlaces:4}) @Min(0) @Max(100) creativity!: number; @IsNumber({maxDecimalPlaces:4}) @Min(0) @Max(100) accuracy!: number; @IsNumber({maxDecimalPlaces:4}) @Min(0) @Max(100) conciseness!: number; }
class PromptDto { @IsIn(['GLOBAL','DOMAIN','TEAM']) scope!: 'GLOBAL'|'DOMAIN'|'TEAM'; @IsOptional() @IsUUID() domainId?:string; @IsOptional() @IsUUID() teamId?:string; @IsOptional() @IsString() @MaxLength(12000) generationPrompt?:string; @IsOptional() @IsString() @MaxLength(12000) scoringPrompt?:string; @IsOptional() @IsString() @MaxLength(6000) difficultyInstructions?:string; }
class SchedulerDto { @IsInt() @Min(2) @Max(20) interval!:number; @IsBoolean() paused!:boolean; }
class ContextDto { @IsObject() context!:Record<string,unknown>; }
class DomainUpdateDto extends DomainDto { @IsBoolean() archived!:boolean; }
class ScheduleNextDto { @IsInt() @Min(2) @Max(20) interval!:number; }

@Controller()
export class CoreController {
  constructor(private readonly core: CoreService) {}
  @Get('health') health() { return { status: 'ok', service: 'crisis-rooms-api' }; }
  @Throttle({default:{limit:60,ttl:60_000}})
  @Post('auth/session') login(@Body() body: LoginDto) { return this.core.login(body.loginId, body.password); }
  @Throttle({default:{limit:60,ttl:60_000}})
@Post('auth/refresh') refresh(@Body() body: RefreshDto) { return this.core.refresh(body.refreshToken); }
  @Get('team/state') teamState(@Req() req: SessionRequest) { return this.core.teamState(this.core.bearer(req)); }
  @Post('team/answers') submit(@Req() req: SessionRequest, @Body() dto: SubmitAnswerDto) { return this.core.submitAnswer(this.core.bearer(req), dto); }
  @Get('admin/overview') overview(@Req() req: SessionRequest) { return this.core.adminOverview(this.core.bearer(req)); }
  @Get('admin/settings') settings(@Req() req:SessionRequest) { return this.core.getSettings(this.core.bearer(req)); }
  @Get('admin/teams') teams(@Req() req: SessionRequest) { return this.core.listTeams(this.core.bearer(req)); }
  @Get('admin/teams/:id') teamDetail(@Req() req: SessionRequest,@Param('id') id:string) { return this.core.getTeamDetail(this.core.bearer(req),id); }
  @Post('admin/teams') createTeam(@Req() req:SessionRequest,@Body() body:TeamDto) { return this.core.createTeam(this.core.bearer(req),body); }
  @Patch('admin/teams/:id') updateTeam(@Req() req:SessionRequest,@Param('id') id:string,@Body() body:TeamUpdateDto) { return this.core.updateTeam(this.core.bearer(req),id,body); }
  @Post('admin/teams/password') resetPassword(@Req() req:SessionRequest,@Body() body:PasswordDto) { return this.core.resetTeamPassword(this.core.bearer(req),body.userId,body.password); }
  @Put('admin/teams/:id/context') saveContext(@Req() req:SessionRequest,@Param('id') id:string,@Body() body:ContextDto) { return this.core.saveContext(this.core.bearer(req),id,body.context); }
  @Get('admin/domains') domains(@Req() req:SessionRequest) { return this.core.listDomains(this.core.bearer(req)); }
  @Post('admin/domains') createDomain(@Req() req:SessionRequest,@Body() body:DomainDto) { return this.core.createDomain(this.core.bearer(req),body.name); }
  @Patch('admin/domains/:id') updateDomain(@Req() req:SessionRequest,@Param('id') id:string,@Body() body:DomainUpdateDto) { return this.core.updateDomain(this.core.bearer(req),id,body.name,body.archived); }
  @Post('admin/questions') createQuestion(@Req() req: SessionRequest, @Body() dto: CreateQuestionDto) { return this.core.createQuestion(this.core.bearer(req), dto); }
  @Post('admin/questions/:id/cancel') cancelQuestion(@Req() req:SessionRequest,@Param('id') id:string) { return this.core.cancelQuestion(this.core.bearer(req),id); }
  @Post('admin/scheduler') scheduler(@Req() req:SessionRequest,@Body() body:SchedulerDto) { return this.core.setScheduler(this.core.bearer(req),body.interval,body.paused); }
  @Post('admin/scheduler/next') scheduleNext(@Req() req:SessionRequest,@Body() body:ScheduleNextDto) { return this.core.scheduleNext(this.core.bearer(req),body.interval); }
  @Put('admin/scoring') scoring(@Req() req:SessionRequest,@Body() body:WeightsDto) { return this.core.saveScoring(this.core.bearer(req),body); }
  @Put('admin/prompts') prompts(@Req() req:SessionRequest,@Body() body:PromptDto) { return this.core.savePrompts(this.core.bearer(req),body); }
  @Post('admin/answers/:id/retry') retry(@Req() req:SessionRequest,@Param('id') id:string) { return this.core.retryEvaluation(this.core.bearer(req),id); }
  @Post('admin/round/:action') round(@Req() req: SessionRequest) {
    const action = req.params?.action;
    if (!['start','pause','resume','end'].includes(action ?? '')) throw new HttpException('Invalid round operation', HttpStatus.BAD_REQUEST);
    return this.core.roundAction(this.core.bearer(req), action!);
  }
}
