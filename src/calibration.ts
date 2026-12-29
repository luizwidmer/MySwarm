import type { Assignment, Swarm } from './domain.js';
import type { Effort, Tier } from './manager.js';

type Pair = { model: string; effort: Effort };
type Comparison = {
  tier: Tier;
  reasoning: NonNullable<Assignment['workload']['reasoning']>;
  original: Pair;
  selected: Pair;
  confirmation: { tasks: number; originalPasses: number; selectedPasses: number; medianTimeRatio: number };
};

// Only comparisons confirmed on different tasks can influence automatic routing.
// docs/calibration.json and scripts/score-calibration.mjs reproduce this list.
export const comparisons: readonly Comparison[] = [
  {
    tier: 'routine',
    reasoning: 'direct',
    original: { model: 'gpt-6-luna', effort: 'low' },
    selected: { model: 'gpt-6.2-sol', effort: 'low' },
    confirmation: { tasks: 3, originalPasses: 1, selectedPasses: 3, medianTimeRatio: 1.1987 },
  },
  {
    tier: 'routine',
    reasoning: 'sequential',
    original: { model: 'gpt-6-luna', effort: 'medium' },
    selected: { model: 'gpt-6.2-sol', effort: 'low' },
    confirmation: { tasks: 4, originalPasses: 3, selectedPasses: 4, medianTimeRatio: 0.9759 },
  },
  {
    tier: 'complex',
    reasoning: 'coupled',
    original: { model: 'gpt-6.3-astra', effort: 'high' },
    selected: { model: 'gpt-6.3-astra', effort: 'medium' },
    confirmation: { tasks: 3, originalPasses: 3, selectedPasses: 3, medianTimeRatio: 0.8989 },
  },
];

export function calibratedWorker(s: Swarm, a: Assignment, tier: Tier, current: Pair) {
  const w = a.workload;
  const pin = s.settings.routing?.[tier];
  if (
    s.access !== 'read-only' ||
    a.owns.length ||
    w.visual ||
    w.highImpact ||
    w.verification !== 'objective' ||
    tier !== w.difficulty ||
    pin?.model ||
    pin?.effort ||
    w.retryOf ||
    a.resolves?.length ||
    a.dependsOn?.length ||
    a.inspect?.length ||
    a.verbatimInput
  )
    return;
  return comparisons.find(
    (c) =>
      c.tier === tier &&
      c.reasoning === w.reasoning &&
      current.model === c.original.model &&
      current.effort === c.original.effort &&
      s.catalog?.some((m) => m.id === c.selected.model && m.efforts.includes(c.selected.effort)),
  );
}

export function calibrationReason(c: Comparison) {
  const { tasks, originalPasses, selectedPasses, medianTimeRatio } = c.confirmation;
  const metric =
    selectedPasses > originalPasses
      ? selectedPasses + '/' + tasks + ' vs ' + originalPasses + '/' + tasks + ' exact'
      : selectedPasses +
        '/' +
        tasks +
        ' exact for both, ' +
        ((1 - medianTimeRatio) * 100).toFixed(1) +
        '% lower median paired time';
  return (
    'Calibration · ' + metric + ' on held-out tasks against ' + c.original.model + ' / ' + c.original.effort
  );
}
