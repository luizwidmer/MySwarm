import { calibratedWorker, calibrationReason } from './calibration.js';
import { constrained, unresolved } from './blockers.js';
import { plannerDemand, type PlannerDemand } from './planner.js';
import { z } from 'zod';
import type { Assignment, Run, Swarm } from './domain.js';

export const tiers = ['routine', 'standard', 'complex', 'critical'] as const;
export const efforts = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
] as const;
export type Effort = (typeof efforts)[number];
export type Tier = (typeof tiers)[number];
export const modelId = z.string().regex(/^[a-zA-Z0-9][\w./-]{0,159}$/);
const override = z.object({ model: modelId.nullish(), effort: z.enum(efforts).nullish() }).strict();
export const policy = z
  .object({
    routine: override.optional(),
    standard: override.optional(),
    complex: override.optional(),
    critical: override.optional(),
  })
  .strict();
type Policy = z.infer<typeof policy>;
export const workload = z
  .object({
    difficulty: z.enum(tiers),
    reasoning: z.enum(['direct', 'sequential', 'coupled', 'exploratory']).optional(),
    verification: z.enum(['objective', 'judgment', 'limited']).optional(),
    visual: z.boolean(),
    highImpact: z.boolean(),
    retryOf: z.string().regex(/^(W\d+)?$/),
    reason: z.string().trim().min(1).max(300),
  })
  .strict();
export type Model = { id: string; label: string; description: string; efforts: Effort[]; isDefault: boolean };
export type Route = {
  model: string;
  effort: Effort;
  tier: Tier;
  reason: string;
  runnerUp?: string;
  ruleVersion?: string;
  targetEffort?: Effort;
  calibration?: NonNullable<ReturnType<typeof calibratedWorker>>;
  workload: z.infer<typeof workload>;
};
export function catalogFrom(data: unknown): Model[] {
  const rows = z
    .array(
      z.object({
        id: z.string(),
        displayName: z.string().nullish(),
        description: z.string().nullish(),
        hidden: z.boolean().optional(),
        isDefault: z.boolean().optional(),
        availableAccessPrograms: z.object({ cyber: z.array(z.string()).optional() }).nullish(),
        supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })).nullish(),
      }),
    )
    .parse(data);
  const list: Model[] = [];
  for (const m of rows) {
    const programs = m.availableAccessPrograms?.cyber;
    if (m.hidden || !modelId.safeParse(m.id).success || (programs && !programs.includes('standard')))
      continue;
    const supported = efforts.filter((e) =>
      m.supportedReasoningEfforts?.some((o) => o.reasoningEffort === e),
    );
    if (supported.length)
      list.push({
        id: m.id,
        label: m.displayName || m.id,
        description: (m.description || '').slice(0, 300),
        efforts: supported,
        isDefault: !!m.isDefault,
      });
  }
  if (!list.length) throw Error('No standard Codex models with supported reasoning levels are available.');
  return list;
}
const targets: Record<Tier, Effort> = {
  routine: 'low',
  standard: 'medium',
  complex: 'high',
  critical: 'xhigh',
};
function select(models: Model[], tier: Tier, visual: boolean, rules: Policy, demand = targets[tier]) {
  const rule = rules[tier];
  const target = rule?.effort ?? demand;
  const distance = (e: Effort) => Math.abs(efforts.indexOf(e) - efforts.indexOf(target));
  // Stable sorting preserves the lower effort on equal-distance ties.
  const preferred = [...efforts].sort((a, b) => distance(a) - distance(b));
  const options = [];
  for (const m of models) {
    if (rule?.model && m.id !== rule.model) continue;
    const effort = preferred.find((e) => m.efforts.includes(e));
    if (!effort || (rule?.effort && effort !== rule.effort)) continue;
    const t = (m.label === m.id ? m.description : m.label + ' ' + m.description).toLowerCase();
    const legacy = /\b(?:legacy|previous[ -]generation|older[ -]generation|deprecated)\b/.test(t);
    const visualFit =
      visual &&
      /\b(?:visual(?:ly|s)?|vision|images?|imagery|multimodal|design|ui|ux|front[ -]?end)\b/.test(t);
    let points = m.isDefault ? 2 : 0;
    if (tier === 'routine') {
      if (/affordable|easier|simple|lighter/.test(t)) points += 8;
      if (/fast|efficient/.test(t)) points += 3;
    } else if (tier === 'standard') {
      if (/everyday|go-to|balanced/.test(t)) points += 7;
      if (/fast/.test(t)) points += 2;
    } else {
      if (/most capable|most powerful|flagship/.test(t)) points += 9;
      if (/complex|advanced/.test(t)) points += 4;
    }
    options.push({ model: m.id, effort, legacy, visualFit, points });
  }
  if (!options.length)
    throw Error('No supported model and effort combination for ' + tier + '. Review Model manager.');
  const [winner, second] = options.sort(
    (a, b) =>
      distance(a.effort) - distance(b.effort) ||
      Number(a.legacy) - Number(b.legacy) ||
      Number(b.visualFit) - Number(a.visualFit) ||
      b.points - a.points,
  );
  const basis = !second
    ? 'Only eligible model'
    : distance(winner.effort) !== distance(second.effort)
      ? 'Closest supported effort'
      : winner.legacy !== second.legacy
        ? 'Current generation'
        : winner.visualFit !== second.visualFit
          ? 'Visual fit'
          : winner.points !== second.points
            ? `Catalog fit (${winner.points} vs ${second.points} points)`
            : 'Catalog order';
  return { model: winner.model, effort: winner.effort, runnerUp: second?.model, basis };
}
export function profiles(models: Model[], rules: Policy = {}) {
  return tiers.map((tier) => {
    const { model, effort } = select(models, tier, false, rules);
    return { tier, model, effort };
  });
}
export function validateSettings(s: Swarm) {
  if (!s.catalog?.length) return;
  choosePlanner(s);
  profiles(s.catalog, s.settings.routing);
}

export type PlannerChoice = { model?: string; effort?: string; reason: string; demand?: PlannerDemand };

export function choosePlanner(s: Swarm): PlannerChoice {
  const { plannerModel, plannerEffort, adaptivePlanner } = s.settings;
  const models = s.catalog ?? [];
  if (!models.length)
    return {
      model: plannerModel ?? undefined,
      effort: plannerEffort ?? undefined,
      reason: 'No catalog available',
    };
  const eligible = models.filter((m) => !plannerModel || m.id === plannerModel);
  if (!eligible.length) throw Error('Planner model unavailable. Select a listed model.');
  const effort = plannerEffort ?? undefined;
  const candidates = eligible.filter((m) => !effort || m.efforts.includes(effort));
  if (!candidates.length)
    throw Error('Planner effort unavailable for the selected model. Review Model manager.');
  const pins = [plannerModel && 'model', effort && 'effort'].filter(Boolean).join(' and ');
  if (adaptivePlanner === false || (plannerModel && effort)) {
    const model = candidates.find((m) => m.isDefault) ?? (pins ? candidates[0] : undefined);
    return { model: model?.id, effort, reason: pins ? 'Explicit planner ' + pins : 'Adaptive planning off' };
  }
  const demand = plannerDemand(s);
  const selection = select(
    candidates,
    demand.tier,
    false,
    { [demand.tier]: { effort } },
    demand.targetEffort,
  );
  return {
    model: selection.model,
    effort: selection.effort,
    demand,
    reason: [
      demand.phase,
      demand.reason,
      pins && 'Explicit planner ' + pins,
      !effort && demand.targetEffort !== selection.effort && 'Nearest supported effort',
      selection.basis,
    ]
      .filter(Boolean)
      .join(' · '),
  };
}

export function predecessor(s: Swarm, a: Assignment): Run | undefined {
  const key = a.workload.retryOf;
  const prior = key
    ? s.runs.find((r) => r.key === key)
    : s.runs.findLast(
        (r) =>
          r.kind === 'worker' &&
          r.task === a.task &&
          r.role === a.role &&
          r.owns.length === a.owns.length &&
          r.owns.every((p) => a.owns.includes(p)) &&
          ['done', 'blocked', 'failed'].includes(r.status),
      );
  if (
    key &&
    (!prior ||
      prior.kind !== 'worker' ||
      !['done', 'blocked', 'failed', 'interrupted'].includes(prior.status))
  )
    throw Error(
      `Invalid retry reference ${key} (${prior ? prior.kind + ' ' + prior.status : 'not found'}). Use a finished worker or a fresh assignment.`,
    );
  if (prior?.status === 'done') return undefined;
  // Successful replacements and central waivers also retire implicit retries.
  if (prior && !key && !unresolved(s).includes(prior)) return undefined;
  return prior;
}

const reasoningEffort = {
  direct: 'low',
  sequential: 'medium',
  coupled: 'high',
  exploratory: 'high',
} as const;

export function route(s: Swarm, a: Assignment): Route {
  const w = a.workload;
  let rank = tiers.indexOf(w.difficulty);
  let demand: Effort = w.reasoning ? reasoningEffort[w.reasoning] : targets[w.difficulty];
  const causes = [w.reason];
  function requireAtLeast(tier: Tier, effort: Effort, reason: string) {
    rank = Math.max(rank, tiers.indexOf(tier));
    if (efforts.indexOf(effort) > efforts.indexOf(demand)) demand = effort;
    causes.push(reason);
  }
  if (w.reasoning) causes.push(w.reasoning + ' reasoning');
  if (w.verification) causes.push(w.verification + ' verification');
  // Capability and effort are separate. A specialist may have a direct
  // check, while ordinary work with coupled constraints needs deeper thought.
  if (w.reasoning === 'coupled' || w.reasoning === 'exploratory')
    requireAtLeast(
      w.reasoning === 'exploratory' || w.verification === 'limited' ? 'complex' : 'standard',
      'high',
      'Interacting constraints',
    );
  if (w.verification === 'limited' || w.verification === 'judgment')
    requireAtLeast('standard', w.verification === 'limited' ? 'high' : 'medium', 'Review needed');
  if (a.owns.length)
    requireAtLeast(
      'standard',
      w.reasoning === 'direct' && w.verification === 'objective' ? 'low' : 'medium',
      'Workspace edits',
    );
  if (a.owns.length >= 5) requireAtLeast('complex', 'high', 'Broad write scope');
  if (w.highImpact) requireAtLeast('complex', 'high', 'High-impact review');
  if (w.difficulty === 'critical')
    requireAtLeast(
      'critical',
      w.reasoning === 'direct' || w.reasoning === 'sequential' ? 'high' : 'xhigh',
      'Critical work',
    );

  const retry = predecessor(s, a);
  const recorded = { ...w, retryOf: retry?.key ?? '' };
  if (w.retryOf && !retry) causes.push('Fresh follow-up to completed ' + w.retryOf);
  // A replacement may be reworded. Carry a quality failure forward through
  // an explicit resolves link, but do not treat substitute inputs as retries.
  const replaced = a.resolves?.length
    ? unresolved(s).filter(
        (r) => a.resolves!.includes(r.key) && (r.blocker === 'verification' || r.blocker === 'reasoning'),
      )
    : [];
  for (const prior of new Set([retry, ...replaced])) {
    if (!prior?.route || (prior.status !== 'failed' && prior.status !== 'blocked')) continue;
    if (constrained(prior.blocker)) {
      causes.push(prior.key + ' · ' + prior.blocker + ' blocker, no escalation');
      continue;
    }
    const tier = tiers[Math.min(3, tiers.indexOf(prior.route.tier) + 1)];
    const previous = prior.route.targetEffort ?? prior.route.effort;
    const next = efforts[Math.min(efforts.indexOf('xhigh'), efforts.indexOf(previous) + 1)];
    requireAtLeast(tier, next, 'Escalated after ' + prior.key + ' · ' + (prior.blocker ?? 'unknown failure'));
  }
  if (w.visual) causes.push('Visual task');
  const tier = tiers[rank];
  const rule = s.settings.routing?.[tier];
  const { basis, ...choice } = select(s.catalog || [], tier, w.visual, s.settings.routing || {}, demand);
  const calibration = retry ? undefined : calibratedWorker(s, a, tier, choice);
  if (calibration) {
    causes.push(calibrationReason(calibration));
  } else {
    if (rule?.model || rule?.effort) causes.push('Custom routing rule');
    if (!rule?.effort && choice.effort !== demand) causes.push('Nearest supported effort');
    causes.push(basis);
  }
  return {
    ...choice,
    tier,
    targetEffort: demand,
    ...(calibration && {
      model: calibration.selected.model,
      effort: calibration.selected.effort,
      targetEffort: calibration.selected.effort,
      runnerUp:
        calibration.original.model === calibration.selected.model ? undefined : calibration.original.model,
      calibration,
    }),
    workload: recorded,
    reason: causes.join(' · '),
    ruleVersion: '0.1.10',
  };
}
