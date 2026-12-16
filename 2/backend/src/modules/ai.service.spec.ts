import { AiService } from './ai.service';
import { CoreService } from './core.service';
import { LlmClient } from './llm.client';
import { Round2Gateway } from './round2.gateway';

function query<T>(data: T) {
  const response = Promise.resolve({ data, error: null });
  const builder = {
    select: () => builder, update: () => builder, eq: () => builder, neq: () => builder, or: () => builder,
    limit: () => builder, order: () => builder, single: () => response, maybeSingle: () => response,
    then: response.then.bind(response),
  };
  return builder;
}

function setup(reply: (input: Record<string, unknown>) => unknown) {
  const rpc = jest.fn(async (name: string) => ({ data: name === 'round2_claim_answer' ? 'claim' : 'atlas', error: null }));
  const from = jest.fn((name: string) => {
    const records: Record<string, unknown> = {
      answers: { body: 'Use supplier escrow', team_id: 'atlas', question_id: 'opening' },
      questions: { title: 'Opening', body: 'What will you do?', round_id: 'round2' },
      rounds: { question_limit: 3 },
      teams: { name: 'Atlas', domain_id: 'finance' },
      business_contexts: { background: 'Retail supplier' },
      team_xp: { total_xp: 1.25 },
      round2_evaluation_inputs: { settings: {
        weights: { creativity: 0.5, accuracy: 0.25, conciseness: 0.25 },
        prompts: [{ generation_prompt: 'Demand a tradeoff' }],
      } },
    };
    // The evaluate call reads the current question first and the history second.
    if (name === 'questions' && from.mock.calls.filter(([table]) => table === 'questions').length === 2) {
      return query([{ title: 'Opening', body: 'What will you do?' }]);
    }
    return query(records[name] ?? null);
  });
  const core = { serviceClient: () => ({ rpc, from }) } as unknown as CoreService;
  const llm = { json: jest.fn(async (_system, input) => reply(input)) };
  const gateway = { changed: jest.fn(), standingsChanged: jest.fn() };
  const service = new AiService(core, llm as unknown as LlmClient, gateway as unknown as Round2Gateway);
  const evaluate = (service as unknown as { evaluate: (id: string) => Promise<void> }).evaluate.bind(service);
  return { evaluate, rpc, llm, gateway, from };
}

const score = {
  creativity: 8, accuracy: 9, conciseness: 6,
  reasoning: { creativity: 'New option', accuracy: 'Works', conciseness: 'A little long' },
  mistakes: [],
};

describe('Round 2 evaluation and generation', () => {
  it('uses the previous answer, adds weighted XP, and persists both outputs together', async () => {
    const context = setup(input => input.evaluation
      ? { title: 'Escrow costs', question: 'Which escrow fee would your suppliers accept?' }
      : score);
    await context.evaluate('answer');
    expect(context.llm.json).toHaveBeenNthCalledWith(2, expect.stringContaining('Demand a tradeoff'),
      expect.objectContaining({ previousAnswer: 'Use supplier escrow', runningXP: 9 }));
    expect(context.rpc).toHaveBeenCalledWith('round2_finish_answer', expect.objectContaining({
      p_answer: 'answer', p_claim: 'claim', p_score: expect.objectContaining({ xp: 7.75 }),
      p_next: { title: 'Escrow costs', question: 'Which escrow fee would your suppliers accept?' },
    }));
    expect(context.gateway.changed).toHaveBeenCalledWith(['atlas']);
    expect(context.gateway.standingsChanged).toHaveBeenCalledTimes(1);
    expect(context.from).toHaveBeenCalledWith('round2_evaluation_inputs');
    expect(context.from).not.toHaveBeenCalledWith('scoring_configs');
    expect(context.from).not.toHaveBeenCalledWith('ai_prompt_configs');
  });

  it('rejects a repeated question without awarding XP', async () => {
    const context = setup(input => input.evaluation ? { title: 'Repeat', question: 'What will you do?' } : score);
    await context.evaluate('answer');
    expect(context.rpc).not.toHaveBeenCalledWith('round2_finish_answer', expect.anything());
  });
});
