import type { Run } from './domain.js';

// Keep the same input + output total as the original dashboard. Cached input
// is part of input, and reasoning output is part of output when reported.
export type TokenUsage = {
  input: number;
  output: number;
  cachedInput?: number;
  reasoningOutput?: number;
  commands: number;
};

function numberOrAbsent(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function usageSummary(runs: Run[]) {
  const totals = { known: 0, measured: 0, missing: 0, active: 0, cached: 0, planner: 0, worker: 0 };
  for (const r of runs) {
    if (!r.ended) {
      totals.active++;
      continue;
    }
    const tokens = numberOrAbsent(r.tokens) ?? (r.usage && numberOrAbsent(r.usage.input + r.usage.output));
    if (tokens === undefined) {
      totals.missing++;
      continue;
    }
    totals.measured++;
    totals.known += tokens;
    totals[r.kind] += tokens;
    totals.cached += numberOrAbsent(r.usage?.cachedInput) ?? 0;
  }
  return totals;
}

export function readUsage(value: unknown, commands: number): TokenUsage | undefined {
  if (!value || typeof value !== 'object') return;
  const raw = value as Record<string, unknown>;
  const input = numberOrAbsent(raw.input_tokens);
  const output = numberOrAbsent(raw.output_tokens);
  if (input === undefined || output === undefined) return;
  const cached = numberOrAbsent(raw.cached_input_tokens);
  const reasoning = numberOrAbsent(raw.reasoning_output_tokens);
  return {
    input,
    output,
    commands,
    ...(cached !== undefined && cached <= input ? { cachedInput: cached } : {}),
    ...(reasoning !== undefined && reasoning <= output ? { reasoningOutput: reasoning } : {}),
  };
}
