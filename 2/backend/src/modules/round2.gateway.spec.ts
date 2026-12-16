import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AddressInfo } from 'node:net';
import { io, Socket } from 'socket.io-client';
import { CoreService } from './core.service';
import { Round2Gateway } from './round2.gateway';

const profiles = {
  organizer: { role: 'ORGANIZER', team_id: null },
  atlas: { role: 'TEAM', team_id: 'atlas' },
  beacon: { role: 'TEAM', team_id: 'beacon' },
};

@Module({
  providers: [Round2Gateway, { provide: CoreService, useValue: {
    async identity(token: keyof typeof profiles) {
      if (!(token in profiles)) throw new Error('Session expired');
      return { profile: profiles[token] };
    },
  } }],
})
class GatewayTestModule {}

function nextEvent(socket: Socket, event: string) {
  return new Promise(resolve => socket.once(event, resolve));
}

it('delivers crisis notifications to the affected team and organizers only', async () => {
  const app = await NestFactory.create(GatewayTestModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  const port = (app.getHttpServer().address() as AddressInfo).port;
  const clients = Object.keys(profiles).map(token => io(`http://127.0.0.1:${port}`, {
    path: '/round2/socket.io', transports: ['polling'], auth: { token }, autoConnect: false,
  }));
  try {
    await Promise.all(clients.map(client => {
      const connected = nextEvent(client, 'connect');
      client.connect();
      return connected;
    }));
    const [organizer, atlas, beacon] = clients;
    const wrongDomain = jest.fn();
    beacon.on('round2:changed', wrongDomain);
    const delivered = Promise.all([nextEvent(organizer, 'round2:changed'), nextEvent(atlas, 'round2:changed')]);
    const gateway = app.get(Round2Gateway);
    gateway.changed(['atlas']);
    await delivered;
    // A second targeted event acts as a delivery barrier for Beacon's connection.
    const barrier = nextEvent(beacon, 'round2:changed');
    gateway.changed(['beacon']);
    await barrier;
    expect(wrongDomain).toHaveBeenCalledTimes(1);
  } finally {
    clients.forEach(client => client.disconnect());
    await app.close();
  }
});

it('offers the projector public standings refresh signals without exposing the private namespace', async () => {
  const app = await NestFactory.create(GatewayTestModule, { logger: false });
  await app.listen(0, '127.0.0.1');
  const port = (app.getHttpServer().address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  const options = { path: '/round2/socket.io', transports: ['polling'], autoConnect: false };
  const projector = io(origin + '/event-display', options);
  const anonymous = io(origin, options);
  const privateUpdate = jest.fn();
  projector.on('round2:changed', privateUpdate);
  try {
    const connected = nextEvent(projector, 'connect');
    const denied = nextEvent(anonymous, 'connect_error');
    projector.connect();
    anonymous.connect();
    await connected;
    await expect(denied).resolves.toMatchObject({ message: 'Sign in to Round 2' });
    const refresh = new Promise<unknown[]>(resolve => projector.once('hunt:changed', (...payload) => resolve(payload)));
    const gateway = app.get(Round2Gateway);
    gateway.changed();
    const standings = new Promise<unknown[]>(resolve => projector.once('round2:standings-changed', (...payload) => resolve(payload)));
    gateway.huntChanged();
    gateway.standingsChanged();
    await expect(refresh).resolves.toEqual([]);
    await expect(standings).resolves.toEqual([]);
    expect(privateUpdate).not.toHaveBeenCalled();
  } finally {
    projector.disconnect();
    anonymous.disconnect();
    await app.close();
  }
});
