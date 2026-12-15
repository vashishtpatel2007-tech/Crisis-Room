import { Inject, Logger } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Namespace, Socket } from 'socket.io';
import { LEADERBOARD_EVENT, type TeamRun } from '../../shared/leaderboard-contract';
import { buildLeaderboard } from './rank';

// Bind this token in the host Nest module using the actual database and auth service.
export const LEADERBOARD_SOURCE = Symbol('LEADERBOARD_SOURCE');
export interface LeaderboardSource {
  readRuns(): Promise<TeamRun[]>;
  canView(socket: Socket): Promise<boolean>;
  canViewHttp(request: unknown): Promise<boolean>;
}

const VIEWERS = 'authorized-leaderboard-viewers';

@WebSocketGateway({ namespace: '/leaderboard' })
export class LeaderboardGateway implements OnGatewayConnection {
  @WebSocketServer() private namespace!: Namespace;
  private readonly logger = new Logger(LeaderboardGateway.name);
  private pending: Promise<void> = Promise.resolve();

  constructor(@Inject(LEADERBOARD_SOURCE) private readonly source: LeaderboardSource) {}

  async handleConnection(client: Socket): Promise<void> {
    try {
      if (!(await this.source.canView(client))) {
        client.disconnect(true);
        return;
      }
      await client.join(VIEWERS);
      // Initial state on connect/reconnect, serialized with all other broadcasts.
      await this.publish();
    } catch (error) {
      this.logger.error('Leaderboard connection failed', error instanceof Error ? error.stack : String(error));
      client.disconnect(true);
    }
  }

  // Invoke after a successful database commit, never on an incorrect answer.
  publish(): Promise<void> {
    const update = this.pending.then(async () => {
      const runs = await this.source.readRuns();
      this.namespace.to(VIEWERS).emit(LEADERBOARD_EVENT, buildLeaderboard(runs));
    });
    this.pending = update.catch((error: unknown) => {
      this.logger.error('Leaderboard broadcast failed', error instanceof Error ? error.stack : String(error));
    });
    return update;
  }
}
