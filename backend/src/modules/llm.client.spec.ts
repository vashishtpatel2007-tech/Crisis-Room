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
});