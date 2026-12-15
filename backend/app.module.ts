import { type DynamicModule, Global, Module } from '@nestjs/common';
import type { Socket } from 'socket.io';
import { DatabaseModule } from './database/database.module';
import { RunStore } from './database/run-store';
import { DEMO_ORGANIZER_KEY, DemoController } from './demo/demo.module';
import { HealthController } from './health.controller';
import { LeaderboardController } from './leaderboard/leaderboard.controller';
import { LEADERBOARD_SOURCE, LeaderboardGateway } from './leaderboard/leaderboard.gateway';
import { equalOrganizerKey, httpOrganizerAllowed } from './organizer-auth';
import { Round1Module } from './round1/round1.module';
import type { Round1Config } from './round1/round1.types';

export interface AppModuleOptions {
  demo: boolean;
  organizerKey: string;
  sessionSecret: string;
  config: Round1Config;
}

@Global()
@Module({})
class CoreModule {
  static register(options: AppModuleOptions): DynamicModule {
    return {
      module: CoreModule,
      providers: [
        LeaderboardGateway,
        {
          provide: LEADERBOARD_SOURCE,
          inject: [RunStore],
          useFactory: (store: RunStore) => ({
            readRuns: async () => store.readRuns(),
            canView: async (socket: Socket) =>
              equalOrganizerKey(socket.handshake.auth?.token, options.organizerKey),
            canViewHttp: async (req: unknown) =>
              httpOrganizerAllowed(req, options.organizerKey),
          }),
        },
        ...(options.demo
          ? [{ provide: DEMO_ORGANIZER_KEY, useValue: options.organizerKey }]
          : []),
      ],
      exports: options.demo
        ? [LeaderboardGateway, LEADERBOARD_SOURCE, DEMO_ORGANIZER_KEY]
        : [LeaderboardGateway, LEADERBOARD_SOURCE],
    };
  }
}

@Module({})
export class AppModule {
  static register(options: AppModuleOptions): DynamicModule {
    const db = DatabaseModule.register({ config: options.config });
    const core = CoreModule.register(options);
    return {
      module: AppModule,
      imports: [
        db,
        core,
        Round1Module.register({
          teams: options.config.teams,
          resourcesBaseDir: options.config.resourcesBaseDir,
          sessionSecret: options.sessionSecret,
          secureCookies: !options.demo,
          demo: options.demo,
          imports: [db, core],
        }),
      ],
      controllers: options.demo
        ? [HealthController, LeaderboardController, DemoController]
        : [HealthController, LeaderboardController],
    };
  }
}
