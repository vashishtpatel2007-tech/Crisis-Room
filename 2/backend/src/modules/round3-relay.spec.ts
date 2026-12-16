import { createServer, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { AddressInfo } from 'node:net';
import { Round2Gateway } from './round2.gateway';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CoreService } from './core.service';
import { io } from 'socket.io-client';

@Module({ providers: [Round2Gateway, { provide: CoreService, useValue: {} }] })
class TestModule {}

it('relays committed pitch changes through Socket.IO with no private data', async () => {
  let stream: ServerResponse | undefined;
  const upstream = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write(': connected\n\n');
    stream = response;
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const original = process.env.EVENT_PORT;
  process.env.EVENT_PORT = String((upstream.address() as AddressInfo).port);
  const app = await NestFactory.create(TestModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  const port = (app.getHttpServer().address() as AddressInfo).port;
  const client = io(`http://127.0.0.1:${port}/event-display`, { transports: ['polling'], path: '/round2/socket.io' });
  try {
    await new Promise<void>(resolve => client.once('connect', resolve));
    const event = new Promise(resolve => client.once('round3:changed', (...args) => resolve(args)));
    stream!.write('event: round-');
    stream!.write('changed\ndata: private\n\n');
    await expect(event).resolves.toEqual([]);
  } finally {
    client.disconnect();
    await app.close();
    upstream.close();
    if (original === undefined) delete process.env.EVENT_PORT;
    else process.env.EVENT_PORT = original;
  }
});
