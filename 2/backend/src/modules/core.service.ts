import { Injectable, UnauthorizedException, ForbiddenException, NotFoundException, ConflictException, ServiceUnavailableException, BadRequestException } from '@nestjs/common';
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
  bearer(req: SessionRequest) {
    const token = req.headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) throw new UnauthorizedException();
    return token;
  }
  get configured() { return !!this.admin && !!this.public; }
  serviceClient() { return this.clients().admin; }

  async organizer(token: string) {
    const identity = await this.identity(token);
    if (identity.profile.role !== 'ORGANIZER') throw new ForbiddenException();
    return identity;
  }

  async release(domainId?: string) {
    const { data, error } = await this.serviceClient().rpc('round2_release', {
      p_domain: domainId ?? null, p_force: !!domainId,
    });
    if (error) throw new ServiceUnavailableException(error.message);
    return (data ?? []) as string[];
  }

  async eventProgress() {
    const { data, error } = await this.clients().public.rpc('event_progress');
    if (error) throw new ServiceUnavailableException('Event status is unavailable');
    return data;
  }

  async publicResults() {
    const db = this.serviceClient();
    const { data: round, error } = await db.from('rounds').select('id,status,show_xp')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw new ServiceUnavailableException(error.message);
    const teams = round?.status === 'ENDED' ? (await this.finalXp(round.id)).teams
      : round?.show_xp ? await this.roster() : [];
    return { status: round?.status ?? 'DRAFT', teams };
  }

  async handoff(token: string) {
    await this.organizer(token);
    const { data, error } = await this.serviceClient().from('rounds').select('id,status')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw new ServiceUnavailableException(error.message);
    if (data?.status !== 'ENDED') throw new BadRequestException('End Round 2 before starting Round 3');
    return this.finalXp(data.id);
  }

  private async finalXp(roundId: string) {
    const db = this.serviceClient();
    const [snapshot, teams] = await Promise.all([
      db.from('round2_xp_snapshots').select('round_id').eq('round_id', roundId).maybeSingle(),
      db.from('round2_xp_snapshot_teams').select('team_id,name,xp').eq('round_id', roundId)
        .order('xp', { ascending: false }).order('name').order('team_id'),
    ]);
    if (snapshot.error || !snapshot.data || teams.error) throw new ServiceUnavailableException('Final Round 2 XP snapshot is unavailable');
    return { snapshotId: snapshot.data.round_id, teams: (teams.data ?? [])
      .map(team => ({ teamId: team.team_id, name: team.name, round2Xp: Number(team.xp) })) };
  }

  private async roster() {
    const db = this.serviceClient();
    const [teams, xp] = await Promise.all([
      db.from('teams').select('id,name').is('archived_at', null),
      db.from('team_xp').select('team_id,total_xp'),
    ]);
    if (teams.error || xp.error) throw new ServiceUnavailableException('Could not load Round 2 scores');
    const byTeam = new Map((xp.data ?? []).map(row => [row.team_id, Number(row.total_xp)]));
    return (teams.data ?? []).map(team => ({ teamId: team.id, name: team.name, round2Xp: byTeam.get(team.id) ?? 0 }))
      .sort((a,b) => b.round2Xp - a.round2Xp || a.name.localeCompare(b.name));
  }

  async retry(token: string, answerId: string) {
    await this.organizer(token);
    const { data, error } = await this.serviceClient().from('answers').update({ evaluation_status: 'PENDING' })
      .eq('id', answerId).eq('evaluation_status', 'FAILED').select('id').maybeSingle();
    if (error || !data) throw new BadRequestException('No failed evaluation to retry');
  }

  async saveSettings(token: string, settings: { interval: number; limit: number; showXp: boolean; weights: { creativity: number; accuracy: number; conciseness: number }; generationPrompt: string; scoringPrompt: string }) {
    await this.organizer(token);
    const weights = settings.weights;
    const sum = weights.creativity + weights.accuracy + weights.conciseness;
    if (!Number.isFinite(sum) || sum <= 0) throw new BadRequestException('Enter a positive scoring weight');
    const { error } = await this.userClient(token).rpc('round2_save_settings', {
      p_interval: settings.interval, p_limit: settings.limit, p_show: settings.showXp,
      p_weights: { creativity: weights.creativity/sum, accuracy: weights.accuracy/sum, conciseness: weights.conciseness/sum },
      p_generation: settings.generationPrompt, p_scoring: settings.scoringPrompt,
    });
    if (error) throw new BadRequestException(error.message);
  }

  async huntResource(token: string, position: number) {
    const { profile } = await this.identity(token);
    if (profile.role !== 'TEAM' || !profile.team_id) throw new ForbiddenException('A team account is required');
    const db = this.serviceClient();
    const { data: key, error } = await db.rpc('hunt_resource_key', { p_team: profile.team_id, p_position: position });
    if (error) throw new ServiceUnavailableException('Clue resource lookup failed');
    if (typeof key !== 'string' || !key) throw new NotFoundException('No download for the current clue');
    const { data: signed, error: storageError } = await db.storage.from('crisis-round1-resources')
      .createSignedUrl(key, 60, { download: true });
    if (storageError || !signed?.signedUrl) throw new ServiceUnavailableException('Clue resource is not available');
    return { url: signed.signedUrl };
  }

  async hunt(token: string | undefined, operation: 'overview' | 'current' | 'submit' | 'admin', args = {}) {
    const client = token ? this.userClient(token) : this.clients().public;
    const { data, error } = await client.rpc('hunt_' + operation, args);
    if (error) throw new BadRequestException(error.message);
    return data;
  }

  async saveDomain(token: string, name: string) {
    await this.organizer(token);
    if (!name.trim()) throw new BadRequestException('Enter a domain name');
    const { error } = await this.serviceClient().from('domains').upsert({ name: name.trim() }, { onConflict: 'name' });
    if (error) throw new BadRequestException(error.message);
  }

  async provisionTeamAccount(token: string, input: { teamId: string; email: string; password: string }) {
    const organizer = await this.organizer(token);
    const db = this.serviceClient();
    const { data: team, error: lookupError } = await db.from('teams').select('id,name')
      .eq('id', input.teamId).is('archived_at', null).maybeSingle();
    if (lookupError) throw new ServiceUnavailableException('Could not verify the event roster');
    if (!team) throw new NotFoundException('This team is not on the active roster');
    const { data, error } = await db.auth.admin.createUser({
      email: input.email.toLowerCase(),
      password: input.password,
      email_confirm: true,
      app_metadata: { crisis_team_id: team.id, crisis_organizer_id: organizer.profile.id },
    });
    if (error?.code === 'email_exists' || error?.code === 'user_already_exists') {
      throw new ConflictException('That email already has an account');
    }
    if (error?.code === 'weak_password') throw new BadRequestException('Choose a stronger password');
    if (error || !data.user) throw new ServiceUnavailableException('Could not create the team account');
    return { teamId: team.id, teamName: team.name, email: data.user.email };
  }

  async saveTeam(token: string, data: { name: string; domainId: string; background: string; updates: string; caseStudy: string }) {
    await this.organizer(token);
    const { error } = await this.userClient(token).rpc('round2_save_team', {
      p_name: data.name.trim(), p_domain: data.domainId, p_background: data.background,
      p_updates: data.updates, p_case: data.caseStudy,
    });
    if (error) throw new BadRequestException(error.message);
  }
  private clients() { if (!this.admin || !this.public) throw new ServiceUnavailableException('Supabase is not configured'); return { admin: this.admin, public: this.public }; }
  // RPC calls carry the verified user's JWT so SECURITY DEFINER routines can enforce auth.uid().
  private userClient(token: string) { this.clients(); return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } }); }
  async identity(token: string) {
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
    const db = this.serviceClient();
    const [overview, domains, config, prompts, failed] = await Promise.all([
      this.userClient(token).rpc('admin_round_overview'),
      db.from('domains').select('id,name').is('archived_at', null).order('name'),
      db.from('scoring_configs').select('creativity,accuracy,conciseness').order('created_at', { ascending: false }).limit(1).maybeSingle(),
      db.from('ai_prompt_configs').select('generation_prompt,scoring_prompt').eq('scope','GLOBAL').order('updated_at', { ascending: false }).limit(1).maybeSingle(),
      db.from('answers').select('id,team_id').eq('evaluation_status','FAILED'),
    ]);
    if (overview.error || domains.error || config.error || prompts.error || failed.error) throw new ServiceUnavailableException('Could not load organizer dashboard');
    const state = overview.data;
    let leaderboard = state.leaderboard;
    if (state.round?.status === 'ENDED') {
      const { teams } = await this.finalXp(state.round.id);
      const domainsByTeam = new Map((leaderboard as { id: string; domain: string | null }[])
        .map(team => [team.id, team.domain]));
      leaderboard = teams.map(team => ({ id: team.teamId, name: team.name, total_xp: team.round2Xp,
        domain: domainsByTeam.get(team.teamId) ?? null }));
    }
    return { ...state, leaderboard, domains: domains.data, weights: config.data, prompts: prompts.data, failed: failed.data,
      aiConfigured: !!process.env.LLM_API_KEY && !!process.env.LLM_MODEL };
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
