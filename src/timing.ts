import type { Swarm } from './domain.js';
import type { PlannerChoice } from './manager.js';

// These are conditional instructions. Only the planner can interpret the current
// brief or decide whether a check contains sufficient evidence to finish.
export const timingRules = {
  direct:
    'For a single low-risk lookup or simple comparison fully answered by the brief itself, check it here and complete directly. This requires no file, tool, external fact or requested worker.',
  known:
    'If the report includes all decisive facts, recheck the answer against those facts yourself. Correct any mismatch you can resolve from them and complete without another worker when the brief is satisfied.',
  verify:
    'If a caveat leaves a decisive fact unchecked and absent from the available report, assign one independent check against the original accessible source. Give the precise question and source without the earlier proposed answer. Request the decisive facts in checks. Skip optional gaps that cannot change the result.',
} as const;

export type TimingRule = keyof typeof timingRules;

// Keep these defaults within the measured decision points. They cannot change
// dispatch limits, required files, overrides or the conditions for handoff.
export function timingFor(s: Swarm, planner: PlannerChoice): TimingRule[] {
  if (
    s.access !== 'read-only' ||
    !s.catalog?.some((m) => m.id === 'gpt-6.2-sol' && m.efforts.includes('low')) ||
    s.settings.routing?.routine?.model ||
    s.settings.routing?.routine?.effort ||
    s.requiredFiles?.length ||
    s.verbatimInputs?.length ||
    s.orders.length ||
    s.pendingAssignments?.length ||
    s.evidenceKeys?.length ||
    s.reviewedKeys?.length
  )
    return [];
  const workers = s.runs.filter((r) => r.kind === 'worker');
  if (!s.runs.length && planner.model === 'gpt-6.2-sol' && planner.effort === 'medium') return ['direct'];
  const worker = workers[0];
  const w = worker?.route?.workload;
  if (
    workers.length !== 1 ||
    worker.status !== 'done' ||
    worker.owns.length ||
    worker.ended === undefined ||
    worker.model !== 'gpt-6.2-sol' ||
    worker.route?.effort !== 'low' ||
    w?.difficulty !== 'routine' ||
    w.reasoning !== 'direct' ||
    w.verification !== 'objective' ||
    w.highImpact ||
    w.visual ||
    !worker.attachedInputs?.length ||
    worker.skippedInputs?.length ||
    worker.inspect?.length ||
    worker.dependsOn?.length ||
    worker.resolves?.length ||
    worker.verbatimInput ||
    !worker.checks?.length
  )
    return [];
  if (worker.caveats?.length) {
    if (
      planner.model === 'gpt-6.3-astra' &&
      planner.effort === 'high' &&
      s.settings.maxWorkers > workers.length &&
      (s.grantedSlots ?? s.settings.slots) > 0
    )
      return ['verify'];
    return [];
  }
  return planner.model === 'gpt-6.2-sol' && planner.effort === 'low' ? ['known'] : [];
}
