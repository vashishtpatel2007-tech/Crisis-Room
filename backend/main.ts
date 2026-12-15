import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from './app.module';
import { assertProductionCredentials, loadRound1Config } from './round1/round1.config';

async function main() {
  const demo = process.argv.includes('--demo') && process.env.NODE_ENV !== 'production';
  const credentials = assertProductionCredentials(demo);
  const config = loadRound1Config({ demo });

  const app = await NestFactory.create<NestExpressApplication>(
    AppModule.register({
      demo,
      organizerKey: credentials.organizerKey,
      sessionSecret: credentials.sessionSecret,
      config,
    })
  );

  if (process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true') {
    app.set('trust proxy', 1);
  }

  const dir = resolve('dist/web');
  if (existsSync(resolve(dir, 'index.html'))) {
    app.useStaticAssets(dir);
    const express = app.getHttpAdapter().getInstance();
    const routes = demo
      ? ['/', '/waiting', '/hunt', '/completed', '/leaderboard', '/admin', '/demo']
      : ['/', '/waiting', '/hunt', '/completed', '/leaderboard', '/admin'];
    for (const route of routes) {
      express.get(route, (_req: unknown, res: { sendFile: (path: string) => void }) =>
        res.sendFile(resolve(dir, 'index.html'))
      );
    }
  }

  await app.listen(Number(process.env.PORT || 3000), demo ? '127.0.0.1' : '0.0.0.0');
}

void main();
