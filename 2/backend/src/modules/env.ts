export function validateEnvironment(config: Record<string, unknown>) {
  const port = Number(config.BACKEND_PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('BACKEND_PORT must be a valid TCP port');
  const eventPort = Number(config.EVENT_PORT ?? 8000);
  if (!Number.isInteger(eventPort) || eventPort < 1 || eventPort > 65535) throw new Error('EVENT_PORT must be a valid TCP port');
  for (const name of ['SUPABASE_URL', 'SUPABASE_ANON_KEY']) {
    const value = config[name];
    if (value && typeof value === 'string' && value.includes(' ')) throw new Error(`${name} is invalid`);
  }
  if (config.LLM_TIMEOUT_MS && Number(config.LLM_TIMEOUT_MS) < 1000) throw new Error('LLM_TIMEOUT_MS must be at least 1000');
  return { ...config, BACKEND_PORT: port, EVENT_PORT: eventPort };
}
