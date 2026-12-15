import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { RunStore } from './database/run-store';

@Controller('api/health')
export class HealthController {
  constructor(@Inject(RunStore) private readonly store: RunStore) {}

  @Get()
  check() {
    try {
      this.store.getRoundState();
      return {
        status: 'ok',
        timestamp: new Date().toISOString(),
      };
    } catch {
      throw new ServiceUnavailableException({ status: 'error' });
    }
  }
}
