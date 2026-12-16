import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LlmClient } from './llm.client';

it('sends requests to the configured provider and model', async () => {
  const calls: unknown[] = [];
  const provider = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({
      path: request.url,
      authorization: request.headers.authorization,
      ...JSON.parse(Buffer.concat(chunks).toString('utf8')),
    });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ title: 'Next crisis' }) } }],
    }));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const { port } = provider.address() as AddressInfo;
  const environment = process.env;
  process.env = {
    ...environment,
    LLM_API_BASE_URL: `http://127.0.0.1:${port}/provider-one/`,
    LLM_API_KEY: 'test-key-one',
    LLM_MODEL: 'model-one',
  };
  try {
    const client = new LlmClient();
    const input = { previousAnswer: 'Prioritize essential operations', runningXP: 8.33 };
    await expect(client.json('Write a follow-up question', input)).resolves.toEqual({ title: 'Next crisis' });
    process.env.LLM_API_BASE_URL = `http://127.0.0.1:${port}/provider-two`;
    process.env.LLM_API_KEY = 'test-key-two';
    process.env.LLM_MODEL = 'model-two';
    await expect(client.json('Write a follow-up question', input)).resolves.toEqual({ title: 'Next crisis' });

    expect(calls).toEqual([
      expect.objectContaining({
        path: '/provider-one/chat/completions', authorization: 'Bearer test-key-one', model: 'model-one',
        messages: [
          expect.objectContaining({ role: 'system', content: expect.stringContaining('Write a follow-up question') }),
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
      expect.objectContaining({
        path: '/provider-two/chat/completions', authorization: 'Bearer test-key-two', model: 'model-two',
      }),
    ]);
  } finally {
    process.env = environment;
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
});

it('tries configured Grok keys in slot order and skips empty slots', async () => {
  const environment = process.env;
  const originalFetch = global.fetch;
  const fetchResponse = jest.fn()
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '{"title":"Recovery"}' } }] }));
  try {
    process.env = { LLM_PROVIDER: 'grok', GROK_API_KEY_1: 'first', GROK_API_KEY_3: 'third' };
    global.fetch = fetchResponse;
    const client = new LlmClient();
    expect(client.configured).toBe(true);
    await expect(client.json('Generate a question', {})).resolves.toEqual({ title: 'Recovery' });
    expect(fetchResponse.mock.calls.map(([, options]) => options.headers.Authorization)).toEqual([
      'Bearer first', 'Bearer third',
    ]);
  } finally {
    global.fetch = originalFetch;
    process.env = environment;
  }
});
