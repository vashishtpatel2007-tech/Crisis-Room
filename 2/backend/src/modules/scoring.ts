export type Scores = { creativity: number; accuracy: number; conciseness: number };
export type Weights = Scores;

/** Normalize administrator-configured weights, validate evaluator output and compute XP deterministically. */
export function calculateXp(scores: Scores, weights: Weights, adjustment = 0): number {
  for (const [name, value] of Object.entries(scores)) {
    if (!Number.isFinite(value) || value < 0 || value > 10) throw new RangeError(`${name} score must be between 0 and 10`);
  }
  for (const value of Object.values(weights)) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError('Scoring weights must be finite and non-negative');
  }
  const sum = weights.creativity + weights.accuracy + weights.conciseness;
  if (sum <= 0) throw new RangeError('At least one scoring weight must be positive');
  if (!Number.isFinite(adjustment)) throw new RangeError('Adjustment must be finite');
  const base = (scores.creativity * weights.creativity + scores.accuracy * weights.accuracy + scores.conciseness * weights.conciseness) / sum;
  return Math.round((base + adjustment) * 100) / 100;
}
