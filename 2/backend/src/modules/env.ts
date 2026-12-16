export function validateEnvironment(config: Record<string, unknown>) {
  const port = Number(config.BACKEND_PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('BACKEND_PORT must be a valid TCP port');
  const eventPort = Number(config.EVENT_PORT ?? 8000);
  if (!Number.isInteger(eventPort) || eventPort < 1 || eventPort > 65535) throw new Error('EVENT_PORT must be a valid TCP port');
  for (const name of ['SUPABASE_URL', 'SUPABASE_ANON_KEY']) {
    const value = config[name];
    if (value && typeof value === 'string' && value.includes(' ')) throw new Error(`${name} is invalid`);
  }
  for (const key of ['LLM_TIMEOUT_MS', 'GROK_TIMEOUT_MS', 'SCORING_WORKER_POLL_MS', 'QUESTION_SCHEDULER_POLL_MS']) {
    if (config[key] && (!Number.isInteger(Number(config[key])) || Number(config[key]) < 1000)) {
      throw new Error(`${key} must be an integer of at least 1000`);
    }
  }
  const mode = String(config.LLM_PROVIDER || 'auto').trim().toLowerCase();
  const hasValue = (key: string) => String(config[key] ?? '').trim().length > 0;
  const generic = hasValue('LLM_API_KEY') && hasValue('LLM_MODEL');
  const grok = [1, 2, 3, 4].some(slot => hasValue(`GROK_API_KEY_${slot}`));
  if (!['auto', 'generic', 'grok'].includes(mode)) throw new Error('LLM_PROVIDER must be auto, generic, or grok');
  if (mode === 'generic' && !generic) throw new Error('LLM_PROVIDER=generic requires LLM_API_KEY and LLM_MODEL');
  if (mode === 'grok' && !grok) throw new Error('LLM_PROVIDER=grok requires at least one Grok API key');
  return { ...config, BACKEND_PORT: port, EVENT_PORT: eventPort };
}
