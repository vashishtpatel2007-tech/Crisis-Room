import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnvironment } from './env';
import { CoreController } from './core.controller';
import { CoreService } from './core.service';

@Module({ imports: [ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment })], controllers: [CoreController], providers: [CoreService] })
export class AppModule {}
