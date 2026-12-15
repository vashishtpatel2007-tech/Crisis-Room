import { Injectable, ServiceUnavailableException } from '@nestjs/common';

/** Provider-neutral chat-completions client for OpenAI-compatible LLM APIs. */
@Injectable()
export class LlmClient {
  async json<T>(system: string, payload: unknown): Promise<T> {
    const key = process.env.LLM_API_KEY;
    const base = (process.env.LLM_API_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
    const model = process.env.LLM_MODEL;
    if (!key || !model) throw new ServiceUnavailableException('LLM_API_KEY and LLM_MODEL are required for AI evaluation');
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), Number(process.env.LLM_TIMEOUT_MS || 30000));
    try {
      const response = await fetch(`${base}/chat/completions`, {
        method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, signal: abort.signal,
        body: JSON.stringify({ model, temperature: 0.2, response_format: { type: 'json_object' }, messages: [
          { role: 'system', content: `${system}\nReturn only a JSON object. Do not invent facts absent from the supplied context.` },
          { role: 'user', content: JSON.stringify(payload) },
        ] }),
      });
      if (!response.ok) throw new Error(`LLM provider returned HTTP ${response.status}`);
      const result = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
      const content = result.choices?.[0]?.message?.content;
      if (!content) throw new Error('LLM response did not contain JSON content');
      return JSON.parse(content) as T;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown provider failure';
      throw new ServiceUnavailableException(`LLM request failed: ${message}`);
    } finally { clearTimeout(timer); }
  }
}
