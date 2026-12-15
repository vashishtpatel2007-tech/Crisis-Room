import { resolve } from 'node:path';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from './env';
import { CoreController } from './core.controller';
import { CoreService } from './core.service';

import { AiService } from './ai.service';
import { LlmClient } from './llm.client';
import { Round2Gateway } from './round2.gateway';

@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: resolve(__dirname, '../../../.env'), validate: validateEnvironment })], controllers: [CoreController], providers: [CoreService, AiService, LlmClient, Round2Gateway] })
export class AppModule {}
