import { WebSocketGateway, WebSocketServer, OnGatewayInit } from '@nestjs/websockets';
import { Server } from 'socket.io';
import { CoreService } from './core.service';

@WebSocketGateway({ path: '/round2/socket.io', transports: ['polling'] })
export class Round2Gateway implements OnGatewayInit {
  @WebSocketServer() server?: Server;

  constructor(private readonly core: CoreService) {}

  afterInit(server: Server) {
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

  changed(teamIds?: string[]) {
    if (!teamIds) return this.server?.emit('round2:changed');
    this.server?.to(['organizers', ...teamIds.map(id => `team:${id}`)]).emit('round2:changed');
  }
}
