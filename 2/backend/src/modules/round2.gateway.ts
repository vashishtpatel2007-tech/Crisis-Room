import { WebSocketGateway, WebSocketServer, OnGatewayInit } from '@nestjs/websockets';
import { ClientRequest, get } from 'node:http';
import { Server } from 'socket.io';
import { CoreService } from './core.service';

@WebSocketGateway({ path: '/round2/socket.io', transports: ['polling', 'websocket'] })
export class Round2Gateway implements OnGatewayInit {
  @WebSocketServer() server?: Server;

  private stream?: ClientRequest;
  private reconnect?: NodeJS.Timeout;
  private stopped = false;

  constructor(private readonly core: CoreService) {}

  afterInit(server: Server) {
    // The display namespace receives refresh signals. Standings still come from the published API.
    server.of('/event-display');
    if (process.env.EVENT_PORT) this.listenForBids(Number(process.env.EVENT_PORT));
    server.use(async (socket, next) => {
      try {
        const token = socket.handshake.auth.token;
        if (typeof token !== 'string') return next(new Error('Sign in to Round 2'));
        const { profile } = await this.core.identity(token);
        const room = profile.role === 'ORGANIZER' ? 'organizers' : `team:${profile.team_id}`;
        await socket.join(room);
        next();
      } catch {
        next(new Error('Round 2 session unavailable'));
      }
    });
  }

  // One local subscription per Nest process. Clients refetch their own authorized view.
  private listenForBids(port: number) {
    const retry = () => {
      if (this.stopped || this.reconnect) return;
      this.reconnect = setTimeout(() => {
        this.reconnect = undefined;
        this.listenForBids(port);
      }, 1000);
    };
    this.stream = get({ hostname: '127.0.0.1', port, path: '/api/round/events' }, response => {
      response.on('close', retry);
      response.on('error', retry);
      if (response.statusCode !== 200) { response.resume(); return; }
      const changed = () => this.server?.of('/event-display').emit('round3:changed');
      changed();
      let pending = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) if (line.trim() === 'event: round-changed') changed();
      });
    });
    this.stream.on('error', retry);
    this.stream.setTimeout(35000, () => this.stream?.destroy());
  }

  onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.reconnect);
    this.stream?.destroy();
  }

  huntChanged() {
    this.server?.of('/event-display').emit('hunt:changed');
  }

  standingsChanged() {
    this.server?.of('/event-display').emit('round2:standings-changed');
  }

  changed(teamIds?: string[]) {
    if (!teamIds) return this.server?.emit('round2:changed');
    this.server?.to(['organizers', ...teamIds.map(id => `team:${id}`)]).emit('round2:changed');
  }
}
