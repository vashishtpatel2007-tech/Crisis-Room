import { Injectable, UnauthorizedException, ForbiddenException, NotFoundException, ConflictException, ServiceUnavailableException, BadRequestException } from '@nestjs/common';
import { LlmClient } from './llm.client';
import { randomUUID } from 'node:crypto';
import { createClient, Session, SupabaseClient } from '@supabase/supabase-js';

export interface SessionRequest { headers: { authorization?: string }; params?: Record<string,string>; }
type AnswerDto = { questionId: string; body: string; idempotencyKey: string };
type QuestionDto = { title: string; body: string; scope: string; scheduledFor?: string };

export function loginEmail(login: string) {
  const id = login.trim().toLowerCase();
  if (id.includes('@')) return id;
  if (!/^[a-z0-9][a-z0-9_-]{2,31}$/.test(id)) throw new BadRequestException('Use an email or a 3–32 character team code');
  return id + '@teams.crisisroom.invalid';
}

type RegistrationChange =
  | { action: 'rename'; name: string }
  | { action: 'password'; password: string }
  | { action: 'delete' };

@Injectable()
export class CoreService {
  private readonly admin?: SupabaseClient;
  private readonly public?: SupabaseClient;
  constructor(private readonly llm: LlmClient = new LlmClient()) {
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

  async expireHunt() {
    const { data, error } = await this.serviceClient().rpc('hunt_expire');
    if (error) throw new ServiceUnavailableException('Could not check the Round 1 deadline');
    return data === true;
  }

  async eventProgress() {
    const { data, error } = await this.clients().public.rpc('event_progress');
    if (error) throw new ServiceUnavailableException('Event status is unavailable');
    return data;
  }

  async publicResults() {
    const db = this.serviceClient();
    const { data: round, error } = await db.from('rounds').select('id,status,standings_published')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw new ServiceUnavailableException(error.message);
    const teams = !round?.standings_published ? [] : round.status === 'ENDED'
      ? (await this.finalXp(round.id)).teams : await this.roster();
    return { status: round?.status ?? 'DRAFT', published: round?.standings_published ?? false, teams };
  }

  async publishRoundTwo(token: string, published: boolean) {
    await this.organizer(token);
    const { error } = await this.userClient(token).rpc('round2_publish_standings', { p_published: published });
    if (error) throw new BadRequestException(error.message);
    return { published };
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

  async huntSetup(token: string) {
    await this.organizer(token);
    const db = this.serviceClient();
    const [teams, profiles, members, domains, cases] = await Promise.all([
      db.from('teams').select('id,name,domain_id').is('archived_at', null).order('name'),
      db.from('profiles').select('id,team_id').eq('role', 'TEAM'),
      db.from('team_members').select('team_id,user_id'),
      db.from('domains').select('id').is('archived_at', null),
      db.from('business_contexts').select('team_id,background,updates,case_studies'),
    ]);
    if ([teams, profiles, members, domains, cases].some(result => result.error || !result.data)) {
      throw new ServiceUnavailableException('Unable to verify the team roster');
    }
    const hasText = (items: unknown) => Array.isArray(items) && items.some(v => typeof v === 'string' && v.trim());
    const roster = teams.data!;
    return {
      count: roster.length,
      missingLogin: roster.filter(team => !profiles.data!.some(p => p.team_id === team.id &&
        members.data!.some(m => m.user_id === p.id && m.team_id === team.id))).map(t => t.name),
      missingDomain: roster.filter(team => !domains.data!.some(d => d.id === team.domain_id)).map(t => t.name),
      missingContext: roster.filter(team => !cases.data!.some(c => c.team_id === team.id &&
        c.background?.trim() && hasText(c.updates) && hasText(c.case_studies))).map(t => t.name),
      aiConfigured: this.llm.configured,
    };
  }

  async checkHuntResources(action: string, clues?: { resourceKey?: string; resourceUrl?: string }[]) {
    if (action !== 'configure' && action !== 'start') return;
    const db = this.serviceClient();
    let resources = (clues ?? []).map(c => ({ key: c.resourceKey, url: c.resourceUrl }));
    if (action === 'start') {
      const { data, error } = await db.from('hunt_clues').select('resource_key,resource_url');
      if (error) throw new ServiceUnavailableException('Could not check clue resources');
      resources = (data ?? []).map(c => ({ key: c.resource_key, url: c.resource_url }));
    }
    resources.forEach(({ key, url }, index) => {
      if (!!key?.trim() === !!url?.trim() || (url && !/^https?:\/\/[^\s]+$/i.test(url))) {
        throw new BadRequestException(`Clue ${index + 1} needs one resource key or HTTP download URL`);
      }
    });
    const keys = resources.map(c => c.key);
    const bucket = db.storage.from('crisis-round1-resources');
    await Promise.all([...new Set(keys)].filter((key): key is string => !!key).map(async key => {
      const { data } = await bucket.exists(key).catch(() => {
        throw new ServiceUnavailableException('Could not verify the private clue bundles');
      });
      if (!data) throw new BadRequestException('A private clue bundle is missing. Check the resource keys before starting Round 1.');
    }));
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

  async changeDomainBoard(token: string, change: {
    action: 'rename' | 'assign' | 'unassign'; domainId?: string; slot?: number; name?: string; teamId?: string;
  }) {
    await this.organizer(token);
    const { error } = await this.userClient(token).rpc('round2_domain_board_change', {
      p_action: change.action, p_domain: change.domainId ?? null, p_slot: change.slot ?? null,
      p_name: change.name ?? null, p_team: change.teamId ?? null,
    });
    if (error) throw new BadRequestException(error.message);
  }

  async registrationStatus(token: string) {
    await this.organizer(token);
    const { data, error } = await this.userClient(token).rpc('event_registration_status');
    if (error) throw new ServiceUnavailableException('Could not load event registration');
    return data as { open: boolean; teams: { id: string; name: string; position: number }[] };
  }

  async registerTeam(token: string, name: string, password: string) {
    const organizer = await this.organizer(token);
    const teamName = name.trim();
    if (!teamName || /[@\p{Cc}]/u.test(teamName) || Buffer.byteLength(password, 'utf8') > 72) {
      throw new BadRequestException('Enter a team name without @ and a password of up to 72 bytes');
    }
    const status = await this.registrationStatus(token);
    if (!status.open) throw new ConflictException('Registration is closed');
    if (status.teams.some(team => team.name.toLowerCase() === teamName.toLowerCase())) {
      throw new ConflictException('This team name is already registered');
    }
    const { data, error } = await this.serviceClient().auth.admin.createUser({
      email: `team-${randomUUID().replaceAll("-", "")}@teams.crisisroom.invalid`,
      password,
      email_confirm: true,
      app_metadata: { crisis_registration_name: teamName, crisis_organizer_id: organizer.profile.id },
    });
    if (error?.code === 'email_exists' || error?.code === 'user_already_exists') {
      throw new ConflictException('This team name is already registered');
    }
    if (error?.code === 'weak_password') throw new BadRequestException('Choose a stronger password');
    if (error || !data.user) {
      const current = await this.registrationStatus(token);
      if (!current.open) throw new ConflictException('Registration is closed');
      if (current.teams.some(team => team.name.toLowerCase() === teamName.toLowerCase())) {
        throw new ConflictException('This team name is already registered');
      }
      throw new ServiceUnavailableException('Registration could not be saved. Check the team name and the registration list before retrying.');
    }
    return { name: teamName };
  }

  async manageRegistration(token: string, teamId: string, change: RegistrationChange) {
    await this.organizer(token);
    if (change.action === 'password' && Buffer.byteLength(change.password, 'utf8') > 72) {
      throw new BadRequestException('Use a password of up to 72 bytes');
    }
    const { data, error } = await this.userClient(token).rpc('event_registration_manage', {
      p_team: teamId, p_action: change.action, p_name: change.action === 'rename' ? change.name : null,
    });
    if (error?.code === 'PT404') throw new NotFoundException(error.message);
    if (error?.code === 'PT409' || error?.code === '23505') throw new ConflictException(error.message);
    if (error?.code === '22023') throw new BadRequestException(error.message);
    if (error || !data) throw new ServiceUnavailableException('Could not update the registration');
    if (change.action === 'password') {
      const { error: authError } = await this.serviceClient().auth.admin.updateUserById(data.accountId, {
        password: change.password,
      });
      if (authError?.code === 'weak_password' || authError?.code === 'same_password') {
        throw new BadRequestException(authError.message);
      }
      if (authError?.status === 404) throw new NotFoundException('Team sign-in account was removed');
      if (authError) throw new ServiceUnavailableException('Could not reset the team password');
    }
    return { name: data.name as string };
  }

  async provisionTeamAccount(token: string, input: { teamId: string; email: string; password: string }) {
    const organizer = await this.organizer(token);
    const db = this.serviceClient();
    const { data: team, error: lookupError } = await db.from('teams').select('id,name')
      .eq('id', input.teamId).is('archived_at', null).maybeSingle();
    if (lookupError) throw new ServiceUnavailableException('Could not verify the event roster');
    if (!team) throw new NotFoundException('This team is not on the active roster');
    const { data, error } = await db.auth.admin.createUser({
      email: loginEmail(input.email),
      password: input.password,
      email_confirm: true,
      app_metadata: { crisis_team_id: team.id, crisis_organizer_id: organizer.profile.id },
    });
    if (error?.code === 'email_exists' || error?.code === 'user_already_exists') {
      throw new ConflictException('That email already has an account');
    }
    if (error?.code === 'weak_password') throw new BadRequestException('Choose a stronger password');
    if (error || !data.user) throw new ServiceUnavailableException('Could not create the team account');
    return { teamId: team.id, teamName: team.name, email: input.email.trim().toLowerCase() };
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
    if (e || !profile) throw new ForbiddenException('Profile is not provisioned');
    if (profile.role === 'TEAM') await this.requireTeamSession(token);
    return { user: data.user, profile };
  }
  private async requireTeamSession(token: string) {
    const { data, error } = await this.userClient(token).rpc('event_team_session');
    if (error) throw new ServiceUnavailableException('Could not verify team access');
    if (data === 'DISABLED') throw new UnauthorizedException('This team did not advance to Round 2');
    if (data !== 'OK') throw new UnauthorizedException('Sign in again for Round 2');
  }
  private async sessionResponse(session: Session) {
    const { data: profile, error } = await this.serviceClient().from('profiles')
      .select('role,team_id,display_name').eq('id', session.user.id).single();
    if (error || !profile) throw new ForbiddenException('Account is not provisioned by an organizer');
    if (profile.role === 'TEAM') await this.requireTeamSession(session.access_token);
    return { accessToken: session.access_token, refreshToken: session.refresh_token, expiresAt: session.expires_at, profile };
  }

  private authClient() {
    this.clients();
    return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
  }

  async login(loginId: string, password: string) {
    const id = loginId.trim();
    const auth = this.authClient().auth;
    let email: string | null = null;
    if (id.includes('@')) {
      if (!/^team-[a-f0-9]{32,40}@teams\.crisisroom\.invalid$/i.test(id)) email = loginEmail(id);
    } else {
      const { data, error } = await this.serviceClient().rpc('event_registration_login', { p_name: id });
      if (error) throw new ServiceUnavailableException('Sign-in service is temporarily unavailable');
      email = data ?? (/^[a-z0-9][a-z0-9_-]{2,31}$/i.test(id) ? loginEmail(id) : null);
    }
    if (email) {
      const { data, error } = await auth.signInWithPassword({ email, password });
      if (data.session) return this.sessionResponse(data.session);
      if (error?.status && error.status >= 500) throw new ServiceUnavailableException('Sign-in service is temporarily unavailable');
    }
    throw new UnauthorizedException('Invalid login credentials');
  }

  async refreshSession(refreshToken: string) {
    const { data, error } = await this.authClient().auth.refreshSession({ refresh_token: refreshToken });
    if (error?.status && error.status >= 500) throw new ServiceUnavailableException('Sign-in service is temporarily unavailable');
    if (error || !data.session) throw new UnauthorizedException('Sign in again to continue');
    return this.sessionResponse(data.session);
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
  async saveScopedPrompts(token: string, dto: {
    scope: 'DOMAIN' | 'TEAM'; target: string; generationPrompt: string; scoringPrompt: string; difficulty: string;
  }) {
    await this.organizer(token);
    const { error } = await this.userClient(token).rpc('round2_save_scoped_prompts', {
      p_scope: dto.scope, p_target: dto.target, p_generation: dto.generationPrompt.trim(),
      p_scoring: dto.scoringPrompt.trim(), p_difficulty: dto.difficulty.trim(),
    });
    if (error) throw new BadRequestException(error.message);
  }
  async adminOverview(token: string) {
    const { profile } = await this.identity(token); if (profile.role !== 'ORGANIZER') throw new ForbiddenException();
    const db = this.serviceClient();
    const [overview, domains, config, prompts] = await Promise.all([
      this.userClient(token).rpc('admin_round_overview'),
      db.from('domains').select('id,name,board_slot').is('archived_at', null).order('name'),
      db.from('scoring_configs').select('creativity,accuracy,conciseness').order('created_at', { ascending: false }).limit(1).maybeSingle(),
      db.from('ai_prompt_configs').select('scope,domain_id,team_id,generation_prompt,scoring_prompt,difficulty_instructions').order('updated_at', { ascending: false }).order('id', { ascending: false }),
    ]);
    if (overview.error || domains.error || config.error || prompts.error) throw new ServiceUnavailableException('Could not load organizer dashboard');
    const state = overview.data;
    const crises = await db.from('crises').select('teams(domain_id)').eq('round_id', state.round.id);
    if (crises.error) throw new ServiceUnavailableException('Could not verify domain crises');
    const started = new Set((crises.data ?? []).flatMap(c => [c.teams].flat().map(t => t?.domain_id)));
    let leaderboard = state.leaderboard;
    if (state.round?.status === 'ENDED') {
      const { teams } = await this.finalXp(state.round.id);
      const domainsByTeam = new Map((leaderboard as { id: string; domain: string | null }[])
        .map(team => [team.id, team.domain]));
      leaderboard = teams.map(team => ({ id: team.teamId, name: team.name, total_xp: team.round2Xp,
        domain: domainsByTeam.get(team.teamId) ?? null }));
    }
    return { ...state, leaderboard, domains: (domains.data ?? []).map(d => ({ ...d, triggered: started.has(d.id) })), weights: config.data, prompts: prompts.data?.find(prompt => prompt.scope === 'GLOBAL') ?? null,
      scopedPrompts: prompts.data?.filter(prompt => prompt.scope !== 'GLOBAL') ?? [],
      aiConfigured: this.llm.configured };
  }
  async createQuestion(token: string, dto: QuestionDto) {
    const { profile } = await this.identity(token); if (profile.role !== 'ORGANIZER') throw new ForbiddenException();
    const client = this.userClient(token);
    const question = { p_title: dto.title, p_body: dto.body, p_scope: dto.scope };
    const { data, error } = dto.scheduledFor
      ? await client.rpc('round2_schedule_opening', { ...question, p_at: dto.scheduledFor })
      : await client.rpc('organizer_create_question', { ...question, p_actor_id: profile.id });
    if (error) throw new BadRequestException(error.message); return data;
  }
  async cancelScheduledQuestion(token: string, question: string) {
    await this.organizer(token);
    const { error } = await this.userClient(token).rpc('round2_cancel_scheduled_question', { p_question: question });
    if (error) throw new BadRequestException(error.message);
  }
  async roundAction(token: string, action: string) {
    const { profile } = await this.identity(token); if (profile.role !== 'ORGANIZER') throw new ForbiddenException();
    const { data, error } = await this.userClient(token).rpc('organizer_round_action', { p_action: action, p_actor_id: profile.id });
    if (error) throw new BadRequestException(error.message); return data;
  }
}
