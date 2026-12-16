export function validateEnvironment(config: Record<string, unknown>) {
  const port = Number(config.BACKEND_PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('BACKEND_PORT must be a valid TCP port');
  for (const name of ['SUPABASE_URL', 'SUPABASE_ANON_KEY']) {
    const value = config[name];
    if (value && typeof value === 'string' && value.includes(' ')) throw new Error(`${name} is invalid`);
  }
  if (config.LLM_TIMEOUT_MS && Number(config.LLM_TIMEOUT_MS) < 1000) throw new Error('LLM_TIMEOUT_MS must be at least 1000');
  const supabaseKeys=['SUPABASE_URL','SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY'];
  if (process.env.NODE_ENV==='production' && supabaseKeys.some(name=>!config[name])) throw new Error('Production requires SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY');
  const grokConfigured=[1,2,3,4].some(slot=>Boolean(config[`GROK_API_KEY_${slot}`]));
  const llmKeys=['LLM_API_KEY','LLM_API_BASE_URL','LLM_MODEL'];
  if (!grokConfigured && llmKeys.some(name=>config[name]) && llmKeys.some(name=>!config[name])) throw new Error('Configure LLM_API_KEY, LLM_API_BASE_URL and LLM_MODEL together');
  if (process.env.NODE_ENV==='production' && !grokConfigured && llmKeys.some(name=>!config[name])) throw new Error('Production requires one Grok API key or LLM_API_KEY, LLM_API_BASE_URL and LLM_MODEL');
  return { ...config, BACKEND_PORT: port };
}
