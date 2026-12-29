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
type Effort = (typeof efforts)[number];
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
function select(models: Model[], tier: Tier, visual: boolean, rules: Policy) {
  const rule = rules[tier];
  const target = rule?.effort ?? targets[tier];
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

export function choosePlanner(s: Swarm): { model?: string; effort?: string; reason: string } {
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
  const workers = s.runs.filter((r) => r.kind === 'worker');
  const lastReturn = workers.reduce<Run | undefined>(
    (latest, r) => (r.ended !== undefined && r.ended >= (latest?.ended ?? 0) ? r : latest),
    undefined,
  );
  const phase = s.evidenceKeys?.length
    ? 'Evidence synthesis'
    : lastReturn?.status === 'failed' || lastReturn?.status === 'blocked'
      ? 'Blocker review'
      : lastReturn && workers.every((r) => r.ended !== undefined)
        ? 'Report synthesis'
        : s.reviewOrder
          ? 'Review revised instructions'
          : undefined;
  // Delegation requires interpreting ownership, parallelism and access even on turn one.
  const coordinated = s.access === 'workspace-write' || s.settings.slots >= 3;
  const tier = phase || coordinated ? 'complex' : 'standard';
  const selection = select(candidates, tier, false, { [tier]: { effort } });
  return {
    model: selection.model,
    effort: selection.effort,
    reason: [phase ?? (coordinated ? 'Coordinated dispatch' : 'Read-only dispatch'), pins && 'Explicit planner ' + pins, selection.basis]
      .filter(Boolean)
      .join(' · '),
  };
}

// A completed match ends an implicit retry chain, even after an earlier failure.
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
  return prior?.status === 'done' ? undefined : prior;
}

export function route(s: Swarm, a: Assignment): Route {
  const w = a.workload;
  let rank = tiers.indexOf(w.difficulty);
  const causes = [w.reason];
  if (w.highImpact) {
    rank = Math.max(rank, 2);
    causes.push('High-impact review');
  }
  if (a.owns.length > 0 && rank === 0) {
    rank = 1;
    causes.push('Workspace edits');
  }
  if (a.owns.length >= 5) {
    rank = Math.max(rank, 2);
    causes.push('Broad write scope');
  }
  const retry = predecessor(s, a);
  const recorded = { ...w, retryOf: retry?.key ?? '' };
  if (w.retryOf && !retry) causes.push('Fresh follow-up to completed ' + w.retryOf);
  if (retry?.route && (retry.status === 'failed' || retry.status === 'blocked')) {
    rank = Math.max(rank, Math.min(3, tiers.indexOf(retry.route.tier) + 1));
    causes.push('Escalated after ' + retry.key);
  }
  if (w.visual) causes.push('Visual task');
  const tier = tiers[rank];
  const { basis, ...choice } = select(s.catalog || [], tier, w.visual, s.settings.routing || {});
  if (s.settings.routing?.[tier]?.model || s.settings.routing?.[tier]?.effort)
    causes.push('Custom routing rule');
  causes.push(basis);
  return { ...choice, tier, workload: recorded, reason: causes.join(' · '), ruleVersion: '0.1.7' };
}
