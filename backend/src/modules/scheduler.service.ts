import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { LiveGateway } from './live.gateway';

/** Polls PostgreSQL for persisted due questions; restart/reconnect does not lose scheduled work. */
@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger=new Logger(SchedulerService.name);
  private readonly db?:SupabaseClient;
  private timer?:NodeJS.Timeout;
  private running=false;
  constructor(private readonly live:LiveGateway) {
    if(process.env.SUPABASE_URL&&process.env.SUPABASE_SERVICE_ROLE_KEY) this.db=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}});
  }
  onModuleInit(){if(this.db){void this.tick();this.timer=setInterval(()=>void this.tick(),Math.max(1000,Number(process.env.QUESTION_SCHEDULER_POLL_MS||5000)));}}
  onModuleDestroy(){if(this.timer)clearInterval(this.timer);}
  private async tick(){if(!this.db||this.running)return;this.running=true;try{const {data,error}=await this.db.rpc('release_due_questions');if(error)throw error;for(const item of (data??[]) as Array<{team_id:string;question_id:string;title:string}>){this.live.team(item.team_id,'question:new',item);this.live.team(item.team_id,'notification:new',{type:'question',message:'A new crisis question is ready'});} }catch(e){this.logger.error(`Question scheduler failed: ${String(e)}`);}finally{this.running=false;}}
}
