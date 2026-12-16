import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { validateEnvironment } from './env';
import { CoreController } from './core.controller';
import { CoreService } from './core.service';
import { LlmClient } from './llm.client';
import { ScoringService } from './ai.service';
import { QuestionGenService } from './question-gen.service';
import { LiveGateway } from './live.gateway';
import { SchedulerService } from './scheduler.service';

@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment, envFilePath: ['.env', '../.env'] }),ThrottlerModule.forRoot([{ttl:60_000,limit:1000}])], controllers: [CoreController], providers: [CoreService, LlmClient, ScoringService, QuestionGenService, LiveGateway, SchedulerService,{provide:APP_GUARD,useClass:ThrottlerGuard}] })
export class AppModule {}
