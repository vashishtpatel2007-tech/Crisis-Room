import { describe, expect, it } from 'vitest';
import { scoringRequestPayload } from './ai.service';

describe('scoring request payload', () => {
  it('includes the exact active question and full team answer for evaluation', () => {
    const question={id:'question-1',title:'Supply disruption',body:'A supplier has halted deliveries. What is your response?'};
    const answer='I will qualify a second supplier, reserve critical inventory, and inform affected customers today.';
    const payload=scoringRequestPayload({team:{name:'Northstar'},context:{industry:'Retail'},question,answer,history:[{question,answer}],runningXP:12,previousMistakes:['No contingency supplier'],weights:{creativity:.3,accuracy:.5,conciseness:.2}});
    expect(payload.question).toBe(question);
    expect(payload.answer).toBe(answer);
    expect(payload.history).toEqual([{question,answer}]);
  });
});
