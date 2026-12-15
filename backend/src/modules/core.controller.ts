import { Body, Controller, Get, HttpException, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { CoreService, SessionRequest } from './core.service';

class SubmitAnswerDto { @IsUUID() questionId!: string; @IsString() @MinLength(1) @MaxLength(4000) body!: string; @IsUUID() idempotencyKey!: string; }
class CreateQuestionDto { @IsString() @MinLength(3) @MaxLength(160) title!: string; @IsString() @MinLength(10) @MaxLength(8000) body!: string; @IsString() scope!: string; }
class LoginDto { @IsString() @MinLength(3) loginId!: string; @IsString() @MinLength(1) password!: string; }

@Controller()
export class CoreController {
  constructor(private readonly core: CoreService) {}
  @Get('health') health() { return { status: 'ok', service: 'crisis-rooms-api' }; }
  @Post('auth/session') async login(@Body() body: LoginDto) { return this.core.login(body.loginId, body.password); }
  @Get('team/state') async teamState(@Req() req: SessionRequest) { return this.core.teamState(this.core.bearer(req)); }
  @Post('team/answers') async submit(@Req() req: SessionRequest, @Body() dto: SubmitAnswerDto) { return this.core.submitAnswer(this.core.bearer(req), dto); }
  @Get('admin/overview') async overview(@Req() req: SessionRequest) { return this.core.adminOverview(this.core.bearer(req)); }
  @Post('admin/questions') async createQuestion(@Req() req: SessionRequest, @Body() dto: CreateQuestionDto) { return this.core.createQuestion(this.core.bearer(req), dto); }
  @Post('admin/round/:action') async round(@Req() req: SessionRequest) {
    const action = req.params?.action;
    if (!['start','pause','resume','end'].includes(action ?? '')) throw new HttpException('Invalid round operation', HttpStatus.BAD_REQUEST);
    return this.core.roundAction(this.core.bearer(req), action!);
  }
}
