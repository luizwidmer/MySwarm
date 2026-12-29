import { constrained, unresolved } from './blockers.js';
import type { Swarm } from './domain.js';
import type { Effort, Tier } from './manager.js';

export type PlannerDemand = {
  phase: string;
  tier: Tier;
  targetEffort: Effort;
  reason: string;
};

// Read the current decision, not capacity, task prose or previous token spend.
// Open failures cross instruction boundaries until resolved or waived.
export function plannerDemand(s: Swarm): PlannerDemand {
  const plan = (phase: string, tier: Tier, targetEffort: Effort, reason: string) => ({
    phase,
    tier,
    targetEffort,
    reason,
  });
  const workers = s.runs.filter((r) => r.kind === 'worker');
  const open = unresolved(s);
  const running = workers.filter((r) => r.ended === undefined);
  const returned = workers.filter(
    (r) => r.status === 'done' && r.ended !== undefined && (r.orderCount ?? 0) === s.orders.length,
  );
  const lastPlan = s.runs.findLast((r) => r.kind === 'planner' && r.status === 'done');
  const changed =
    s.reviewOrder &&
    (lastPlan?.orderCount ?? 0) < s.orders.length &&
    workers.some((r) => (r.orderCount ?? 0) < s.orders.length);
  if (open.length) {
    const external =
      !s.evidenceKeys?.length && open.every((r) => constrained(r.blocker) && !r.route?.workload.highImpact);
    const causes = [...new Set(open.map((r) => r.blocker ?? 'unknown'))].join(', ');
    return plan(
      'Blocker review',
      external && !changed ? 'standard' : 'complex',
      external && !changed ? 'medium' : 'high',
      'Open blockers · ' + causes + (changed ? ' · revised instructions' : ''),
    );
  }
  if (s.evidenceKeys?.length)
    return plan('Evidence synthesis', 'complex', 'high', 'Reconcile requested reports');
  if (changed)
    return plan(
      'Review revised instructions',
      'complex',
      'high',
      'Prior assignments predate the new direction',
    );
  if (running.length)
    return plan('Dispatch review', 'standard', 'medium', 'Reassess available work while other workers run');
  if (!returned.length) {
    const write = s.access === 'workspace-write';
    return plan(
      write ? 'Write dispatch' : 'Read-only dispatch',
      write ? 'complex' : 'standard',
      'medium',
      write ? 'Allocate write ownership' : 'Decompose the brief',
    );
  }
  const phase = 'Report synthesis';
  if (returned.some((r) => r.route?.tier === 'critical' && r.route.workload.reasoning === 'exploratory'))
    return plan(phase, 'critical', 'xhigh', 'Open-ended critical decision');
  if (
    returned.some(
      (r) =>
        r.route?.tier === 'critical' ||
        r.route?.tier === 'complex' ||
        r.route?.workload.verification === 'limited' ||
        r.route?.workload.reasoning === 'coupled' ||
        r.dependsOn?.length ||
        r.caveats?.length,
    ) ||
    returned.filter((r) => r.owns.length).length > 1
  )
    return plan(phase, 'complex', 'high', 'Review difficult, dependent or qualified evidence');
  const one = returned.length === 1 ? returned[0] : undefined;
  if (
    one &&
    !one.owns.length &&
    !one.resolves?.length &&
    !s.requiredFiles?.length &&
    !one.skippedInputs?.length &&
    (one.checks?.length || one.inputStatus?.some((f) => f.state !== 'unknown')) &&
    one.route?.workload.reasoning === 'direct' &&
    one.route.workload.verification === 'objective'
  )
    return plan(phase, 'standard', 'low', 'One direct report with an objective check');
  return plan(phase, 'standard', 'medium', 'Combine ordinary reports');
}
