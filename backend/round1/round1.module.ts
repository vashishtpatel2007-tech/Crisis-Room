import { type DynamicModule, Module, type ModuleMetadata } from '@nestjs/common';
import { ROUND1_SECURE_COOKIES, Round1Controller } from './round1.controller';
import {
  ROUND1_DEMO,
  ROUND1_RESOURCES_DIR,
  ROUND1_SESSION_SECRET,
  ROUND1_TEAMS,
  Round1Service,
} from './round1.service';
import type { TeamConfig } from './round1.types';

export interface Round1ModuleOptions {
  teams: readonly TeamConfig[];
  resourcesBaseDir?: string;
  sessionSecret: string;
  secureCookies?: boolean;
  demo?: boolean;
  imports?: ModuleMetadata['imports'];
}

@Module({})
export class Round1Module {
  static register(options: Round1ModuleOptions): DynamicModule {
    return {
      module: Round1Module,
      imports: options.imports ?? [],
      controllers: [Round1Controller],
      providers: [
        { provide: ROUND1_TEAMS, useValue: options.teams },
        { provide: ROUND1_RESOURCES_DIR, useValue: options.resourcesBaseDir },
        { provide: ROUND1_SESSION_SECRET, useValue: options.sessionSecret },
        { provide: ROUND1_SECURE_COOKIES, useValue: options.secureCookies },
        { provide: ROUND1_DEMO, useValue: Boolean(options.demo) },
        Round1Service,
      ],
      exports: [Round1Service],
    };
  }
}
