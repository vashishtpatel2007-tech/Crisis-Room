import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LlmClient } from './llm.client';
import { ServiceUnavailableException } from '@nestjs/common';

describe('LlmClient', () => {
  let client: LlmClient;
  const originalFetch = global.fetch;

  beforeEach(() => {
    client = new LlmClient();
    process.env.LLM_API_KEY = 'test-key';
    process.env.LLM_MODEL = 'gpt-4';
    process.env.LLM_API_BASE_URL = 'https://api.openai.com/v1';
    process.env.LLM_TIMEOUT_MS = '30000';
    for (const slot of [1, 2, 3, 4]) delete process.env[`GROK_API_KEY_${slot}`];
    process.env.GROK_API_BASE_URL = 'https://api.x.ai/v1';
    process.env.GROK_MODEL = 'grok-4.7';
    process.env.LLM_PROVIDER = 'auto';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('returns parsed JSON on 200 OK with valid content', async () => {
    const mockResponse = {
      choices: [{ message: { content: JSON.stringify({ result: 'success' }) } }],
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResponse),
    });

    const result = await client.json<{ result: string }>('system prompt', { input: 'test' });
    expect(result).toEqual({ result: 'success' });
  });

  it('throws ServiceUnavailableException on non-200 response', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
    });

    await expect(client.json('system prompt', { input: 'test' })).rejects.toThrow(ServiceUnavailableException);
    await expect(client.json('system prompt', { input: 'test' })).rejects.toThrow('LLM request failed: LLM provider returned HTTP 500');
  });

  it('throws ServiceUnavailableException when choices[0].message.content is empty', async () => {
    const mockResponse = {
      choices: [{ message: { content: '' } }],
    };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResponse),
    });

    await expect(client.json('system prompt', { input: 'test' })).rejects.toThrow(ServiceUnavailableException);
    await expect(client.json('system prompt', { input: 'test' })).rejects.toThrow('LLM response did not contain JSON content');
  });

  it('throws ServiceUnavailableException when choices array is empty', async () => {
    const mockResponse = { choices: [] };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResponse),
    });

    await expect(client.json('system prompt', { input: 'test' })).rejects.toThrow(ServiceUnavailableException);
    await expect(client.json('system prompt', { input: 'test' })).rejects.toThrow('LLM response did not contain JSON content');
  });

  it('throws ServiceUnavailableException when content is missing', async () => {
    const mockResponse = { choices: [{ message: {} }] };
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockResponse),
    });

    await expect(client.json('system prompt', { input: 'test' })).rejects.toThrow(ServiceUnavailableException);
    await expect(client.json('system prompt', { input: 'test' })).rejects.toThrow('LLM response did not contain JSON content');
  });

  it('falls through Grok keys in order and succeeds with the first working key', async () => {
    process.env.LLM_PROVIDER = 'grok';
    process.env.GROK_API_KEY_1 = 'key-one';
    process.env.GROK_API_KEY_2 = 'key-two';
    process.env.GROK_API_KEY_3 = 'key-three';
    process.env.GROK_API_KEY_4 = 'key-four';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 429 })
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ choices: [{ message: { content: '{"result":"slot-three"}' } }] }) });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(client.json<{ result: string }>('prompt', {})).resolves.toEqual({ result: 'slot-three' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls.map(call => (call[1] as RequestInit).headers)).toEqual([
      { Authorization: 'Bearer key-one', 'Content-Type': 'application/json' },
      { Authorization: 'Bearer key-two', 'Content-Type': 'application/json' },
      { Authorization: 'Bearer key-three', 'Content-Type': 'application/json' },
    ]);
  });

  it('reports all configured Grok key failures after trying the configured pool', async () => {
    process.env.LLM_PROVIDER = 'grok';
    process.env.GROK_API_KEY_1 = 'key-one';
    process.env.GROK_API_KEY_4 = 'key-four';
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 401 });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(client.json('prompt', {})).rejects.toThrow('All 2 configured Grok provider(s) failed in order');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('routes a generic provider request to its configured base URL and includes question and answer payload', async () => {
    const fetchMock=vi.fn().mockResolvedValue({ok:true,json:async()=>({choices:[{message:{content:'{"result":"ok"}'}}]})});
    global.fetch=fetchMock as unknown as typeof fetch;
    const payload={question:{title:'Crisis',body:'Question body'},answer:'The team response'};
    await client.json('Score the response',payload);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/chat/completions');
    const request=JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(request.model).toBe('gpt-4');
    expect(JSON.parse(request.messages[1].content)).toEqual(payload);
  });
});
