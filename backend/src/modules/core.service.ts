import { Injectable, UnauthorizedException, ForbiddenException, ServiceUnavailableException, BadRequestException } from '@nestjs/common';
import { createClient, SupabaseClient } from '@supabase/supabase-js';

export interface SessionRequest { headers: { authorization?: string }; params?: Record<string,string>; }
type AnswerDto = { questionId: string; body: string; idempotencyKey: string };
type QuestionDto = { title: string; body: string; scope: string };

@Injectable()
export class CoreService {
  private readonly admin?: SupabaseClient;
  private readonly public?: SupabaseClient;
  constructor() {
    const url = process.env.SUPABASE_URL; const anon = process.env.SUPABASE_ANON_KEY; const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (url && anon) this.public = createClient(url, anon, { auth: { persistSession: false } });
    if (url && key) this.admin = createClient(url, key, { auth: { persistSession: false } });
  }
  bearer(req: SessionRequest) { const token = req.headers.authorization?.replace(/^Bearer\s+/i, ''); if (!token) throw new UnauthorizedException(); return token; }
  private clients() { if (!this.admin || !this.public) throw new ServiceUnavailableException('Supabase is not configured'); return { admin: this.admin, public: this.public }; }
  // RPC calls carry the verified user's JWT so SECURITY DEFINER routines can enforce auth.uid().
  private userClient(token: string) { const { public: client } = this.clients(); return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } }); }
  private async identity(token: string) {
    const { public: client } = this.clients(); const { data, error } = await client.auth.getUser(token);
    if (error || !data.user) throw new UnauthorizedException('Invalid or expired session');
    const { data: profile, error: e } = await this.admin!.from('profiles').select('id,role,team_id').eq('id', data.user.id).single();
    if (e || !profile) throw new ForbiddenException('Profile is not provisioned'); return { user: data.user, profile };
  }
  async login(loginId: string, password: string) {
    const { public: client } = this.clients(); const { data, error } = await client.auth.signInWithPassword({ email: loginId, password });
    if (error || !data.session) throw new UnauthorizedException('Invalid login credentials');
    const { data: profile, error: e } = await this.admin!.from('profiles').select('role,team_id,display_name').eq('id', data.user.id).single();
    if (e || !profile) throw new ForbiddenException('Account is not provisioned by an organizer');
    return { accessToken: data.session.access_token, refreshToken: data.session.refresh_token, profile };
  }
  async teamState(token: string) {
    const { profile } = await this.identity(token); if (profile.role !== 'TEAM' || !profile.team_id) throw new ForbiddenException();
    const { data, error } = await this.userClient(token).rpc('team_current_state', { p_team_id: profile.team_id });
    if (error) throw new ServiceUnavailableException('Could not load team state'); return data;
  }
  async submitAnswer(token: string, dto: AnswerDto) {
    const { profile } = await this.identity(token); if (profile.role !== 'TEAM' || !profile.team_id) throw new ForbiddenException();
    const { data, error } = await this.userClient(token).rpc('submit_team_answer', { p_team_id: profile.team_id, p_question_id: dto.questionId, p_body: dto.body.trim(), p_idempotency_key: dto.idempotencyKey });
    if (error) throw new BadRequestException(error.message); return data;
  }
  async adminOverview(token: string) {
    const { profile } = await this.identity(token); if (profile.role !== 'ORGANIZER') throw new ForbiddenException();
    const { data, error } = await this.userClient(token).rpc('admin_round_overview'); if (error) throw new ServiceUnavailableException(error.message); return data;
  }
  async createQuestion(token: string, dto: QuestionDto) {
    const { profile } = await this.identity(token); if (profile.role !== 'ORGANIZER') throw new ForbiddenException();
    const { data, error } = await this.userClient(token).rpc('organizer_create_question', { p_title: dto.title, p_body: dto.body, p_scope: dto.scope, p_actor_id: profile.id });
    if (error) throw new BadRequestException(error.message); return data;
  }
  async roundAction(token: string, action: string) {
    const { profile } = await this.identity(token); if (profile.role !== 'ORGANIZER') throw new ForbiddenException();
    const { data, error } = await this.userClient(token).rpc('organizer_round_action', { p_action: action, p_actor_id: profile.id });
    if (error) throw new BadRequestException(error.message); return data;
  }
}
