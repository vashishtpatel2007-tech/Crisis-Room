import { Logger } from '@nestjs/common';
import { OnGatewayConnection, OnGatewayDisconnect, SubscribeMessage, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { Server, Socket } from 'socket.io';

/** Socket rooms are derived from a verified Supabase profile; clients cannot select team rooms. */
@WebSocketGateway({ cors: { origin: process.env.FRONTEND_URL?.split(',') ?? ['http://localhost:5173'], credentials: true } })
export class LiveGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server!: Server;
  private readonly logger = new Logger(LiveGateway.name);
  private readonly auth?: SupabaseClient;
  private readonly admin?: SupabaseClient;
  constructor() {
    const url=process.env.SUPABASE_URL, anon=process.env.SUPABASE_ANON_KEY, key=process.env.SUPABASE_SERVICE_ROLE_KEY;
    if(url&&anon) this.auth=createClient(url,anon,{auth:{persistSession:false}});
    if(url&&key) this.admin=createClient(url,key,{auth:{persistSession:false}});
  }
  async handleConnection(client:Socket) {
    try {
      const token=String(client.handshake.auth?.token??client.handshake.headers.authorization??'').replace(/^Bearer\s+/i,'');
      if(!token||!this.auth||!this.admin) throw new Error('Authentication required');
      const {data,error}=await this.auth.auth.getUser(token); if(error||!data.user) throw new Error('Invalid session');
      const {data:profile,error:profileError}=await this.admin.from('profiles').select('role,team_id').eq('id',data.user.id).single();
      if(profileError||!profile) throw new Error('Profile unavailable');
      client.data.role=profile.role; client.data.teamId=profile.team_id;client.data.token=token;client.data.userId=data.user.id;
      await client.join(profile.role==='ORGANIZER'?'organizers':`team:${profile.team_id}`);
      client.emit('session:ready',{role:profile.role});
      if(profile.role==='TEAM') {
        const viewer=createClient(process.env.SUPABASE_URL!,process.env.SUPABASE_ANON_KEY!,{global:{headers:{Authorization:`Bearer ${token}`}},auth:{persistSession:false}});
        const {data:state}=await viewer.rpc('team_current_state',{p_team_id:profile.team_id});
        client.emit('state:sync',state);
      }
    } catch(error) { this.logger.warn(`Socket rejected: ${String(error)}`); client.disconnect(true); }
  }
  handleDisconnect(client:Socket) { this.logger.debug(`Socket disconnected: ${client.id}`); }
  @SubscribeMessage('team:join')
  async joinOwnTeam(client:Socket) {
    if(client.data.role!=='TEAM'||!client.data.teamId)return {ok:false,error:'Team socket access required'};
    await client.join(`team:${client.data.teamId}`);
    const viewer=createClient(process.env.SUPABASE_URL!,process.env.SUPABASE_ANON_KEY!,{global:{headers:{Authorization:`Bearer ${client.data.token}`}},auth:{persistSession:false}});
    const {data,error}=await viewer.rpc('team_current_state',{p_team_id:client.data.teamId});if(error)return {ok:false,error:'Could not synchronize team state'};
    client.emit('state:sync',data);return {ok:true};
  }
  @SubscribeMessage('team:leave')
  async leaveOwnTeam(client:Socket) { if(client.data.role==='TEAM'&&client.data.teamId)await client.leave(`team:${client.data.teamId}`);return {ok:true}; }
  @SubscribeMessage('question:submit')
  async submitAnswer(client:Socket,payload:{questionId?:string;body?:string;idempotencyKey?:string}) {
    if(client.data.role!=='TEAM'||!client.data.teamId)return {ok:false,error:'Team socket access required'};
    const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if(!payload||!uuid.test(payload.questionId??'')||!uuid.test(payload.idempotencyKey??'')||typeof payload.body!=='string'||!payload.body.trim()||payload.body.length>4000)return {ok:false,error:'Invalid answer payload'};
    const viewer=createClient(process.env.SUPABASE_URL!,process.env.SUPABASE_ANON_KEY!,{global:{headers:{Authorization:`Bearer ${client.data.token}`}},auth:{persistSession:false}});
    const {data,error}=await viewer.rpc('submit_team_answer',{p_team_id:client.data.teamId,p_question_id:payload.questionId,p_body:payload.body.trim(),p_idempotency_key:payload.idempotencyKey});
    if(error)return {ok:false,error:error.message};this.team(client.data.teamId,'answer:submitted',{questionId:payload.questionId,submittedAt:new Date().toISOString()});return {ok:true,data};
  }
  team(teamId:string,event:string,payload:unknown) { this.server?.to(`team:${teamId}`).emit(event,payload); this.server?.to('organizers').emit(event,payload); }
  organizers(event:string,payload:unknown) { this.server?.to('organizers').emit(event,payload); }
  everyone(event:string,payload:unknown) { this.server?.emit(event,payload); }
}
