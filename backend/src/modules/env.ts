export function validateEnvironment(config: Record<string, unknown>) {
  const port = Number(config.BACKEND_PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('BACKEND_PORT must be a valid TCP port');
  for (const name of ['SUPABASE_URL', 'SUPABASE_ANON_KEY']) {
    const value = config[name];
    if (value && typeof value === 'string' && value.includes(' ')) throw new Error(`${name} is invalid`);
  }
  if (config.LLM_TIMEOUT_MS && Number(config.LLM_TIMEOUT_MS) < 1000) throw new Error('LLM_TIMEOUT_MS must be at least 1000');
  for (const name of ['SCORING_WORKER_POLL_MS', 'QUESTION_SCHEDULER_POLL_MS']) {
    if (config[name] && (!Number.isInteger(Number(config[name])) || Number(config[name]) < 1000)) throw new Error(`${name} must be an integer of at least 1000`);
  }
  const supabaseKeys=['SUPABASE_URL','SUPABASE_ANON_KEY','SUPABASE_SERVICE_ROLE_KEY'];
  if (process.env.NODE_ENV==='production' && supabaseKeys.some(name=>!config[name])) throw new Error('Production requires SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY');
  const grokConfigured=[1,2,3,4].some(slot=>Boolean(config[`GROK_API_KEY_${slot}`]));
  const provider=String(config.LLM_PROVIDER??'auto').toLowerCase();
  if (!['auto','generic','grok'].includes(provider)) throw new Error('LLM_PROVIDER must be auto, generic, or grok');
  const genericConfigured=Boolean(config.LLM_API_KEY&&config.LLM_MODEL);
  const genericPartiallyConfigured=Boolean(config.LLM_API_KEY||config.LLM_MODEL);
  if (provider==='generic' && !genericConfigured) throw new Error('LLM_PROVIDER=generic requires LLM_API_KEY and LLM_MODEL');
  if (provider==='grok' && !grokConfigured) throw new Error('LLM_PROVIDER=grok requires at least one Grok API key');
  if (provider==='auto' && genericPartiallyConfigured && !genericConfigured) throw new Error('Configure LLM_API_KEY and LLM_MODEL together');
  if (process.env.NODE_ENV==='production' && !(provider==='generic' ? genericConfigured : provider==='grok' ? grokConfigured : genericConfigured || grokConfigured)) throw new Error('Production requires a configured LLM provider');
  return { ...config, BACKEND_PORT: port };
}
