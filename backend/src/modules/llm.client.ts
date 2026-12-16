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
    const grok = this.grokProviders();
    const providerMode = (process.env.LLM_PROVIDER || 'auto').trim().toLowerCase();
    const genericKey = process.env.LLM_API_KEY?.trim();
    const genericModel = process.env.LLM_MODEL?.trim();
    const useGeneric = providerMode === 'generic' || (providerMode === 'auto' && Boolean(genericKey && genericModel));
    if (providerMode !== 'auto' && providerMode !== 'generic' && providerMode !== 'grok') throw new ServiceUnavailableException('LLM_PROVIDER must be auto, generic, or grok');
    if (providerMode === 'grok' && !grok.length) throw new ServiceUnavailableException('LLM_PROVIDER=grok requires at least one GROK_API_KEY_1..4');
    if (!useGeneric && grok.length) {
      const failures: string[] = [];
      for (const provider of grok) {
        try { return await this.request<T>(provider, system, payload, Number(process.env.GROK_TIMEOUT_MS || 12000)); }
        catch (error) { failures.push(`${provider.name}: ${this.errorMessage(error)}`); }
      }
      throw new ServiceUnavailableException(`All ${grok.length} configured Grok provider(s) failed in order: ${failures.join('; ')}`);
    }

    const key = genericKey;
    const model = genericModel;
    if (!key || !model) throw new ServiceUnavailableException('Configure at least one GROK_API_KEY_1..4, or LLM_API_KEY and LLM_MODEL');
    try { return await this.request<T>({
      key,
      base: (process.env.LLM_API_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
      model,
      name: 'LLM provider',
    }, system, payload); }
    catch (error) { throw new ServiceUnavailableException(`LLM request failed: ${this.errorMessage(error)}`); }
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
      if (!response.ok) {
        const detail = (typeof response.text === 'function' ? await response.text().catch(() => '') : '').slice(0, 500).replace(/\s+/g, ' ').trim();
        throw new Error(`LLM provider returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
      }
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
