import { describe, it, expect } from 'vitest';
import { calculateXp } from './scoring';

describe('calculateXp', () => {
  it('normalizes weights and computes the configured weighted average', () => {
    expect(calculateXp({ creativity: 8, accuracy: 7, conciseness: 9 }, { creativity: 33.33, accuracy: 33.33, conciseness: 33.34 })).toBe(8);
    expect(calculateXp({ creativity: 10, accuracy: 0, conciseness: 0 }, { creativity: 2, accuracy: 1, conciseness: 1 })).toBe(5);
  });
  it('rejects malformed score and zero total weights', () => {
    expect(() => calculateXp({ creativity: 11, accuracy: 0, conciseness: 0 }, { creativity: 1, accuracy: 1, conciseness: 1 })).toThrow(RangeError);
    expect(() => calculateXp({ creativity: 1, accuracy: 1, conciseness: 1 }, { creativity: 0, accuracy: 0, conciseness: 0 })).toThrow(RangeError);
  });
  it('does not silently accept a non-finite adjustment', () => {
    expect(() => calculateXp({ creativity: 1, accuracy: 1, conciseness: 1 }, { creativity: 1, accuracy: 1, conciseness: 1 }, Number.NaN)).toThrow(RangeError);
  });
});
