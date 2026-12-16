import { Injectable, ServiceUnavailableException } from '@nestjs/common';

type Provider = { key: string; base: string; model: string; name: string };
type ChatResponse = { choices?: Array<{ message?: { content?: string } }> };

/** Configurable OpenAI-compatible client with sequential xAI Grok key failover. */
@Injectable()
export class LlmClient {
  private grokProviders(): Provider[] {
    return [1, 2, 3, 4].flatMap((slot) => {
      const key = process.env[`GROK_API_KEY_${slot}`]?.trim();
      if (!key) return [];
      return [{
        key,
        base: (process.env[`GROK_API_BASE_URL_${slot}`] || process.env.GROK_API_BASE_URL || 'https://api.x.ai/v1').replace(/\/$/, ''),
        model: process.env[`GROK_MODEL_${slot}`] || process.env.GROK_MODEL || 'grok-4.7',
        name: `Grok key ${slot}`,
      }];
    });
  }

  async json<T>(system: string, payload: unknown): Promise<T> {
    const providers = this.providers();
    if (!providers.length) throw new ServiceUnavailableException('Configure GROK_API_KEY_1 through GROK_API_KEY_4 or LLM_API_KEY and LLM_MODEL');
    const failures: string[] = [];
    for (const provider of providers) {
      const timeout = provider.name.startsWith('Grok') ? Number(process.env.GROK_TIMEOUT_MS || 12000) : undefined;
      try { return await this.request<T>(provider, system, payload, timeout); }
      catch (error) { failures.push(`${provider.name}: ${this.errorMessage(error)}`); }
    }
    throw new ServiceUnavailableException(`LLM request failed: ${failures.join(' / ')}`);
  }

  get configured() { return this.providers().length > 0; }

  private providers(): Provider[] {
    const mode = (process.env.LLM_PROVIDER || 'auto').trim().toLowerCase();
    const key = process.env.LLM_API_KEY?.trim();
    const model = process.env.LLM_MODEL?.trim();
    if (mode === 'grok' || (mode === 'auto' && !(key && model))) return this.grokProviders();
    if (!key || !model || (mode !== 'generic' && mode !== 'auto')) return [];
    return [{
      key,
      base: (process.env.LLM_API_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
      model,
      name: 'LLM provider',
    }];
  }

  private async request<T>(provider: Provider, system: string, payload: unknown, timeoutMs = Number(process.env.LLM_TIMEOUT_MS || 30000)): Promise<T> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const response = await fetch(`${provider.base}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${provider.key}`, 'Content-Type': 'application/json' },
        signal: abort.signal,
        body: JSON.stringify({
          model: provider.model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: `${system}\nReturn only a JSON object. Do not invent facts absent from the supplied context.` },
            { role: 'user', content: JSON.stringify(payload) },
          ],
        }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json() as ChatResponse;
      const content = result.choices?.[0]?.message?.content;
      if (!content) throw new Error('LLM response did not contain JSON content');
      return JSON.parse(content) as T;
    } catch (error) {
      throw new Error(this.errorMessage(error));
    } finally { clearTimeout(timer); }
  }

  private errorMessage(error: unknown): string {
    if (error instanceof Error && error.name === 'AbortError') return 'request timed out';
    return error instanceof Error ? error.message : 'unknown provider failure';
  }
}
