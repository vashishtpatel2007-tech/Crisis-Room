import { type DynamicModule, Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Round1Config } from '../round1/round1.types';
import { RunStore } from './run-store';

export interface DatabaseModuleOptions {
  config: Round1Config;
  dbPath?: string;
}

@Global()
@Module({})
export class DatabaseModule implements OnModuleDestroy {
  constructor(@Inject(RunStore) private readonly store: RunStore) {}

  onModuleDestroy(): void {
    try {
      this.store.close();
    } catch {}
  }

  static register(options: DatabaseModuleOptions): DynamicModule {
    return {
      module: DatabaseModule,
      providers: [
        {
          provide: RunStore,
          useFactory: () => {
            const path = options.dbPath ?? (process.env.RUN_DB || 'data/runs.sqlite');
            if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
            const store = new RunStore(path);
            store.seedCompetition(
              options.config.teams.map((team) => ({
                id: team.id,
                name: team.name,
                totalClues: options.config.clues.length,
              })),
              options.config.clues,
              options.config.resourcesBaseDir
            );
            return store;
          },
        },
      ],
      exports: [RunStore],
    };
  }
}
